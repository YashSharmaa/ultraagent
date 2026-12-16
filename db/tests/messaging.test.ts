import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "../schema/auth";
import {
  channelDeclines,
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "../schema/messaging";
import { workspaceMemberships, workspaces } from "../schema/workspaces";
import {
  readMemoryDocument,
  writeMemoryDocument,
} from "../services/memory-documents";
import {
  claimBurst,
  claimDecline,
  claimDisclosureSend,
  disclosureSendState,
  markDisclosed,
  duplicateIsCovered,
  releaseDecline,
  purgeExpiredDeclines,
  listStrandedConversations,
  listSilentTurns,
  conversationBacklog,
  ensureConversation,
  finishOutboundMessage,
  markBurstDispatched,
  newestInboundId,
  oldestUnclaimedAgeMs,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
  recentTranscript,
  recordSpokenWords,
  recordTurnProgress,
  findOutboundByProviderId,
  lastTurnEndedTheSession,
  reserveOutboundMessage,
  settleConversationTurn,
  storeInboundMessage,
  turnDeliveryState,
  claimDeferredOutbound,
  deferOutboundMessage,
  listDueDeferred,
  listExpiredDeferredClaims,
  listStuckReplies,
  settleExpiredDeferredClaim,
  settleStuckReply,
} from "../services/messaging";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(channelDeclines);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
});

afterAll(async () => {
  await client.close();
});

function newIdentity(externalId = "person-1") {
  return {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  };
}

async function aConversation(externalId = "person-1") {
  const { identity } = await provisionChannelIdentity(
    database,
    newIdentity(externalId)
  );
  return ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
}

let eventCounter = 0;
function inbound(conversationId: string, body: string, eventId?: string) {
  eventCounter += 1;
  return storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: eventId ?? `event-${String(eventCounter)}`,
    providerMessageId: `message-${String(eventCounter)}`,
    body,
  });
}

describe("identity", () => {
  it("creates a person the first time and finds them after that", async () => {
    const first = await provisionChannelIdentity(database, newIdentity());
    const second = await provisionChannelIdentity(database, newIdentity());
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.identity.userId).toBe(first.identity.userId);
    expect(await database.select().from(user)).toHaveLength(1);
  });

  it("gives a new person a workspace they own", async () => {
    await provisionChannelIdentity(database, newIdentity());
    const [membership] = await database.select().from(workspaceMemberships);
    expect(membership?.role).toBe("owner");
    expect(membership?.userId).toMatch(/^better-auth:/u);
  });

  it("survives replicas racing on the same first message", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        provisionChannelIdentity(database, newIdentity())
      )
    );
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.identity.userId)).size).toBe(1);
    expect(await database.select().from(user)).toHaveLength(1);
  });

  it("stores a phone only when the channel verified it", async () => {
    const without = await provisionChannelIdentity(database, newIdentity("a"));
    expect(without.identity.phoneE164).toBeNull();
    expect(without.identity.phoneVerifiedAt).toBeNull();
    const withPhone = await provisionChannelIdentity(database, {
      ...newIdentity("b"),
      verifiedPhone: "+14155550100",
    });
    expect(withPhone.identity.phoneE164).toBe("+14155550100");
    expect(withPhone.identity.phoneVerifiedAt).toBeInstanceOf(Date);
  });

  it("gives a new way of reaching someone its own account, whatever number it has", async () => {
    // A number gets recycled. Whoever holds it now is not owed the last holder's history.
    const first = await provisionChannelIdentity(database, {
      ...newIdentity("telegram-id"),
      verifiedPhone: "+14155550100",
    });
    const second = await provisionChannelIdentity(database, {
      ...newIdentity("imessage-handle"),
      verifiedPhone: "+14155550100",
    });
    expect(second.identity.userId).not.toBe(first.identity.userId);
    expect(second.identity.phoneE164).toBe("+14155550100");
    const accounts = await database.select().from(user);
    expect(new Set(accounts.map((account) => account.phoneNumber))).toEqual(
      new Set(["+14155550100", null])
    );
  });

  it("does not need a phone to tell two people apart", async () => {
    const one = await provisionChannelIdentity(database, newIdentity("a"));
    const two = await provisionChannelIdentity(database, newIdentity("b"));
    expect(one.identity.userId).not.toBe(two.identity.userId);
  });

  describe("the first disclosure", () => {
    async function conversation() {
      const { identity } = await provisionChannelIdentity(
        database,
        newIdentity()
      );
      return ensureConversation(database, {
        channel: "simulator",
        providerConversationId: "thread",
        userId: identity.userId,
        market: "dev",
      });
    }
    const send = (conversationId: string) =>
      claimDisclosureSend(database, {
        conversationId,
        channel: "simulator",
        body: "I'm an AI.",
      });
    const disclosedAt = async () => {
      const [row] = await database.select().from(channelIdentities);
      return row?.disclosedAt;
    };

    it("is claimed by one sender at a time, across replicas", async () => {
      const conversationId = await conversation();
      const claims = await Promise.all(
        Array.from({ length: 5 }, () => send(conversationId))
      );
      expect(claims.filter((id) => id !== undefined)).toHaveLength(1);
    });

    it("is not a fact about the person until the send has worked", async () => {
      const conversationId = await conversation();
      await send(conversationId);
      expect(await disclosedAt()).toBeNull();
      await markDisclosed(database, "simulator", "person-1");
      expect(await disclosedAt()).toBeInstanceOf(Date);
    });

    it("can be tried again after a failed send, and only then", async () => {
      const conversationId = await conversation();
      const first = await send(conversationId);
      if (first === undefined) throw new Error("expected a claim");
      expect(await send(conversationId)).toBeUndefined();
      await finishOutboundMessage(database, first, "failed");
      expect(await disclosureSendState(database, conversationId)).toBe(
        "failed"
      );
      const second = await send(conversationId);
      expect(second).toBe(first);
      expect(await disclosureSendState(database, conversationId)).toBe(
        "sending"
      );
    });

    it("can be taken over when the sender died holding it", async () => {
      const conversationId = await conversation();
      await send(conversationId);
      await database
        .update(conversationMessages)
        .set({ createdAt: sql`now() - interval '1 minute'` });
      expect(await send(conversationId)).toBeDefined();
    });

    it("is not sent twice once it has gone out", async () => {
      const conversationId = await conversation();
      const first = await send(conversationId);
      if (first === undefined) throw new Error("expected a claim");
      await finishOutboundMessage(database, first, "sent");
      expect(await send(conversationId)).toBeUndefined();
    });
  });
});

