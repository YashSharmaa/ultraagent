/**
 * Signing in on the web with a code sent to one's own chat (the face round, FCO1 to FCO6), on real
 * SQL: the code is good once, for 10 minutes, only in the browser that asked, five wrong tries at
 * most; only hashes are kept; a number with no account is kept exactly like one with; signing out
 * ends every session; and the comparison is in constant time.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { session, user, verification } from "@db/schema/auth";
import { linkConfirmations } from "@db/schema/confirmations";
import {
  holdConfirmedSession,
  sessionConfirmed,
} from "@db/services/confirmations";
import {
  checkSignInCode,
  dropSignInAttempt,
  endWebSessionsOf,
  openSignInAttempt,
  purgeEndedSignIns,
  signInAttemptWaiting,
  signInTries,
} from "@db/services/web-sign-in";
import type { SignInDoor } from "@db/services/web-sign-in";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-17T12:00:00Z");
const at = (minutes: number) => new Date(now + minutes * 60_000);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(linkConfirmations);
  await database.delete(verification);
  await database.delete(session);
  await database.delete(user);
  await database.insert(user).values([
    { id: "owner", name: "n", email: "owner@channel.invalid" },
    { id: "other", name: "n", email: "other@channel.invalid" },
  ]);
});

afterAll(async () => {
  await client.close();
});

const open = (userId: string | null = "owner", replacing?: string) =>
  openSignInAttempt(database, {
    numberHash: "number-hash",
    userId: userId ?? undefined,
    now,
    replacing,
  });

const wrongOf = (code: string) =>
  String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("a sign-in code", () => {
  it("is six digits, lasts 10 minutes, and only its hash and the number's hash are kept", async () => {
    const attempt = await open();
    expect(attempt.code).toMatch(/^\d{6}$/u);
    expect(attempt.minutes).toBe(10);
    expect(attempt.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const rows = JSON.stringify(await database.select().from(verification));
    expect(rows).not.toContain(attempt.code);
    expect(rows).not.toContain(attempt.token);
    expect(rows).toContain("number-hash");
  });

  it("opens once: the right code signs in, and the same code again finds nothing", async () => {
    const attempt = await open();
    const first = await checkSignInCode(database, {
      token: attempt.token,
      code: attempt.code,
      now: at(1),
    });
    expect(first).toEqual({ outcome: "right", userId: "owner" });
    const again = await checkSignInCode(database, {
      token: attempt.token,
      code: attempt.code,
      now: at(1),
    });
    expect(again).toEqual({ outcome: "gone" });
  });

  it("works only in the browser that asked: the right code with another browser's token opens nothing", async () => {
    const mine = await open();
    const theirs = await open("other");
    const crossed = await checkSignInCode(database, {
      token: theirs.token,
      code: mine.code,
      now: at(1),
    });
    expect(crossed.outcome === "right" && crossed.userId === "owner").toBe(
      false
    );
    const forged = await checkSignInCode(database, {
      token: "A".repeat(43),
      code: mine.code,
      now: at(1),
    });
    expect(forged).toEqual({ outcome: "gone" });
  });

  it("runs out after 10 minutes", async () => {
    const attempt = await open();
    expect(await signInAttemptWaiting(database, attempt.token, at(9))).toBe(
      true
    );
    expect(await signInAttemptWaiting(database, attempt.token, at(10))).toBe(
      false
    );
    const late = await checkSignInCode(database, {
      token: attempt.token,
      code: attempt.code,
      now: at(11),
    });
    expect(late).toEqual({ outcome: "gone" });
  });

  it(`stops after ${String(signInTries)} wrong tries, and the right code no longer opens`, async () => {
    const attempt = await open();
    const wrong = wrongOf(attempt.code);
    const outcomes: string[] = [];
    for (let tries = 0; tries < signInTries; tries += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each try after the last, as typed.
      const result = await checkSignInCode(database, {
        token: attempt.token,
        code: wrong,
        now: at(1),
      });
      outcomes.push(
        result.outcome === "wrong"
          ? `wrong ${String(result.left)}`
          : result.outcome
      );
    }
    expect(outcomes).toEqual([
      "wrong 4",
      "wrong 3",
      "wrong 2",
      "wrong 1",
      "locked",
    ]);
    const after = await checkSignInCode(database, {
      token: attempt.token,
      code: attempt.code,
      now: at(1),
    });
    expect(after).toEqual({ outcome: "gone" });
  });

  it("counts anything that is not six digits as a wrong try, never as a match", async () => {
    const attempt = await open();
    for (const typed of ["", "12345", "1234567", "abcdef", "12 34 56"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      const result = await checkSignInCode(database, {
        token: attempt.token,
        code: typed,
        now: at(1),
      });
      expect(result.outcome === "right").toBe(false);
    }
  });

  it("is kept the same way for a number with no account, and its right code opens nobody", async () => {
    const nobody = await open(null);
    const rows = await database.select().from(verification);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.value).toContain('"userId":null');
    const result = await checkSignInCode(database, {
      token: nobody.token,
      code: nobody.code,
      now: at(1),
    });
    expect(result).toEqual({ outcome: "right", userId: undefined });
  });

  it("is replaced by the browser's next ask, so a browser holds one", async () => {
    const first = await open();
    const second = await open("owner", first.token);
    expect(await database.select().from(verification)).toHaveLength(1);
    expect(
      await checkSignInCode(database, {
        token: first.token,
        code: first.code,
        now: at(1),
      })
    ).toEqual({ outcome: "gone" });
    expect(
      (
        await checkSignInCode(database, {
          token: second.token,
          code: second.code,
          now: at(1),
        })
      ).outcome
    ).toBe("right");
  });

  it("is compared in constant time, never with ===", () => {
    const source = readFileSync("db/services/web-sign-in.ts", "utf8");
    expect(source).toMatch(/timingSafeEqual\(/u);
    expect(source).not.toMatch(/===\s*attempt\.code|attempt\.code\s*===/u);
  });

  it("goes with the retention job once it has run out", async () => {
    await open();
    expect(await purgeEndedSignIns(database, at(5))).toBe(0);
    expect(await purgeEndedSignIns(database, at(10))).toBe(1);
  });

  it("answers only the purpose it was made for: a delete code signs nobody in, and a sign-in code deletes nothing (ACW5)", async () => {
    const erase = await openSignInAttempt(database, {
      numberHash: "subject-hash",
      userId: "owner",
      now,
      purpose: "erase",
    });
    // Its own right code, typed to sign in: nothing, and the attempt is left for its purpose.
    expect(
      await checkSignInCode(database, {
        token: erase.token,
        code: erase.code,
        now: at(1),
      })
    ).toEqual({ outcome: "gone" });
    expect(
      await checkSignInCode(database, {
        token: erase.token,
        code: erase.code,
        now: at(1),
        purpose: "erase",
      })
    ).toEqual({ outcome: "right", userId: "owner" });
    const signIn = await open();
    expect(
      await checkSignInCode(database, {
        token: signIn.token,
        code: signIn.code,
        now: at(1),
        purpose: "erase",
      })
    ).toEqual({ outcome: "gone" });
    expect(
      (
        await checkSignInCode(database, {
          token: signIn.token,
          code: signIn.code,
          now: at(1),
        })
      ).outcome
    ).toBe("right");
  });
});

// A founder's sign-in for the operator console's changes (decision PRG117): its own door.
describe("a console sign-in code", () => {
  const sitting = "a".repeat(32);
  const consoleDoor: SignInDoor = { kind: "console", sitting };
  const openAt = (door: SignInDoor) =>
    openSignInAttempt(database, {
      numberHash: "number-hash",
      userId: "owner",
      now,
      door,
    });

  it("opens the sitting that asked, once, and nothing at the account's own door", async () => {
    const attempt = await openAt(consoleDoor);
    expect(
      await checkSignInCode(database, {
        token: attempt.token,
        code: attempt.code,
        now: at(1),
      })
    ).toEqual({ outcome: "gone" });
    expect(await signInAttemptWaiting(database, attempt.token, at(1))).toBe(
      false
    );
    expect(
      await checkSignInCode(database, {
        token: attempt.token,
        code: attempt.code,
        now: at(1),
        door: { kind: "console", sitting: "b".repeat(32) },
      })
    ).toEqual({ outcome: "wrong", left: signInTries - 1 });
    expect(
      await checkSignInCode(database, {
        token: attempt.token,
        code: attempt.code,
        now: at(1),
        door: consoleDoor,
      })
    ).toEqual({ outcome: "right", userId: "owner" });
  });

  it("is not opened by the account's own code, and goes with the same purge", async () => {
    const account = await openAt({ kind: "account" });
    expect(
      await checkSignInCode(database, {
        token: account.token,
        code: account.code,
        now: at(1),
        door: consoleDoor,
      })
    ).toEqual({ outcome: "gone" });
    await openAt(consoleDoor);
    expect(await purgeEndedSignIns(database, at(10))).toBe(2);
  });

  it("is given up by its own door alone", async () => {
    const attempt = await openAt(consoleDoor);
    await dropSignInAttempt(database, attempt.token);
    expect(await database.select().from(verification)).toHaveLength(1);
    await dropSignInAttempt(database, attempt.token, consoleDoor);
    expect(await database.select().from(verification)).toHaveLength(0);
  });
});

describe("a signed-in session", () => {
  const sessionFor = async (id: string, userId: string) => {
    await database.insert(session).values({
      id,
      token: `token-${id}`,
      userId,
      expiresAt: at(30),
    });
  };

  it("is confirmed at once, because the code came from the owner's own chat", async () => {
    await sessionFor("browser-1", "owner");
    expect(await sessionConfirmed(database, "browser-1")).toBe(false);
    await holdConfirmedSession(database, {
      userId: "owner",
      sessionId: "browser-1",
      now,
    });
    expect(await sessionConfirmed(database, "browser-1")).toBe(true);
  });

  it("ends everywhere on sign-out, and nobody else's goes", async () => {
    await sessionFor("phone", "owner");
    await sessionFor("laptop", "owner");
    await sessionFor("theirs", "other");
    await holdConfirmedSession(database, {
      userId: "owner",
      sessionId: "laptop",
      now,
    });
    expect(await endWebSessionsOf(database, "owner")).toBe(2);
    const left = await database.select({ id: session.id }).from(session);
    expect(left.map((row) => row.id)).toEqual(["theirs"]);
    expect(await sessionConfirmed(database, "laptop")).toBe(false);
  });
});
