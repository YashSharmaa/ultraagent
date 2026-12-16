/**
 * Feedback from the chat, on real SQL (FBK8 to FBK11): a note is stored byte for byte with codes
 * beside it and nothing that names anyone; a person's day stops at the limit with nothing written
 * past it; an offer's mark answers "lately" for a day; the retention job takes a note at its end and
 * a mark two days after it was last touched; and a day count takes only its closed codes.
 */
import { PGlite } from "@electric-sql/pglite";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eqDayCounts } from "@db/schema/eq";
import { chatFeedback, feedbackMarks } from "@db/schema/feedback";
import {
  countFeedbackDay,
  feedbackOfferedSince,
  markFeedbackOffered,
  purgeEndedFeedback,
  storeFeedback,
} from "@db/services/feedback";
import { feedbackPerDay, listFeedback } from "@db/services/feedback-read";

const client = new PGlite();
const database = drizzle(client);
const day = 24 * 60 * 60_000;
const now = Date.parse("2026-11-26T09:00:00.000Z");
/** The start of `now`'s UTC day: all a note, or the day's mark, keeps of when. */
const dayStart = Date.parse("2026-11-26T00:00:00.000Z");
const limitKey = "a".repeat(64);

/** Words with the characters a byte-for-byte promise is easiest to break on. */
const words =
  "The calendar said “nothing today” — but [a name]’s 9:30 meeting was there.  Twice!";

const note = (extra: Partial<Parameters<typeof storeFeedback>[1]> = {}) => ({
  words,
  area: "calendar" as const,
  release: "v0.33.13",
  market: "au",
  channel: "telegram",
  limitKey,
  perDay: 2,
  keptDays: 180,
  now,
  ...extra,
});

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.delete(chatFeedback);
  await database.delete(feedbackMarks);
  await database.delete(eqDayCounts);
});

describe("a note to our team (FBK8)", () => {
  it("has no column that could name anyone", () => {
    expect(Object.keys(getTableColumns(chatFeedback)).toSorted()).toEqual(
      [
        "area",
        "channel",
        "createdAt",
        "expiresAt",
        "id",
        "market",
        "release",
        "words",
      ].toSorted()
    );
  });

  it("is stored exactly as approved, with its end 180 days after its day", async () => {
    expect(await storeFeedback(database, note())).toBe("stored");
    const [row] = await database.select().from(chatFeedback);
    expect(row?.words).toBe(words);
    expect(Buffer.from(row?.words ?? "").equals(Buffer.from(words))).toBe(true);
    expect(row?.area).toBe("calendar");
    expect(row?.expiresAt.getTime()).toBe(dayStart + 180 * day);
    expect(
      (await listFeedback(database, { limit: 10 })).map((one) => one.words)
    ).toEqual([words]);
  });

  // The cold check (2026-11-26): a note stored at the millisecond of the sender's day mark could be
  // joined to that mark, and to the ledger's approval rows, by its instant. A note keeps its day.
  it("keeps only the day it came in, never the instant, and neither does the day's mark", async () => {
    expect(await storeFeedback(database, note())).toBe("stored");
    const [row] = await database.select().from(chatFeedback);
    expect(row?.createdAt.toISOString()).toBe("2026-11-26T00:00:00.000Z");
    expect(row?.expiresAt.getTime()).toBe(dayStart + 180 * day);
    const [mark] = await database.select().from(feedbackMarks);
    expect(mark?.kind).toBe("stored");
    expect(mark?.lastAt.toISOString()).toBe("2026-11-26T00:00:00.000Z");
    expect(
      (await listFeedback(database, { limit: 1 }))[0]?.createdAt.toISOString()
    ).toBe("2026-11-26T00:00:00.000Z");
  });

  it("is refused by the database with any time of day on it", async () => {
    await expect(
      database.insert(chatFeedback).values({
        words,
        area: "calendar",
        release: "v0.33.13",
        market: "au",
        channel: "telegram",
        createdAt: new Date(now),
        expiresAt: new Date(dayStart + 180 * day),
      })
    ).rejects.toThrow(/Failed query/u);
    await expect(
      database.insert(chatFeedback).values({
        words,
        area: "calendar",
        release: "v0.33.13",
        market: "au",
        channel: "telegram",
        createdAt: new Date(dayStart),
        expiresAt: new Date(now + 180 * day),
      })
    ).rejects.toThrow(/Failed query/u);
    await expect(
      database.insert(feedbackMarks).values({
        kind: "stored",
        key: limitKey,
        day: "2026-11-26",
        lastAt: new Date(now),
      })
    ).rejects.toThrow(/Failed query/u);
    expect(await database.select().from(chatFeedback)).toEqual([]);
  });

  it("refuses an area, a market or a release that is not a code", async () => {
    await expect(
      storeFeedback(database, note({ market: "a sentence somebody wrote" }))
    ).rejects.toThrow(/Failed query/u);
    await expect(
      storeFeedback(database, note({ release: "latest and greatest" }))
    ).rejects.toThrow(/Failed query/u);
    // A failed note counts nothing: the limit's mark went back with it.
    expect(await database.select().from(feedbackMarks)).toEqual([]);
  });

  it("stops at the person's limit for the day, and writes nothing past it (FBK11)", async () => {
    expect(await storeFeedback(database, note())).toBe("stored");
    expect(await storeFeedback(database, note())).toBe("stored");
    expect(await storeFeedback(database, note())).toBe("limit");
    expect(await database.select().from(chatFeedback)).toHaveLength(2);
    // Another day is another key, made by the caller.
    expect(
      await storeFeedback(database, note({ limitKey: "b".repeat(64) }))
    ).toBe("stored");
    expect(await storeFeedback(database, note({ perDay: 0 }))).toBe("limit");
  });

  it("counts per day and area, newest day first, with no words", async () => {
    await storeFeedback(database, note());
    await storeFeedback(database, note({ area: "email" }));
    await storeFeedback(
      database,
      note({ now: now - day, limitKey: "c".repeat(64) })
    );
    const counts = await feedbackPerDay(database, {
      since: new Date(now - 14 * day),
    });
    expect(counts).toEqual([
      { day: "2026-11-26", area: "calendar", count: 1 },
      { day: "2026-11-26", area: "email", count: 1 },
      { day: "2026-11-25", area: "calendar", count: 1 },
    ]);
    expect(
      (await listFeedback(database, { area: "email", limit: 10 })).map(
        (one) => one.area
      )
    ).toEqual(["email"]);
  });
});