describe("declines", () => {
  const decline = {
    channel: "simulator",
    handleHash: "abc",
    market: "eu",
    country: "DE",
    windowMs: 30 * 24 * 60 * 60 * 1000,
  };

  it("tells a person once inside the window", async () => {
    expect(await claimDecline(database, decline)).toBe(true);
    expect(await claimDecline(database, decline)).toBe(false);
  });

  it("can tell them again after the window", async () => {
    await claimDecline(database, decline);
    await database
      .update(channelDeclines)
      .set({ declinedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) });
    expect(await claimDecline(database, decline)).toBe(true);
  });

  it("stores a hash and a country, and nothing about the message", async () => {
    await claimDecline(database, decline);
    expect(await database.select().from(channelDeclines)).toEqual([
      expect.objectContaining({ handleHash: "abc", country: "DE" }),
    ]);
    const columns = Object.keys(
      (await database.select().from(channelDeclines))[0] ?? {}
    );
    expect(columns.toSorted()).toEqual([
      "channel",
      "country",
      "declinedAt",
      "handleHash",
    ]);
  });
});

describe("inbound messages", () => {
  it("dedupes on the provider event id, and hands back the same row", async () => {
    const conversationId = await aConversation();
    const first = await inbound(conversationId, "hi", "event-same");
    const retry = await inbound(conversationId, "hi", "event-same");
    expect(first.duplicate).toBe(false);
    expect(retry).toMatchObject({ id: first.id, duplicate: true });
    expect(await database.select().from(conversationMessages)).toHaveLength(1);
  });

  it("does not confuse the same event id on another channel", async () => {
    const conversationId = await aConversation();
    await inbound(conversationId, "hi", "shared-id");
    const other = await storeInboundMessage(database, {
      conversationId,
      channel: "telegram",
      providerEventId: "shared-id",
      providerMessageId: "m",
      body: "hi",
    });
    expect(other.duplicate).toBe(false);
  });
});

