/**
 * What a link opened, held until its owner sends the page's code from their own chat, on real
 * SQL. The recheck (2026-11-07) found a forwarded connect or vault link worked for whoever pressed
 * it: the grant was saved under the chat that asked for the link, and the vault opened for it.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { session, user } from "@db/schema/auth";
import { linkConfirmations } from "@db/schema/confirmations";
import { webGrants } from "@db/schema/web-grants";
import {
  codeIn,
  confirmByCode,
  holdForConfirmation,
  purgeEndedConfirmations,
  sessionConfirmed,
  shownCode,
} from "@db/services/confirmations";
import { claimWebGrant, mintWebGrant } from "@db/services/web-grants";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(linkConfirmations);
  await database.delete(webGrants);
  await database.delete(session);
  await database.delete(user);
  await database.insert(user).values([
    { id: "owner", name: "n", email: "owner@channel.invalid" },
    { id: "pressed", name: "n", email: "pressed@channel.invalid" },
  ]);
  await database.insert(session).values({
    id: "browser-1",
    token: "t-1",
    userId: "owner",
    expiresAt: new Date(now + 30 * 60_000),
  });
});

afterAll(async () => {
  await client.close();
});

const holdGrant = () =>
  holdForConfirmation(database, {
    userId: "owner",
    kind: "connector",
    now,
    provider: "google",
    subjectHash: "h",
    market: "us",
    sealedGrant: "v1.sealed",
  });

const at = (minutes: number) => new Date(now + minutes * 60_000);

describe("what a link opened", () => {
  it("keeps a hash of the code and not the code, and shows it as six digits", async () => {
    const { code, minutes } = await holdGrant();
    expect(code).toMatch(/^\d{6}$/u);
    expect(minutes).toBe(10);
    const rows = await database.select().from(linkConfirmations);
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it("is confirmed by its code from its owner's chat, once", async () => {
    const { code } = await holdGrant();
    const first = await confirmByCode(database, {
      userId: "owner",
      code,
      now: at(1),
    });
    expect(first.outcome).toBe("confirmed");
    expect(
      await confirmByCode(database, { userId: "owner", code, now: at(1) })
    ).toEqual({ outcome: "none" });
  });

  it("from a forwarded link: the person who pressed it cannot confirm it from their own chat", async () => {
    const { code } = await holdGrant();
    // They have the code, from the page. Their chat is not the owner's, so nothing of theirs waits.
    expect(
      await confirmByCode(database, { userId: "pressed", code, now: at(1) })
    ).toEqual({ outcome: "none" });
    const [row] = await database.select().from(linkConfirmations);
    expect(row?.confirmedAt).toBeNull();
  });

  it("from a forwarded link: the owner cannot guess the code the page showed", async () => {
    const { code } = await holdGrant();
    const wrong = code === "000000" ? "111111" : "000000";
    const tries = [];
    for (const _ of [1, 2, 3, 4]) {
      tries.push(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after another, as they come.
        await confirmByCode(database, {
          userId: "owner",
          code: wrong,
          now: at(1),
        })
      );
    }
    expect(tries.map(({ outcome }) => outcome)).toEqual([
      "wrong",
      "wrong",
      "wrong",
      "wrong",
    ]);
    expect(
      await confirmByCode(database, {
        userId: "owner",
        code: wrong,
        now: at(1),
      })
    ).toEqual({ outcome: "wrong", released: 1 });
    // What waited has gone, so even the right code now finds nothing.
    expect(
      await confirmByCode(database, { userId: "owner", code, now: at(1) })
    ).toEqual({ outcome: "none" });
  });

  it("runs out in ten minutes, and the retention job takes it", async () => {
    const { code } = await holdGrant();
    expect(
      await confirmByCode(database, { userId: "owner", code, now: at(10) })
    ).toEqual({ outcome: "none" });
    expect(await purgeEndedConfirmations(database, at(10))).toBe(1);
  });
});

describe("a vault link", () => {
  it("opens once, and its session stays shut until the code comes from the owner's chat", async () => {
    const { token } = await mintWebGrant(database, {
      userId: "owner",
      target: "/vault",
      now,
    });
    expect(await claimWebGrant(database, token, new Date(now))).toBeDefined();
    expect(await claimWebGrant(database, token, new Date(now))).toBeUndefined();
    const { code } = await holdForConfirmation(database, {
      userId: "owner",
      kind: "vault",
      sessionId: "browser-1",
      now,
    });
    expect(await sessionConfirmed(database, "browser-1")).toBe(false);
    await confirmByCode(database, { userId: "pressed", code, now: at(1) });
    expect(await sessionConfirmed(database, "browser-1")).toBe(false);
    await confirmByCode(database, { userId: "owner", code, now: at(1) });
    expect(await sessionConfirmed(database, "browser-1")).toBe(true);
    // A confirmed session keeps its row for as long as the session lasts.
    expect(await purgeEndedConfirmations(database, at(11))).toBe(0);
  });
});

describe("a code in a message", () => {
  it.each([
    ["LINK 482 913", "482913"],
    ["link 482913", "482913"],
    ["Link: 482-913", "482913"],
    [" LINK 482913. ", "482913"],
    [shownCode("004817"), "004817"],
  ])("reads %j as a code", (words, code) => {
    expect(codeIn(words)).toBe(code);
  });

  // The second recheck's case (2026-11-07): six digits alone are a PIN code or an amount as often
  // as a code, and are an ordinary message.
  it.each([
    "482913",
    "482 913",
    "560034",
    "call me on 482913 later",
    "LINK 4829131",
    "48291",
    "my pin is 1234",
  ])("does not read %j as one", (words) => {
    expect(codeIn(words)).toBeUndefined();
  });

  it("lets five PIN codes from the owner go by while a grant waits, and the code still works", async () => {
    const { code } = await holdForConfirmation(database, {
      userId: "owner",
      kind: "connector",
      now,
      provider: "google",
      subjectHash: "h",
      market: "us",
      sealedGrant: "v1.sealed",
    });
    for (const pin of ["560034", "110001", "400050", "600028", "700019"]) {
      expect(codeIn(pin)).toBeUndefined();
    }
    const read = codeIn(shownCode(code));
    expect(read).toBe(code);
    const result = await confirmByCode(database, {
      userId: "owner",
      code: read ?? "",
      now: new Date(now + 60_000),
    });
    expect(result.outcome).toBe("confirmed");
  });
});