describe("the marks the limits keep (FBK11)", () => {
  it("say a chat was offered one lately, for the window asked", async () => {
    const key = "d".repeat(64);
    expect(
      await feedbackOfferedSince(database, { key, since: new Date(now - day) })
    ).toBe(false);
    await markFeedbackOffered(database, { key, now });
    expect(
      await feedbackOfferedSince(database, { key, since: new Date(now - day) })
    ).toBe(true);
    expect(
      await feedbackOfferedSince(database, {
        key,
        since: new Date(now + 1),
      })
    ).toBe(false);
  });

  it("hold only a hash the database checks", async () => {
    await expect(
      markFeedbackOffered(database, { key: "a conversation id", now })
    ).rejects.toThrow(/Failed query/u);
  });
});

describe("the retention job (FBK9)", () => {
  it("takes a note at its end and a mark two days after it was last touched", async () => {
    await storeFeedback(database, note({ keptDays: 1 }));
    await markFeedbackOffered(database, { key: "e".repeat(64), now });
    // Its end is a day after its day began, as it keeps no time of day to count from.
    expect(
      await purgeEndedFeedback(database, new Date(dayStart + day - 1))
    ).toBe(0);
    expect(await purgeEndedFeedback(database, new Date(dayStart + day))).toBe(
      1
    );
    expect(await database.select().from(chatFeedback)).toEqual([]);
    expect(
      await purgeEndedFeedback(database, new Date(now + 2 * day + 1))
    ).toBe(2);
    expect(await database.select().from(feedbackMarks)).toEqual([]);
  });
});

describe("the day counts (FBK13)", () => {
  it("take an area or a reason, and nothing else", async () => {
    await countFeedbackDay(database, {
      name: "feedback.stored",
      code: "calendar",
      market: "au",
      at: now,
    });
    await countFeedbackDay(database, {
      name: "feedback.stored",
      code: "calendar",
      market: "au",
      at: now,
    });
    await expect(
      countFeedbackDay(database, {
        name: "feedback.refused",
        code: "it never shows my meetings",
        market: "au",
        at: now,
      })
    ).rejects.toThrow(/has no day count/u);
    expect(await database.select().from(eqDayCounts)).toEqual([
      {
        day: "2026-11-26",
        market: "au",
        name: "feedback.stored",
        code: "calendar",
        count: 2,
      },
    ]);
  });
});
