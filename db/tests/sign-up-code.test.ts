/**
 * The sign-up page's code by text (SMS1 to SMS6, SMS15), on real SQL: a code is good once, for its
 * minutes, only in the page that asked and only for the number it was sent to, until that number
 * is proved in any page; the fifth wrong try ends it; only hashes are kept, never the code or the
 * number; and the proof a chat link carries is sealed, taken once, and gone when it runs out.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { verification } from "@db/schema/auth";
import {
  checkSignUpCode,
  dropSignUpCode,
  keepProvedNumber,
  noteSignUpCodeReference,
  openSignUpCode,
  pendingSignUpCodeReference,
  purgeEndedSignUpCodes,
  signUpCodeWaiting,
  takeProvedNumber,
  waitingProvedNumber,
} from "@db/services/sign-up-code";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-26T12:00:00Z");
const at = (minutes: number) => new Date(now + minutes * 60_000);
const watch = "w".repeat(32);
const otherWatch = "v".repeat(32);
const numberHash = "number-hash";
const secretEncryptionKey = Buffer.alloc(32, 7).toString("base64");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(verification);
});

afterAll(async () => {
  await client.close();
});

const open = (page = watch) =>
  openSignUpCode(database, {
    watch: page,
    numberHash,
    market: "au",
    country: "AU",
    now,
    minutes: 10,
  });

const check = (
  code: string,
  options: { page?: string; minutes?: number; number?: string } = {}
) =>
  checkSignUpCode(database, {
    watch: options.page ?? watch,
    numberHash: options.number ?? numberHash,
    code,
    now: at(options.minutes ?? 1),
    tries: 5,
  });

const wrongOf = (code: string) =>
  String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("a sign-up code", () => {
  it("is six digits, and the right one proves once, with where the number puts them", async () => {
    const { code } = await open();
    expect(code).toMatch(/^\d{6}$/u);
    await noteSignUpCodeReference(database, {
      watch,
      numberHash,
      reference: "VE1",
      expiresAt: at(10),
    });
    expect(await check(code)).toEqual({
      outcome: "right",
      market: "au",
      country: "AU",
      reference: "VE1",
    });
    expect(await check(code)).toEqual({ outcome: "gone" });
  });

  it("keeps neither the code nor the page's token, only hashes", async () => {
    const { code } = await open();
    const rows = await database.select().from(verification);
    expect(rows).toHaveLength(1);
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(watch);
  });

  it("runs out after its minutes", async () => {
    const { code } = await open();
    expect(await check(code, { minutes: 10 })).toEqual({ outcome: "gone" });
  });

  it("works only in the page that asked, and only for the number it was sent to", async () => {
    const { code } = await open();
    expect(await check(code, { page: otherWatch })).toEqual({
      outcome: "gone",
    });
    expect(await check(code, { number: "another-number" })).toEqual({
      outcome: "wrong",
      left: 4,
    });
    expect((await check(code)).outcome).toBe("right");
  });

  it("stops at the fifth wrong try, and the right code after it opens nothing", async () => {
    const { code } = await open();
    const wrong = wrongOf(code);
    expect(await check(wrong)).toEqual({ outcome: "wrong", left: 4 });
    expect(await check(wrong)).toEqual({ outcome: "wrong", left: 3 });
    expect(await check(wrong)).toEqual({ outcome: "wrong", left: 2 });
    expect(await check(wrong)).toEqual({ outcome: "wrong", left: 1 });
    expect(await check(wrong)).toEqual({ outcome: "locked" });
    expect(await check(code)).toEqual({ outcome: "gone" });
  });

  it("counts two tries at once as two", async () => {
    const { code } = await open();
    const wrong = wrongOf(code);
    const both = await Promise.all([check(wrong), check(wrong)]);
    expect(both.map((answer) => answer.outcome)).toEqual(["wrong", "wrong"]);
    expect(await check(wrong)).toEqual({ outcome: "wrong", left: 2 });
  });

  it("is replaced by a new one for the same page, and the old digits stop working", async () => {
    const first = await open();
    let second = await open();
    // Six random digits can repeat (one draw in a million): draw again until they differ.
    /* oxlint-disable eslint/no-await-in-loop -- Each draw replaces the one before, in turn. */
    for (let draws = 0; second.code === first.code && draws < 5; draws += 1) {
      second = await open();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(second.code).not.toBe(first.code);
    expect((await check(first.code)).outcome).toBe("wrong");
    expect((await check(second.code)).outcome).toBe("right");
  });

  // The real-stack lane's second page (SMS11): a reload or a second tab texts the same number a code
  // of its own, and the right one in either page proves the number. The other page's code then
  // proves nothing more, so no second link can be had for it from a text already sent, and nothing
  // of it waits here (SMS15). Another number's code is its own.
  it("spends every code still waiting for the number it proves, from any page, and no other number's", async () => {
    const first = await open();
    const second = await open(otherWatch);
    const elsewhere = "u".repeat(32);
    const another = await openSignUpCode(database, {
      watch: elsewhere,
      numberHash: "another-number",
      market: "au",
      country: "AU",
      now,
      minutes: 10,
    });
    expect((await check(first.code)).outcome).toBe("right");
    expect(
      await signUpCodeWaiting(database, otherWatch, at(1))
    ).toBeUndefined();
    expect(await check(second.code, { page: otherWatch })).toEqual({
      outcome: "gone",
    });
    expect(await signUpCodeWaiting(database, elsewhere, at(1))).toEqual({
      sentAt: now,
    });
    expect(
      (
        await check(another.code, {
          page: elsewhere,
          number: "another-number",
        })
      ).outcome
    ).toBe("right");
    expect(await database.select().from(verification)).toEqual([]);
  });

  it("says when it went, for the resend gap, and goes at once when it never went", async () => {
    await open();
    expect(await signUpCodeWaiting(database, watch, at(1))).toEqual({
      sentAt: now,
    });
    await dropSignUpCode(database, watch);
    expect(await signUpCodeWaiting(database, watch, at(1))).toBeUndefined();
  });

  // The cold check's first finding: a verification service keeps one pending code per number for
  // its 10 minutes, so a new code from any page, a reload or a second tab must let the one before
  // go first, and the page's own row, which a new code replaces, cannot be where that is kept.
  it("keeps the vendor's reference by the number, so a new code from any page can let the one before go", async () => {
    await open();
    await noteSignUpCodeReference(database, {
      watch,
      numberHash,
      reference: "VE1",
      expiresAt: at(10),
    });
    // Another page for the same number replaces nothing of the first page's, and still finds it.
    await open(otherWatch);
    expect(await pendingSignUpCodeReference(database, numberHash, at(1))).toBe(
      "VE1"
    );
    // A new code on the first page replaces its row, and the number's reference stays.
    await open();
    expect(await pendingSignUpCodeReference(database, numberHash, at(1))).toBe(
      "VE1"
    );
    await noteSignUpCodeReference(database, {
      watch: otherWatch,
      numberHash,
      reference: "VE2",
      expiresAt: at(11),
    });
    expect(await pendingSignUpCodeReference(database, numberHash, at(2))).toBe(
      "VE2"
    );
    expect(
      await pendingSignUpCodeReference(database, "another-number", at(2))
    ).toBeUndefined();
    // Past the vendor's window nothing is pending, and nothing in the table is the number.
    expect(
      await pendingSignUpCodeReference(database, numberHash, at(11))
    ).toBeUndefined();
    expect(
      JSON.stringify(await database.select().from(verification))
    ).not.toMatch(/61412345678/u);
  });

  it("refuses a page with no watch token of its own", async () => {
    await expect(
      openSignUpCode(database, {
        watch: "short",
        numberHash,
        market: "au",
        country: "AU",
        now,
        minutes: 10,
      })
    ).rejects.toThrow(TypeError);
    expect(await check("123456", { page: "short" })).toEqual({
      outcome: "gone",
    });
  });
});