describe("burst claims", () => {
  it("answers a burst once, from the handler of the newest message", async () => {
    const conversationId = await aConversation();
    const first = await inbound(conversationId, "one");
    const second = await inbound(conversationId, "two");

    // The first handler wakes up, and sees it is not the newest.
    expect(
      await claimBurst(database, {
        conversationId,
        throughId: first.id,
        claimKey: "a",
      })
    ).toEqual([]);

    const claimed = await claimBurst(database, {
      conversationId,
      throughId: second.id,
      claimKey: "b",
    });
    expect(claimed.map((row) => row.body).toSorted()).toEqual(["one", "two"]);
  });

  it("lets exactly one of several racing handlers win", async () => {
    const conversationId = await aConversation();
    const message = await inbound(conversationId, "hi");
    const claims = await Promise.all(
      ["a", "b", "c", "d"].map((claimKey) =>
        claimBurst(database, {
          conversationId,
          throughId: message.id,
          claimKey,
        })
      )
    );
    expect(claims.filter((rows) => rows.length > 0)).toHaveLength(1);
  });

  it("does not answer a retried webhook twice", async () => {
    const conversationId = await aConversation();
    const message = await inbound(conversationId, "hi", "same");
    await claimBurst(database, {
      conversationId,
      throughId: message.id,
      claimKey: "a",
    });
    await markBurstDispatched(database, "a");
    const retry = await inbound(conversationId, "hi", "same");
    expect(
      await claimBurst(database, {
        conversationId,
        throughId: retry.id,
        claimKey: "b",
      })
    ).toEqual([]);
  });

  it("recovers a claim whose process died before dispatching", async () => {
    const conversationId = await aConversation();
    const message = await inbound(conversationId, "hi");
    await claimBurst(database, {
      conversationId,
      throughId: message.id,
      claimKey: "dead",
    });
    expect(
      await claimBurst(database, {
        conversationId,
        throughId: message.id,
        claimKey: "too-soon",
      })
    ).toEqual([]);
    // Past the three-minute lease, so the process that held it died (A2B5).
    await database
      .update(conversationMessages)
      .set({ claimedAt: new Date(Date.now() - 4 * 60_000) });
    const recovered = await claimBurst(database, {
      conversationId,
      throughId: message.id,
      claimKey: "retry",
    });
    expect(recovered.map((row) => row.body)).toEqual(["hi"]);
  });

  it("does not recover a claim that was dispatched", async () => {
    const conversationId = await aConversation();
    const message = await inbound(conversationId, "hi");
    await claimBurst(database, {
      conversationId,
      throughId: message.id,
      claimKey: "a",
    });
    await markBurstDispatched(database, "a");
    await database
      .update(conversationMessages)
      .set({ claimedAt: new Date(Date.now() - 120_000) });
    expect(
      await claimBurst(database, {
        conversationId,
        throughId: message.id,
        claimKey: "b",
      })
    ).toEqual([]);
  });

  it("never claims across conversations", async () => {
    const one = await aConversation("a");
    const two = await aConversation("b");
    await inbound(one, "for one");
    const message = await inbound(two, "for two");
    const claimed = await claimBurst(database, {
      conversationId: two,
      throughId: message.id,
      claimKey: "x",
    });
    expect(claimed.map((row) => row.body)).toEqual(["for two"]);
  });

  it("knows how long the oldest unanswered message has waited", async () => {
    const conversationId = await aConversation();
    expect(await oldestUnclaimedAgeMs(database, conversationId)).toBe(0);
    await inbound(conversationId, "hi");
    await database
      .update(conversationMessages)
      .set({ createdAt: sql`now() - interval '2 seconds'` });
    expect(
      await oldestUnclaimedAgeMs(database, conversationId)
    ).toBeGreaterThan(1500);
  });

  // created_at rounds to the millisecond, and it can round up past now().
  it("never reports a negative age", async () => {
    const conversationId = await aConversation();
    await inbound(conversationId, "hi");
    await database
      .update(conversationMessages)
      .set({ createdAt: sql`now() + interval '5 seconds'` });
    expect(await oldestUnclaimedAgeMs(database, conversationId)).toBe(0);
  });

  describe("a retried webhook", () => {
    const stored = (conversationId: string) =>
      storeInboundMessage(database, {
        conversationId,
        channel: "simulator",
        providerEventId: "same-event",
        providerMessageId: "m",
        body: "hi",
      });

    it("is covered while the first delivery is still on it", async () => {
      const conversationId = await aConversation();
      const first = await stored(conversationId);
      expect(first.duplicate).toBe(false);
      expect(duplicateIsCovered(first, Date.now())).toBe(false);
      const again = await stored(conversationId);
      expect(duplicateIsCovered(again, Date.now())).toBe(true);
    });

    it("is covered once the message has been answered", async () => {
      const conversationId = await aConversation();
      await stored(conversationId);
      await database
        .update(conversationMessages)
        .set({ dispatchedAt: sql`now()`, claimKey: "turn" });
      const later = Date.now() + 3_600_000;
      expect(duplicateIsCovered(await stored(conversationId), later)).toBe(
        true
      );
    });

    it("takes over when the first delivery died before claiming", async () => {
      const conversationId = await aConversation();
      await stored(conversationId);
      const later = Date.now() + 60_000;
      expect(duplicateIsCovered(await stored(conversationId), later)).toBe(
        false
      );
    });

    it("takes over when the claim belonged to a process that died", async () => {
      const conversationId = await aConversation();
      await stored(conversationId);
      await database.update(conversationMessages).set({
        claimKey: "turn",
        claimedAt: sql`now() - interval '5 minutes'`,
      });
      expect(duplicateIsCovered(await stored(conversationId), Date.now())).toBe(
        false
      );
    });
  });
});

function now() {
  return Date.now();
}

describe("recovery after a process died", () => {
  async function strandedRow(conversationId: string) {
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "simulator",
      direction: "in",
      body: "hello?",
      status: "received",
      createdAt: new Date(Date.now() - 60_000),
    });
  }

  it("finds a message nobody claimed, and not a fresh one", async () => {
    const conversationId = await aConversation();
    await strandedRow(conversationId);
    const stranded = await listStrandedConversations(database, {
      olderThanMs: 15_000,
      limit: 10,
      now: now(),
    });
    expect(stranded.map((row) => row.conversationId)).toEqual([conversationId]);
    expect(stranded[0]?.throughId).toBeTypeOf("bigint");
    expect(
      await listStrandedConversations(database, {
        olderThanMs: 120_000,
        limit: 10,
        now: now(),
      })
    ).toEqual([]);
  });

  it("finds a claim whose process died before dispatching", async () => {
    const conversationId = await aConversation();
    await strandedRow(conversationId);
    await database.update(conversationMessages).set({
      claimKey: "turn",
      claimedAt: sql`now() - interval '5 minutes'`,
    });
    expect(
      await listStrandedConversations(database, {
        olderThanMs: 15_000,
        limit: 10,
        now: now(),
      })
    ).toHaveLength(1);
  });

  it("leaves alone a claim that was dispatched", async () => {
    const conversationId = await aConversation();
    await strandedRow(conversationId);
    await database.update(conversationMessages).set({
      claimKey: "turn",
      claimedAt: sql`now() - interval '5 minutes'`,
      dispatchedAt: sql`now() - interval '5 minutes'`,
    });
    expect(
      await listStrandedConversations(database, {
        olderThanMs: 15_000,
        limit: 10,
        now: now(),
      })
    ).toEqual([]);
  });

  it("finds a turn that went quiet, and not one still making progress", async () => {
    const conversationId = await aConversation();
    const old = Date.now() - 600_000;
    await database.insert(conversationTurns).values([
      {
        turnKey: "quiet",
        conversationId,
        market: "dev",
        stages: { dispatched: old },
        createdAt: new Date(old),
      },
      {
        turnKey: "working",
        conversationId,
        market: "dev",
        stages: { dispatched: old, model_request: Date.now() },
        createdAt: new Date(old),
      },
    ]);
    const silent = await listSilentTurns(database, {
      noProgressMs: 300_000,
      noAnswerMs: 86_400_000,
      limit: 10,
      now: now(),
    });
    expect(silent.map((row) => row.turnKey)).toEqual(["quiet"]);
    expect(silent[0]?.waitingOnAnswer).toBe(false);
  });

  it("leaves a turn waiting on someone's answer, for a day, and then lets it go", async () => {
    const conversationId = await aConversation();
    const dayMs = 24 * 60 * 60 * 1000;
    const hoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    const daysAgo = Date.now() - 3 * dayMs;
    await database.insert(conversationTurns).values([
      {
        turnKey: "asked-recently",
        conversationId,
        market: "dev",
        stages: { dispatched: hoursAgo, asked: hoursAgo + 1000 },
        createdAt: new Date(hoursAgo),
      },
      {
        turnKey: "asked-long-ago",
        conversationId,
        market: "dev",
        stages: { dispatched: daysAgo, asked: daysAgo + 1000 },
        createdAt: new Date(daysAgo),
      },
      {
        turnKey: "answered-and-stopped",
        conversationId,
        market: "dev",
        stages: {
          dispatched: hoursAgo,
          asked: hoursAgo + 1000,
          answered: hoursAgo + 2000,
        },
        createdAt: new Date(hoursAgo),
      },
    ]);
    const silent = await listSilentTurns(database, {
      noProgressMs: 300_000,
      noAnswerMs: dayMs,
      limit: 10,
      now: now(),
    });
    expect(
      silent
        .map((row) => [row.turnKey, row.waitingOnAnswer])
        .toSorted(([left], [right]) =>
          String(left).localeCompare(String(right))
        )
    ).toEqual([
      ["answered-and-stopped", false],
      ["asked-long-ago", true],
    ]);
  });
});

