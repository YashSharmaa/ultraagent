/**
 * A plan put to them (decisions SXSY2-10 and SXSY2-15), on real SQL with the real migrations: one
 * `start_task` offer of ours marked as a plan, in this conversation. It keeps a second plan away
 * when it went or was answered inside the window, and for as long as it stands unanswered, which
 * the 30-minute window alone did not (a Start an hour on met the same plan and question again);
 * never a model's own offer of the same tool, nor another chat's plan. And the plan this turn
 * answers: the one on the last thing we said before it, open or taken by a yes of this turn, or one
 * it tapped; never after anything else we said. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OfferDraft } from "@core/errands/model";
import { user } from "@db/schema/auth";
import { linkMessage } from "@db/services/errands";
import {
  claimBurst,
  ensureConversation,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import {
  closeOffer,
  keepOffer,
  planOfferAnswered,
  planPutLately,
  takeOffer,
} from "@db/services/offers";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-26T09:00:00Z");
let here = "";
let there = "";

const plan: OfferDraft = {
  source: "help",
  action: "tool",
  tool: "start_task",
  label: "Notetaker comparison",
  line: "Here's my plan: three tools, each checked for three things.",
  slots: { scope: "plan", kind: "research", label: "Notetaker comparison" },
};

/** Their chat, by its id there. */
const owner = (chat: string) => ({
  userId: "someone",
  market: "in",
  channel: "telegram",
  providerConversationId: chat,
});

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await database
    .insert(user)
    .values({ id: "someone", name: "n", email: "someone@channel.invalid" });
  here = await ensureConversation(database, owner("chat-1"));
  there = await ensureConversation(database, owner("chat-2"));
});

afterAll(async () => {
  await client.close();
});

let keys = 0;
const kept = (conversationId: string, at: number, draft = plan) => {
  keys += 1;
  return keepOffer(database, {
    ...draft,
    conversationId,
    userId: "someone",
    market: "in",
    channel: "telegram",
    messageKey: `turn-${String(keys)}:reply:scope`,
    now: at,
  });
};

const lately = (conversationId: string, at = now) =>
  planPutLately(database, {
    conversationId,
    now: at,
    withinMs: 30 * 60_000,
  });

describe("a plan put to them lately (SXSY2-10, SXSY2-15)", () => {
  it("finds none in a chat no plan went to, nor a model's own offer to start a job", async () => {
    const chat = await ensureConversation(database, owner("chat-none"));
    await kept(chat, now - 60_000, {
      ...plan,
      slots: { label: "Notetaker comparison" },
    });
    expect(await lately(chat)).toBe(false);
  });

  it("finds one put inside the window whatever came of it, and only in its own chat", async () => {
    const offer = await kept(here, now - 120_000);
    await closeOffer(database, {
      offerId: offer.id,
      state: "declined",
      now: now - 110_000,
    });
    expect(await lately(here)).toBe(true);
    expect(await lately(there)).toBe(false);
    // Past the window, put and answered, it is no plan of now.
    expect(await lately(here, now + 40 * 60_000)).toBe(false);
  });

  it("keeps a plan still standing unanswered from a second one, however long ago it went", async () => {
    const chat = await ensureConversation(database, owner("chat-standing"));
    await kept(chat, now - 2 * 60 * 60_000);
    // Two hours on it still stands: before, the 30-minute window let the same plan go again.
    expect(await lately(chat)).toBe(true);
    // Past its own time it stands no more.
    expect(await lately(chat, now + 11 * 60 * 60_000)).toBe(false);
  });

  it("counts one a Start took just now, where it went long before", async () => {
    const chat = await ensureConversation(database, owner("chat-taken"));
    const offer = await kept(chat, now - 3 * 60 * 60_000);
    await takeOffer(database, { offerId: offer.id, now: now - 1000 });
    expect(await lately(chat)).toBe(true);
  });
});

let events = 0;
/** What we said with the offer on it, then their next message as a turn of its own. */
async function offerThenTurn(chat: string, draft: OfferDraft, words: string) {
  keys += 1;
  const key = `turn-${String(keys)}:reply:scope`;
  await reserveOutboundMessage(database, {
    conversationId: chat,
    channel: "telegram",
    idempotencyKey: key,
    body: draft.line,
  });
  const offer = await keepOffer(database, {
    ...draft,
    conversationId: chat,
    userId: "someone",
    market: "in",
    channel: "telegram",
    messageKey: key,
    now: Date.now(),
  });
  const turnKey = await nextTurn(chat, words);
  return { offer, turnKey };
}

async function nextTurn(chat: string, words: string) {
  events += 1;
  const stored = await storeInboundMessage(database, {
    conversationId: chat,
    channel: "telegram",
    providerEventId: `event-${String(events)}`,
    providerMessageId: `message-${String(events)}`,
    body: words,
  });
  const turnKey = `answer-${String(events)}`;
  await claimBurst(database, {
    conversationId: chat,
    throughId: stored.id,
    claimKey: turnKey,
  });
  return turnKey;
}

const answered = (chat: string, turnKey: string) =>
  planOfferAnswered(database, {
    conversationId: chat,
    turnKey,
    now: Date.now(),
  });

describe("the plan this turn answers (SXSY2-15)", () => {
  it("is the plan on the last thing we said, open or taken by their yes", async () => {
    const chat = await ensureConversation(database, owner("chat-answer"));
    const { offer, turnKey } = await offerThenTurn(chat, plan, "Start");
    expect((await answered(chat, turnKey))?.id).toBe(offer.id);
    await takeOffer(database, { offerId: offer.id, now: Date.now() });
    expect((await answered(chat, turnKey))?.id).toBe(offer.id);
  });

  it("is the plan they tapped, even after something else we said", async () => {
    const chat = await ensureConversation(database, owner("chat-tap"));
    const { offer } = await offerThenTurn(chat, plan, "thanks");
    await reserveOutboundMessage(database, {
      conversationId: chat,
      channel: "telegram",
      idempotencyKey: "later:reply",
      body: "Anything else?",
    });
    const turnKey = await nextTurn(chat, "Start");
    expect(await answered(chat, turnKey)).toBe(undefined);
    await linkMessage(database, {
      conversationId: chat,
      ref: `in:event-${String(events)}`,
      offerId: offer.id,
      role: "tap",
      now: Date.now(),
    });
    expect((await answered(chat, turnKey))?.id).toBe(offer.id);
  });

  it("is none for a declined plan, a model's own start offer, or a turn after anything else we said", async () => {
    const chat = await ensureConversation(database, owner("chat-not"));
    const declined = await offerThenTurn(chat, plan, "Something else");
    await closeOffer(database, {
      offerId: declined.offer.id,
      state: "declined",
      now: Date.now(),
    });
    expect(await answered(chat, declined.turnKey)).toBe(undefined);
    const own = await offerThenTurn(
      chat,
      { ...plan, slots: { label: "Notetaker comparison" } },
      "yes"
    );
    expect(await answered(chat, own.turnKey)).toBe(undefined);
  });
});