describe("the proof a chat link carries", () => {
  const keep = (startHash = "start-hash", minutes = 30) =>
    keepProvedNumber(database, {
      startHash,
      e164: "+61412345678",
      secretEncryptionKey,
      expiresAt: at(minutes),
    });

  const waiting = (startHash = "start-hash", minutes = 1) =>
    waitingProvedNumber(database, {
      startHash,
      secretEncryptionKey,
      now: at(minutes),
    });

  it("is sealed, never the number in the clear", async () => {
    await keep();
    const rows = await database.select().from(verification);
    expect(JSON.stringify(rows)).not.toContain("61412345678");
  });

  // The ask that admits on a proof names its number, masked (SMS10): read for that, and not taken.
  it("is read for the ask that names it without being taken, and only under this deployment's key", async () => {
    await keep();
    expect(await waiting()).toBe("+61412345678");
    expect(await waiting()).toBe("+61412345678");
    expect(
      await waitingProvedNumber(database, {
        startHash: "start-hash",
        secretEncryptionKey: Buffer.alloc(32, 8).toString("base64"),
        now: at(1),
      })
    ).toBeUndefined();
    expect(await waiting("start-hash", 30)).toBeUndefined();
    expect(
      await takeProvedNumber(database, {
        startHash: "start-hash",
        secretEncryptionKey,
        now: at(1),
      })
    ).toBe("+61412345678");
  });

  it("is taken once, by whichever chat comes first", async () => {
    await keep();
    const taken = await Promise.all([
      takeProvedNumber(database, {
        startHash: "start-hash",
        secretEncryptionKey,
        now: at(1),
      }),
      takeProvedNumber(database, {
        startHash: "start-hash",
        secretEncryptionKey,
        now: at(1),
      }),
    ]);
    expect(taken.filter((one) => one !== undefined)).toEqual(["+61412345678"]);
    expect(await waiting()).toBeUndefined();
  });

  it("is nothing once the link runs out, or under another deployment's key", async () => {
    await keep("start-a", 30);
    expect(
      await takeProvedNumber(database, {
        startHash: "start-a",
        secretEncryptionKey,
        now: at(30),
      })
    ).toBeUndefined();
    await keep("start-b", 30);
    expect(
      await takeProvedNumber(database, {
        startHash: "start-b",
        secretEncryptionKey: Buffer.alloc(32, 8).toString("base64"),
        now: at(1),
      })
    ).toBeUndefined();
  });

  it("goes with every ended code and number's reference at the sweep", async () => {
    await open();
    await noteSignUpCodeReference(database, {
      watch,
      numberHash,
      reference: "VE1",
      expiresAt: at(11),
    });
    await keep("start-c", 30);
    expect(await purgeEndedSignUpCodes(database, at(5))).toBe(0);
    expect(await purgeEndedSignUpCodes(database, at(10))).toBe(1);
    expect(await purgeEndedSignUpCodes(database, at(11))).toBe(1);
    expect(await purgeEndedSignUpCodes(database, at(30))).toBe(1);
    expect(await database.select().from(verification)).toEqual([]);
  });
});