describe("declines over time", () => {
  const dayMs = 24 * 60 * 60 * 1000;
  const windows = { heldWindowMs: 30 * dayMs, defaultWindowMs: 365 * dayMs };
  const row = (
    handleHash: string,
    country: string | null,
    ageDays: number
  ) => ({
    channel: "simulator",
    handleHash,
    country,
    declinedAt: new Date(Date.now() - ageDays * dayMs),
  });

  it("forgets a held country's hash after 30 days and any other's after a year", async () => {
    await database
      .insert(channelDeclines)
      .values([
        row("held-old", "DE", 31),
        row("held-new", "DE", 29),
        row("other-mid", "US", 200),
        row("other-old", "US", 400),
        row("denied-mid", null, 200),
      ]);
    const removed = await purgeExpiredDeclines(database, {
      ...windows,
      heldCountries: ["DE"],
      now: Date.now(),
    });
    expect(removed).toBe(2);
    const left = await database.select().from(channelDeclines);
    expect(left.map((entry) => entry.handleHash).toSorted()).toEqual([
      "denied-mid",
      "held-new",
      "other-mid",
    ]);
  });

  it("lets a person be told after a send that failed", async () => {
    const decline = {
      channel: "simulator",
      handleHash: "failed-send",
      windowMs: 30 * dayMs,
    };
    expect(await claimDecline(database, decline)).toBe(true);
    expect(await claimDecline(database, decline)).toBe(false);
    await releaseDecline(database, "simulator", "failed-send");
    expect(await claimDecline(database, decline)).toBe(true);
  });
});

describe("outbound messages", () => {
  async function outbound(conversationId: string, key: string) {
    return reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: key,
      turnKey: "turn",
      body: "reply",
    });
  }

  it("reserves a send once, so a replayed event cannot message twice", async () => {
    const conversationId = await aConversation();
    expect(await outbound(conversationId, "k")).toBeDefined();
    expect(await outbound(conversationId, "k")).toBeUndefined();
  });

  it("orders outbound and inbound on one sequence", async () => {
    const conversationId = await aConversation();
    const first = await inbound(conversationId, "hi");
    const reply = await outbound(conversationId, "k");
    const second = await inbound(conversationId, "more");
    expect(reply).toBeGreaterThan(first.id);
    expect(second.id).toBeGreaterThan(reply ?? 0n);
    expect(await newestInboundId(database, conversationId)).toBe(second.id);
  });

  it("reports what came of a turn", async () => {
    const conversationId = await aConversation();
    expect(await turnDeliveryState(database, "turn")).toEqual({
      delivered: false,
      answered: false,
      replied: false,
      droppedAsStale: false,
      answeredFromRecord: false,
      narrationSent: false,
      apologized: false,
    });
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "turn:status",
      turnKey: "turn",
      body: "checking",
    });
    expect((await turnDeliveryState(database, "turn")).delivered).toBe(false);
    await finishOutboundMessage(database, id ?? 0n, "sent", ["provider-1"]);
    expect(await turnDeliveryState(database, "turn")).toMatchObject({
      delivered: true,
      narrationSent: true,
    });
    const [row] = await database
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.id, id ?? 0n));
    expect(row?.providerMessageId).toBe("provider-1");
  });

  it.each(["turn:reply:part", "turn:ask:question"])(
    "counts %s held for a provider's wait as answered",
    async (key) => {
      const conversationId = await aConversation();
      expect((await turnDeliveryState(database, "turn")).answered).toBe(false);
      const id = await reserveOutboundMessage(database, {
        conversationId,
        channel: "simulator",
        idempotencyKey: key,
        turnKey: "turn",
        body: "held",
      });
      await deferOutboundMessage(database, id ?? 0n, {
        retryAt: new Date(Date.now() + 60_000).toISOString(),
        firstDeferredAt: new Date().toISOString(),
        bubbles: ["held"],
        landedIds: [],
      });
      expect((await turnDeliveryState(database, "turn")).answered).toBe(true);
    }
  );

  it("gives triage what the person actually saw", async () => {
    const conversationId = await aConversation();
    await inbound(conversationId, "first");
    const sent = await outbound(conversationId, "sent");
    await finishOutboundMessage(database, sent ?? 0n, "sent");
    await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "dropped",
      body: "never seen",
      status: "suppressed",
    });
    await inbound(conversationId, "second");
    expect(await recentTranscript(database, conversationId, 10)).toMatchObject([
      { direction: "in", body: "first" },
      { direction: "out", body: "reply" },
      { direction: "in", body: "second" },
    ]);
    const lastTwo = await recentTranscript(database, conversationId, 2);
    expect(lastTwo.map((row) => row.body)).toEqual(["reply", "second"]);
  });
});

