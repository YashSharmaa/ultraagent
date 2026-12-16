/**
 * A one-time link, on real SQL. It opens once, inside its time, for the person it was made for,
 * and what is kept could not open it.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { session, user } from "@db/schema/auth";
import { webGrants } from "@db/schema/web-grants";
import {
  claimWebGrant,
  mintWebGrant,
  purgeEndedWebGrants,
} from "@db/services/web-grants";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(webGrants);
  await database.delete(session);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: "someone", name: "n", email: "someone@channel.invalid" });
});

afterAll(async () => {
  await client.close();
});

const mint = () =>
  mintWebGrant(database, { userId: "someone", target: "/vault", now });

describe("a one-time link", () => {
  it("keeps a hash of the token, and not the token", async () => {
    const { token, minutes } = await mint();
    expect(token).toMatch(/^[\w-]{43}$/u);
    expect(minutes).toBe(10);
    const rows = await database.select().from(webGrants);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0]?.expiresAt).toEqual(new Date(now + 10 * 60_000));
  });

  it("opens once, and says who for and where it goes", async () => {
    const { token } = await mint();
    expect(await claimWebGrant(database, token, new Date(now))).toEqual({
      userId: "someone",
      target: "/vault",
    });
    expect(await claimWebGrant(database, token, new Date(now))).toBeUndefined();
  });

  it("opens for only one of two taps at once", async () => {
    const { token } = await mint();
    const taps = await Promise.all([
      claimWebGrant(database, token, new Date(now)),
      claimWebGrant(database, token, new Date(now)),
    ]);
    expect(taps.filter(Boolean)).toHaveLength(1);
  });

  it("does not open once its time is up", async () => {
    const { token } = await mint();
    expect(
      await claimWebGrant(database, token, new Date(now + 10 * 60_000))
    ).toBeUndefined();
  });

  it("does not open on what is kept, on anything else, or on what does not look like one", async () => {
    await mint();
    const [row] = await database.select().from(webGrants);
    const guesses = [row?.tokenHash ?? "", "not-a-token", "", "a".repeat(43)];
    const answers = await Promise.all(
      guesses.map((guess) => claimWebGrant(database, guess, new Date(now)))
    );
    expect(answers.filter(Boolean)).toEqual([]);
  });

  it("lands only on a path of ours, whatever a bug hands it", async () => {
    await expect(
      mintWebGrant(database, {
        userId: "someone",
        target: "https://elsewhere.example",
        now,
      })
    ).rejects.toBeDefined();
  });

  it("goes with the account", async () => {
    await mint();
    await database.delete(user).where(eq(user.id, "someone"));
    expect(await database.select().from(webGrants)).toEqual([]);
  });
});

describe("the retention job", () => {
  it("takes links past their time and the sessions they opened, and nothing live", async () => {
    await mint();
    await mintWebGrant(database, {
      userId: "someone",
      target: "/vault",
      now: now + 60 * 60_000,
    });
    await database.insert(session).values([
      {
        id: "ended",
        token: "ended",
        userId: "someone",
        expiresAt: new Date(now - 1),
        updatedAt: new Date(now),
      },
      {
        id: "live",
        token: "live",
        userId: "someone",
        expiresAt: new Date(now + 60 * 60_000),
        updatedAt: new Date(now),
      },
    ]);
    expect(
      await purgeEndedWebGrants(database, new Date(now + 30 * 60_000))
    ).toBe(2);
    expect(await database.select().from(webGrants)).toHaveLength(1);
    expect((await database.select().from(session)).map(({ id }) => id)).toEqual(
      ["live"]
    );
  });
});
