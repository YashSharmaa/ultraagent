/**
 * Moments on real SQL with the real migrations (the EQ round, builder D): one kept into their own
 * document or the one waiting for their first turn, the same one kept once, marked done in place,
 * taken out whole, and who may have one at all by what is known about their age.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import { channelIdentities, memoryDocuments } from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import {
  dropMoments,
  keepMoment,
  markMomentsDone,
  momentPerson,
  momentsOfWorkspace,
} from "@db/services/moments";

const client = new PGlite();
const database = drizzle(client);
const scope = { userId: "someone", workspaceId: "w1" };
// A kept moment carries the day it was mentioned, `said <day>`, for the first follow-up (F13, CCO1).
const today = "2026-11-13";
const interview = {
  day: "2026-11-14",
  time: "10:00",
  kind: "interview" as const,
  asked: false,
  words: "job interview at Northwind",
};

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(memoryDocuments);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database.insert(user).values({
    id: scope.userId,
    name: "n",
    email: `${scope.userId}@channel.invalid`,
  });
  await database.insert(workspaces).values({ id: scope.workspaceId });
  await database.insert(workspaceMemberships).values({
    workspaceId: scope.workspaceId,
    userId: scope.userId,
    role: "owner",
  });
});

afterAll(async () => {
  await client.close();
});

const contents = async () =>
  (
    await database
      .select({ key: memoryDocuments.key, content: memoryDocuments.content })
      .from(memoryDocuments)
  ).toSorted((one, other) => one.key.localeCompare(other.key));

describe("a moment kept", () => {
  it("waits for their first turn where they have no document yet, and is kept once", async () => {
    const first = await keepMoment(database, {
      workspaceId: scope.workspaceId,
      candidate: interview,
      today,
    });
    expect(first).toBe("kept");
    expect(
      await keepMoment(database, {
        workspaceId: scope.workspaceId,
        candidate: interview,
        today,
      })
    ).toBe("duplicate");
    const [waiting] = await contents();
    expect(waiting?.key).toBe(`waiting:${scope.workspaceId}`);
    expect(waiting?.content).toBe(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: [moment 2026-11-14T10:00 interview said 2026-11-13] job interview at Northwind [until 2026-11-16]\n"
    );
  });

  it("goes into their own document beside what is there", async () => {
    await database.insert(memoryDocuments).values({
      key: "theirs",
      workspaceId: scope.workspaceId,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->\n3: likes figs\n",
    });
    await keepMoment(database, {
      workspaceId: scope.workspaceId,
      candidate: { ...interview, asked: true, words: undefined },
      today,
    });
    const [theirs] = await contents();
    expect(theirs?.content).toBe(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->\n3: likes figs\n4: [moment 2026-11-14T10:00 other_event asked said 2026-11-13] check-in [until 2026-11-16]\n"
    );
  });

  it("is read with its document, marked done in place, and taken out whole", async () => {
    await keepMoment(database, {
      workspaceId: scope.workspaceId,
      candidate: interview,
      today,
    });
    await keepMoment(database, {
      workspaceId: scope.workspaceId,
      candidate: {
        ...interview,
        kind: "party",
        day: "2026-11-20",
        words: "Maya's party",
      },
      today,
    });
    const moments = await momentsOfWorkspace(database, scope.workspaceId);
    expect(
      moments.map(({ index, documentKey }) => [index, documentKey])
    ).toEqual([
      [0, `waiting:${scope.workspaceId}`],
      [1, `waiting:${scope.workspaceId}`],
    ]);
    const marked = await markMomentsDone(database, {
      workspaceId: scope.workspaceId,
      pick: ({ index }) => index === 0,
    });
    expect(marked.map(({ index }) => index)).toEqual([0]);
    expect((await contents())[0]?.content).toContain(
      "0: [moment 2026-11-14T10:00 interview done said 2026-11-13] job interview at Northwind"
    );
    expect(
      await markMomentsDone(database, {
        workspaceId: scope.workspaceId,
        pick: ({ index }) => index === 0,
      })
    ).toEqual([]);
    expect(
      await dropMoments(database, {
        workspaceId: scope.workspaceId,
        pick: ({ kind }) => kind === "party",
      })
    ).toBe(1);
    expect((await contents())[0]?.content).not.toContain("Maya");
  });
});

describe("who a moment may be kept for", () => {
  async function identity(
    channel: string,
    ageStatus: "unknown" | "adult" | "minor",
    askedAgain = false
  ) {
    await database.insert(channelIdentities).values({
      channel,
      externalId: `${channel}-1`,
      userId: scope.userId,
      market: "in",
      method: "channel_sender",
      timezone: "Asia/Kolkata",
      timezoneSource: "stated",
      ageStatus,
      ageAskedAgainAt: askedAgain ? new Date() : null,
    });
  }

  it("is an adult, or someone with no open question about their age, on every channel", async () => {
    await identity("telegram", "unknown");
    expect(
      await momentPerson(database, {
        userId: scope.userId,
        channel: "telegram",
      })
    ).toMatchObject({
      market: "in",
      ageAllows: true,
      place: { timezone: "Asia/Kolkata", timezoneSource: "stated" },
    });
    await identity("imessage", "unknown", true);
    expect(
      (
        await momentPerson(database, {
          userId: scope.userId,
          channel: "telegram",
        })
      )?.ageAllows
    ).toBe(false);
  });

  it("is nobody a minor on any channel, and nobody not on record", async () => {
    await identity("telegram", "adult");
    await identity("imessage", "minor");
    expect(
      (await momentPerson(database, { userId: scope.userId }))?.ageAllows
    ).toBe(false);
    expect(await momentPerson(database, { userId: "nobody" })).toBeUndefined();
  });
});