describe("the backlog a turn is told about", () => {
  it("says nothing owed after a delivered reply", async () => {
    const conversationId = await aConversation();
    await inbound(conversationId, "hi");
    const reply = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "k",
      body: "hello",
    });
    await finishOutboundMessage(database, reply ?? 0n, "sent");
    await inbound(conversationId, "more");
    expect(
      await conversationBacklog(database, { conversationId, turnKey: "now" })
    ).toEqual({ unansweredEarlier: false, lastReplyCutAt: undefined });
  });

  it("says something is owed after a reply that never reached them", async () => {
    const conversationId = await aConversation();
    const failed = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "t:reply:1",
      turnKey: "t",
      body: "lost",
    });
    if (failed === undefined) throw new Error("expected a reservation");
    await finishOutboundMessage(database, failed, "failed");
    // The apology that followed it is not an answer to anything.
    const apology = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "t:failure",
      turnKey: "t",
      body: "sorry",
    });
    if (apology === undefined) throw new Error("expected a reservation");
    await finishOutboundMessage(database, apology, "sent");
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(true);
  });

  it("says something is owed after a suppressed reply", async () => {
    const conversationId = await aConversation();
    await inbound(conversationId, "hi");
    await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "t:stale:1",
      body: "stale",
      status: "suppressed",
    });
    await inbound(conversationId, "more");
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(true);
  });

  it("says something is owed when the reply was held back after this message landed", async () => {
    const conversationId = await aConversation();
    await inbound(conversationId, "name one fruit");
    // This message is why the reply is held back, so the reply's row comes after it.
    await inbound(conversationId, "actually a vegetable");
    await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "turn-1:stale:part",
      body: "apple",
      status: "suppressed",
    });
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(true);
  });

  it("says nothing is owed by an unfinished turn that has already answered", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "earlier",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    const reply = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "earlier:reply:part",
      turnKey: "earlier",
      body: "here you go",
    });
    await finishOutboundMessage(database, reply ?? 0n, "sent");
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(false);
  });

  it("says something is owed while a running turn has only said what it is doing", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "earlier",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    const status = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "earlier:status",
      turnKey: "earlier",
      body: "on it",
    });
    await finishOutboundMessage(database, status ?? 0n, "sent");
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(true);
  });

  it("says something is owed while an earlier turn is still running", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "earlier",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    await inbound(conversationId, "more");
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(true);
  });

  it.each(["failed", "unavailable"])(
    "says something is owed when an earlier turn ended %s",
    async (outcome) => {
      const conversationId = await aConversation();
      await openConversationTurn(database, {
        turnKey: "earlier",
        conversationId,
        market: "dev",
        stages: {},
        tags: {},
      });
      await settleConversationTurn(database, {
        turnKey: "earlier",
        conversationId,
        outcome,
        settledAt: Date.now(),
      });
      await inbound(conversationId, "still there?");
      expect(
        (
          await conversationBacklog(database, {
            conversationId,
            turnKey: "now",
          })
        ).unansweredEarlier
      ).toBe(true);
    }
  );

  it("owes nothing once an earlier turn completed", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "earlier",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    await settleConversationTurn(database, {
      turnKey: "earlier",
      conversationId,
      outcome: "completed",
      settledAt: Date.now(),
    });
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .unansweredEarlier
    ).toBe(false);
  });

  it("says where the last reply was cut", async () => {
    const conversationId = await aConversation();
    const reply = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "t:reply:1",
      body: "long reply",
      cutAt: "the last words seen",
    });
    await finishOutboundMessage(database, reply ?? 0n, "sent");
    await inbound(conversationId, "more please");
    expect(
      (await conversationBacklog(database, { conversationId, turnKey: "now" }))
        .lastReplyCutAt
    ).toBe("the last words seen");
  });
});

describe("turn timing", () => {
  it("merges stages from writers that know nothing of each other", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "t",
      conversationId,
      market: "dev",
      stages: { webhook: 1 },
      tags: { route: "chat" },
    });
    await Promise.all([
      recordTurnProgress(database, "t", { stages: { typing: 2 } }),
      recordTurnProgress(database, "t", { stages: { triage: 3 } }),
      recordTurnProgress(database, "t", { tags: { triage: "answered" } }),
    ]);
    const turn = await readConversationTurn(database, "t");
    expect(turn?.stages).toEqual({ webhook: 1, typing: 2, triage: 3 });
    expect(turn?.tags).toEqual({ route: "chat", triage: "answered" });
  });

  it("settles a turn and anything steering folded into it", async () => {
    const conversationId = await aConversation();
    await Promise.all(
      ["steered-into", "latest"].map((turnKey) =>
        openConversationTurn(database, {
          turnKey,
          conversationId,
          market: "dev",
          stages: {},
          tags: {},
        })
      )
    );
    await settleConversationTurn(database, {
      turnKey: "latest",
      conversationId,
      outcome: "completed",
      settledAt: 9,
    });
    expect((await readConversationTurn(database, "latest"))?.stages).toEqual({
      settled: 9,
    });
    expect(
      (await readConversationTurn(database, "steered-into"))?.outcome
    ).toBe("superseded");
  });
});

