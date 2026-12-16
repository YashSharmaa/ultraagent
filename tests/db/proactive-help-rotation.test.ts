/**
 * The help sweep looks at 100 connected accounts a sweep (cold audit 136, and 327 for the sign-up
 * nudge). Past 100 people the same 100 came round every time and the rest were never looked at:
 * each sweep now takes the accounts looked at longest ago, so two sweeps reach 150. And the nudge
 * reads the people who joined earliest first, so those nearest its cut-off are never crowded out
 * by people who can never get one.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import { connectorAccounts } from "@db/schema/connectors";
import { errands } from "@db/schema/errands";
import { channelIdentities } from "@db/schema/messaging";
import { standingConversations } from "@db/services/automations";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  listNudgeCandidates,
  takeConnectedForHelp,
} from "@db/services/proactive-help";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

describe("the help sweep's rotation (cold audit 136)", () => {
  it("reaches all 150 connected accounts in two sweeps of 100", async () => {
    const base = Date.now() - 30 * dayMs;
    const ids = Array.from(
      { length: 150 },
      (_, index) => `help-${String(index).padStart(3, "0")}`
    );
    await database
      .insert(user)
      .values(
        ids.map((id) => ({ id, name: id, email: `${id}@channel.invalid` }))
      );
    await database.insert(connectorAccounts).values(
      ids.map((id, index) => ({
        userId: id,
        provider: "google",
        subjectHash: `hash-${id}`,
        market: "dev",
        abilities: ["mail.read"],
        sealedKey: "sealed",
        sealedAccess: "sealed",
        accessExpiresAt: new Date(base + dayMs),
        createdAt: new Date(base + index * minuteMs),
      }))
    );
    const first = await takeConnectedForHelp(database, {
      provider: "google",
      limit: 100,
      now: Date.now(),
    });
    const second = await takeConnectedForHelp(database, {
      provider: "google",
      limit: 100,
      now: Date.now() + minuteMs,
    });
    expect(first).toHaveLength(100);
    // The first sweep is the oldest 100, as it always was.
    expect(first.map(({ userId }) => userId)).toEqual(ids.slice(0, 100));
    const reached = new Set([...first, ...second].map(({ userId }) => userId));
    expect(reached.size).toBe(150);
    // The second sweep starts with the 50 never looked at, then the ones looked at longest ago.
    expect(second.slice(0, 50).map(({ userId }) => userId)).toEqual(
      ids.slice(100)
    );
  });
});

describe("the weekly recap's rotation (cold audit 136)", () => {
  it("reads every conversation with standing work across sweeps, a page at a time", async () => {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: "recap-owner",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "recap-owner@channel.invalid",
    });
    const conversationIds: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Seven rows, in a line.
      const id = await ensureConversation(database, {
        channel: "simulator",
        providerConversationId: `recap-thread-${String(index)}`,
        userId: identity.userId,
        market: "dev",
      });
      conversationIds.push(id);
    }
    await database.insert(errands).values(
      conversationIds.map((conversationId, index) => ({
        conversationId,
        userId: identity.userId,
        market: "dev",
        channel: "simulator",
        subjectHash: "hash-recap-owner",
        handle: index + 1,
        kind: "watch" as const,
        sourceId: `recap-watch-${String(index)}`,
        label: "a watch",
      }))
    );
    const first = await standingConversations(database, { limit: 3 });
    const second = await standingConversations(database, {
      limit: 3,
      after: first.at(-1),
    });
    const third = await standingConversations(database, {
      limit: 3,
      after: second.at(-1),
    });
    expect(first).toHaveLength(3);
    expect(third).toHaveLength(1);
    expect(new Set([...first, ...second, ...third])).toEqual(
      new Set(conversationIds)
    );
  });
});

describe("the weekly recap's page, in a plan that does not sort (cold audit 136, B2V13)", () => {
  it("reads every conversation across pages when Postgres takes the distinct ids by hash", async () => {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: "recap-hash-owner",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "recap-hash-owner@channel.invalid",
    });
    const conversationIds: string[] = [];
    for (let index = 0; index < 40; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Forty rows, in a line.
      const id = await ensureConversation(database, {
        channel: "simulator",
        providerConversationId: `recap-hash-thread-${String(index)}`,
        userId: identity.userId,
        market: "dev",
      });
      conversationIds.push(id);
    }
    await database.insert(errands).values(
      conversationIds.map((conversationId, index) => ({
        conversationId,
        userId: identity.userId,
        market: "dev",
        channel: "simulator",
        subjectHash: "hash-recap-hash-owner",
        handle: index + 1,
        kind: "routine" as const,
        sourceId: `recap-hash-routine-${String(index)}`,
        label: "a routine",
      }))
    );
    // A real Postgres may take DISTINCT by hash, in no order; this makes PGlite do the same.
    await client.exec("SET enable_sort = off");
    try {
      const seen: string[] = [];
      let after: string | undefined;
      for (let sweep = 0; sweep < 20; sweep += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the last.
        const page = await standingConversations(database, { limit: 5, after });
        seen.push(...page);
        if (page.length < 5) break;
        after = page.at(-1);
      }
      expect(
        conversationIds.filter((id) => !seen.includes(id)),
        "a page in no order, cut by the id after the last one read, skipped conversations for good"
      ).toEqual([]);
    } finally {
      await client.exec("RESET enable_sort");
    }
  });
});

describe("the sign-up nudge's page (cold audit 327)", () => {
  it("takes the one who joined earliest and can be nudged, behind 101 who joined later", async () => {
    const now = Date.now();
    const channel = "simulator";
    // 101 people who joined an hour ago, whom no nudge stage is due for yet (the first is at four
    // hours), so the sweep passes over every one, and one who joined six days ago, whose day-one
    // nudge is due. A page taken in no order can hold only the 101 (by id, it does: "zz-" sorts last).
    const later = Array.from(
      { length: 101 },
      (_, index) => `later-${String(index).padStart(3, "0")}`
    );
    const all = [...later, "zz-earliest"];
    await database
      .insert(user)
      .values(
        all.map((id) => ({ id, name: id, email: `${id}@channel.invalid` }))
      );
    await database.insert(channelIdentities).values(
      all.map((id) => ({
        channel,
        externalId: `ext-${id}`,
        userId: id,
        market: "dev",
        method: "channel_sender",
        createdAt: new Date(
          id === "zz-earliest" ? now - 6 * dayMs : now - 60 * minuteMs
        ),
      }))
    );
    const candidates = await listNudgeCandidates(database, {
      joinedBefore: new Date(now),
      joinedAfter: new Date(now - 7 * dayMs),
      limit: 100,
    });
    // Oldest first: the one nearest the seven-day cut-off leads the page, so however many joined
    // later, it is read before it ages out.
    expect(candidates[0]?.userId).toBe("zz-earliest");
    const joined = candidates.map(({ joinedAt }) => joinedAt?.getTime() ?? 0);
    expect(joined).toEqual(joined.toSorted((left, right) => left - right));
  });
});