describe("memory documents", () => {
  beforeEach(async () => {
    await database.delete(memoryDocuments);
  });

  it("has nothing for a key it has never seen", async () => {
    expect(await readMemoryDocument(database, "k")).toBeUndefined();
  });

  it("creates a document only if it does not exist", async () => {
    expect(
      await writeMemoryDocument(database, {
        key: "k",
        content: "one",
        expectedVersion: null,
      })
    ).toBe(1);
    expect(
      await writeMemoryDocument(database, {
        key: "k",
        content: "two",
        expectedVersion: null,
      })
    ).toBeUndefined();
    expect(await readMemoryDocument(database, "k")).toEqual({
      content: "one",
      version: 1,
    });
  });

  it("refuses a write from someone holding a stale version", async () => {
    await writeMemoryDocument(database, {
      key: "k",
      content: "one",
      expectedVersion: null,
    });
    const writes = await Promise.all(
      ["a", "b"].map((content) =>
        writeMemoryDocument(database, {
          key: "k",
          content,
          expectedVersion: 1,
        })
      )
    );
    expect(writes.filter((version) => version === 2)).toHaveLength(1);
    expect(writes.filter((version) => version === undefined)).toHaveLength(1);
  });
});

describe("a message deleted as it came in", () => {
  async function deleted(conversationId: string, eventId: string) {
    return storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: eventId,
      providerMessageId: eventId,
      body: "[Message deleted: it held card details.]",
      deletedAs: eventId,
    });
  }

  it("is nobody's to answer, and a burst or a sweep walks past it", async () => {
    const conversationId = await aConversation();
    const { id } = await deleted(conversationId, "event-card");
    expect(
      await claimBurst(database, {
        conversationId,
        throughId: id,
        claimKey: "turn",
      })
    ).toEqual([]);
    expect(await oldestUnclaimedAgeMs(database, conversationId)).toBe(0);
    expect(
      await listStrandedConversations(database, {
        olderThanMs: 0,
        limit: 10,
        now: Date.now() + 120_000,
      })
    ).toEqual([]);
  });

  it("does not keep a message before it waiting, or make a reply to it stale", async () => {
    const conversationId = await aConversation();
    const earlier = await inbound(conversationId, "hello");
    await deleted(conversationId, "event-card");
    expect(await newestInboundId(database, conversationId)).toBe(earlier.id);
    expect(
      await claimBurst(database, {
        conversationId,
        throughId: earlier.id,
        claimKey: "turn",
      })
    ).toHaveLength(1);
  });

  it("is already covered when a provider sends it again", async () => {
    const conversationId = await aConversation();
    await deleted(conversationId, "event-card");
    const again = await deleted(conversationId, "event-card");
    expect(again.duplicate).toBe(true);
    expect(duplicateIsCovered(again, Date.now())).toBe(true);
  });
});

describe("what a voice note said", () => {
  it("replaces the note about it, and the audio is done with", async () => {
    const conversationId = await aConversation();
    const { id } = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: "event-voice",
      providerMessageId: "message-voice",
      body: "[sent a voice note]",
      attachments: [
        { kind: "voice", mediaType: "audio/ogg", reference: "ref-1" },
        { kind: "image", mediaType: "image/png", reference: "ref-2" },
      ],
    });
    await recordSpokenWords(database, {
      id,
      body: "[voice note] hello",
      attachments: [
        { kind: "image", mediaType: "image/png", reference: "ref-2" },
      ],
    });
    const [row] = await database
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.id, id));
    expect(row?.body).toBe("[voice note] hello");
    expect(row?.attachments).toMatchObject([{ reference: "ref-2" }]);
    expect(
      (await recentTranscript(database, conversationId, 5)).map(
        (line) => line.body
      )
    ).toEqual(["[voice note] hello"]);
  });
});

describe("a reply that went as several bubbles", () => {
  it("can be found by the id of any of them", async () => {
    const conversationId = await aConversation();
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "turn:reply:part",
      turnKey: "turn",
      body: "a long reply",
    });
    await finishOutboundMessage(database, id ?? 0n, "sent", [
      "bubble-1",
      "bubble-2",
      "bubble-3",
    ]);
    const find = (providerMessageId: string) =>
      findOutboundByProviderId(database, {
        channel: "simulator",
        providerConversationId: "thread-person-1",
        providerMessageId,
      });
    for (const bubble of ["bubble-1", "bubble-2", "bubble-3"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time reads better here.
      expect((await find(bubble))?.id).toBe(id);
    }
    expect(await find("bubble-4")).toBeUndefined();
  });
});

const pause = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 5);
  });

describe("whether a session can go on", () => {
  async function turn(
    conversationId: string,
    turnKey: string,
    tags: Readonly<Record<string, string>> = {}
  ) {
    await openConversationTurn(database, {
      turnKey,
      conversationId,
      market: "dev",
      stages: {},
      tags,
    });
  }

  it("cannot once a vendor has refused what it holds", async () => {
    const conversationId = await aConversation();
    const asked = (turnKey: string) =>
      lastTurnEndedTheSession(database, { conversationId, turnKey });
    expect(await asked("first")).toBe(false);
    await turn(conversationId, "first");
    await pause();
    await turn(conversationId, "refused", { vendor_refused: "a-model" });
    await pause();
    await turn(conversationId, "next");
    // The turn asking is on record by now. It is the one before that which says.
    expect(await asked("next")).toBe(true);
    await pause();
    await turn(conversationId, "after");
    expect(await asked("after")).toBe(false);
  });

  it("cannot once a watchdog gave up on the last turn", async () => {
    const conversationId = await aConversation();
    await turn(conversationId, "quiet");
    await settleConversationTurn(database, {
      turnKey: "quiet",
      conversationId,
      outcome: "abandoned",
      settledAt: Date.now(),
    });
    await pause();
    await turn(conversationId, "next");
    expect(
      await lastTurnEndedTheSession(database, {
        conversationId,
        turnKey: "next",
      })
    ).toBe(true);
  });
});

describe("a turn a steering message folded in", () => {
  it("comes back from the settling, so what it was holding can be let go", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "earlier",
      conversationId,
      market: "dev",
      stages: {},
      tags: { uploads: "1" },
    });
    await openConversationTurn(database, {
      turnKey: "later",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    const folded = await settleConversationTurn(database, {
      turnKey: "later",
      conversationId,
      outcome: "completed",
      settledAt: Date.now(),
    });
    expect(folded).toEqual([{ turnKey: "earlier", tags: { uploads: "1" } }]);
  });
});

describe("what a turn hears about a reaction", () => {
  it("is what was put on the turn before it, and only that one", async () => {
    const conversationId = await aConversation();
    await openConversationTurn(database, {
      turnKey: "first",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    await recordTurnProgress(database, "first", {
      tags: { reaction_in: "love" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    await openConversationTurn(database, {
      turnKey: "second",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    expect(
      (
        await conversationBacklog(database, {
          conversationId,
          turnKey: "second",
        })
      ).lastReaction
    ).toBe("love");
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    await openConversationTurn(database, {
      turnKey: "third",
      conversationId,
      market: "dev",
      stages: {},
      tags: {},
    });
    expect(
      (
        await conversationBacklog(database, {
          conversationId,
          turnKey: "third",
        })
      ).lastReaction
    ).toBeUndefined();
  });
});

describe("what is held for a provider's wait", () => {
  async function aHeldMessage(
    conversationId: string,
    key: string,
    retryInMs: number
  ) {
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: key,
      body: "held",
    });
    await deferOutboundMessage(database, id ?? 0n, {
      retryAt: new Date(Date.now() + retryInMs).toISOString(),
      firstDeferredAt: new Date().toISOString(),
      bubbles: ["held"],
      landedIds: [],
    });
    return id ?? 0n;
  }

  it("lists what is due, however many long waits are ahead of it", async () => {
    const conversationId = await aConversation();
    /* oxlint-disable eslint/no-await-in-loop -- In the order they were held. */
    for (let index = 0; index < 5; index += 1) {
      await aHeldMessage(conversationId, `long-${String(index)}`, 3_600_000);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const due = await aHeldMessage(conversationId, "due", -1000);
    const listed = await listDueDeferred(database, {
      now: Date.now(),
      limit: 2,
    });
    expect(listed.held.map((row) => row.id)).toEqual([due]);
    expect(listed.lost).toEqual([]);
  });

  it("claims once, and the claim is a lease that runs from then", async () => {
    const conversationId = await aConversation();
    const id = await aHeldMessage(conversationId, "claim", -1000);
    await database
      .update(conversationMessages)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(conversationMessages.id, id));
    expect(await claimDeferredOutbound(database, id)).toBe(true);
    expect(await claimDeferredOutbound(database, id)).toBe(false);
    const claimedBefore = new Date(Date.now() - 60_000);
    expect(
      await listExpiredDeferredClaims(database, { claimedBefore, limit: 5 })
    ).toEqual({ held: [], lost: [] });
    expect(
      (
        await listExpiredDeferredClaims(database, {
          claimedBefore: new Date(Date.now() + 60_000),
          limit: 5,
        })
      ).held
    ).toMatchObject([{ id }]);
  });

  it("gives an expired claim to one caller, either way it ends", async () => {
    const conversationId = await aConversation();
    const failing = await aHeldMessage(conversationId, "fails", -1000);
    const again = await aHeldMessage(conversationId, "again", -1000);
    await claimDeferredOutbound(database, failing);
    await claimDeferredOutbound(database, again);
    const claimedBefore = new Date(Date.now() + 60_000);
    expect(
      await settleExpiredDeferredClaim(database, {
        id: failing,
        claimedBefore,
        again: false,
      })
    ).toBe(true);
    expect(
      await settleExpiredDeferredClaim(database, {
        id: failing,
        claimedBefore,
        again: false,
      })
    ).toBe(false);
    expect(
      await settleExpiredDeferredClaim(database, {
        id: again,
        claimedBefore,
        again: true,
      })
    ).toBe(true);
    const rows = await database.select().from(conversationMessages);
    expect(rows.find((row) => row.id === failing)).toMatchObject({
      status: "failed",
      deferred: null,
    });
    const kept = rows.find((row) => row.id === again);
    expect(kept?.status).toBe("deferred");
    expect(kept?.deferred).not.toBeNull();
  });

  it("leaves a claim that is still live", async () => {
    const conversationId = await aConversation();
    const id = await aHeldMessage(conversationId, "live", -1000);
    await claimDeferredOutbound(database, id);
    expect(
      await settleExpiredDeferredClaim(database, {
        id,
        claimedBefore: new Date(Date.now() - 60_000),
        again: false,
      })
    ).toBe(false);
  });

  it("ignores something in sending with no wait behind it", async () => {
    const conversationId = await aConversation();
    await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "never-held",
      body: "plain",
    });
    expect(
      await listExpiredDeferredClaims(database, {
        claimedBefore: new Date(Date.now() + 60_000),
        limit: 5,
      })
    ).toEqual({ held: [], lost: [] });
  });
});

describe("a turn's reply a process died sending (DL-1)", () => {
  async function aRow(
    conversationId: string,
    input: {
      readonly key: string;
      readonly turnKey?: string | undefined;
      readonly status?: "sending" | "sent" | "failed" | "suppressed";
      readonly agoMs: number;
      readonly attempt?: boolean;
    }
  ) {
    const id =
      (await reserveOutboundMessage(database, {
        conversationId,
        channel: "simulator",
        idempotencyKey: input.key,
        turnKey: input.turnKey,
        body: "words",
        attempt: input.attempt ? { tries: 1 } : undefined,
      })) ?? 0n;
    await database
      .update(conversationMessages)
      .set({
        status: input.status ?? "sending",
        createdAt: new Date(Date.now() - input.agoMs),
      })
      .where(eq(conversationMessages.id, id));
    return id;
  }

  it("a reply row left sending past the lease is listed; one inside the lease, a deferred one, a sent one, a job's result and a status line are not", async () => {
    const conversationId = await aConversation();
    const stuck = await aRow(conversationId, {
      key: "turn-a:reply:run_4.0",
      turnKey: "turn-a",
      agoMs: 10 * 60_000,
    });
    await aRow(conversationId, {
      key: "turn-b:reply:run_1.0",
      turnKey: "turn-b",
      agoMs: 1000,
    });
    // Sent before the stuck one, so it is no later reply (G7V2 reads "later" chat-wide).
    await aRow(conversationId, {
      key: "turn-c:reply:run_1.0",
      turnKey: "turn-c",
      agoMs: 11 * 60_000,
      status: "sent",
    });
    await aRow(conversationId, {
      key: "turn-d:status",
      turnKey: "turn-d",
      agoMs: 10 * 60_000,
    });
    await aRow(conversationId, {
      key: "turn-e:reply:task-1",
      turnKey: "turn-e",
      agoMs: 10 * 60_000,
      attempt: true,
    });
    const held = await aRow(conversationId, {
      key: "turn-f:reply:run_1.0",
      turnKey: "turn-f",
      agoMs: 10 * 60_000,
    });
    await database
      .update(conversationMessages)
      .set({
        deferred: {
          retryAt: new Date().toISOString(),
          firstDeferredAt: new Date().toISOString(),
          bubbles: ["held"],
          landedIds: [],
        },
      })
      .where(eq(conversationMessages.id, held));
    const listed = await listStuckReplies(database, {
      reservedBefore: new Date(Date.now() - 2 * 60_000),
      limit: 10,
    });
    expect(listed.map((row) => row.id)).toEqual([stuck]);
    expect(listed[0]?.laterReplySent).toBe(false);
  });

  it("says whether a later reply in the same chat was sent, on its turn or a later one, and only a later one (G7V2)", async () => {
    const first = await aConversation("dl1-first");
    await aRow(first, {
      key: "turn-g:reply:run_4.0-first",
      turnKey: "turn-g",
      agoMs: 11 * 60_000,
      status: "sent",
    });
    const halfway = await aRow(first, {
      key: "turn-g:reply:run_4.0",
      turnKey: "turn-g",
      agoMs: 10 * 60_000,
    });
    const second = await aConversation("dl1-second");
    const answered = await aRow(second, {
      key: "turn-h:reply:run_4.0",
      turnKey: "turn-h",
      agoMs: 10 * 60_000,
    });
    await aRow(second, {
      key: "turn-h:reply:run_5.0",
      turnKey: "turn-h",
      agoMs: 9 * 60_000,
      status: "sent",
    });
    const third = await aConversation("dl1-third");
    const movedOn = await aRow(third, {
      key: "turn-k:reply:run_4.0",
      turnKey: "turn-k",
      agoMs: 10 * 60_000,
    });
    await aRow(third, {
      key: "turn-l:reply:run_4.0",
      turnKey: "turn-l",
      agoMs: 5 * 60_000,
      status: "sent",
    });
    // Another chat's later reply is not theirs.
    const elsewhere = await aConversation("dl1-elsewhere");
    const alone = await aRow(elsewhere, {
      key: "turn-m:reply:run_4.0",
      turnKey: "turn-m",
      agoMs: 10 * 60_000,
    });
    const listed = await listStuckReplies(database, {
      reservedBefore: new Date(Date.now() - 2 * 60_000),
      limit: 10,
    });
    // Newest first, so a young row is never left behind a backlog.
    expect(listed.map((row) => [row.id, row.laterReplySent] as const)).toEqual([
      [alone, false],
      [movedOn, true],
      [answered, true],
      [halfway, false],
    ]);
  });

  it("settles one for one caller, failed, and leaves one inside the lease", async () => {
    const conversationId = await aConversation();
    const stuck = await aRow(conversationId, {
      key: "turn-i:reply:run_4.0",
      turnKey: "turn-i",
      agoMs: 10 * 60_000,
    });
    const live = await aRow(conversationId, {
      key: "turn-j:reply:run_4.0",
      turnKey: "turn-j",
      agoMs: 1000,
    });
    const reservedBefore = new Date(Date.now() - 2 * 60_000);
    const both = await Promise.all([
      settleStuckReply(database, { id: stuck, reservedBefore }),
      settleStuckReply(database, { id: stuck, reservedBefore }),
    ]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await settleStuckReply(database, { id: live, reservedBefore })).toBe(
      false
    );
    const rows = await database.select().from(conversationMessages);
    expect(rows.find((row) => row.id === stuck)?.status).toBe("failed");
    expect(rows.find((row) => row.id === live)?.status).toBe("sending");
  });
});
