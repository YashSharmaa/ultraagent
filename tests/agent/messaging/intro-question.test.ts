/**
 * The speak-up question goes only when nothing else of ours is asked (XB4, XD8), on real SQL: a
 * chain's plan asks with nothing but its [Start], so it reads as asking nothing in words, and the
 * question went a moment after it. Their typed yes, meant to start the plan, would then have been
 * read as the answer to the question. While an offer of ours stands it waits. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { offers } from "@db/schema/errands";
import { conversationMessages } from "@db/schema/messaging";
import { keepOffer } from "@db/services/offers";
import { holdWarmth } from "@db/services/warmth-hold";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../../helpers/living-world";

const out = vi.hoisted(() => ({ sent: new Array<string>() }));

vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  const us = base.markets.us;
  const plane = {
    ...base,
    markets: {
      ...base.markets,
      us: us && {
        ...us,
        features: { ...us.features, introExchange: true, proactiveHelp: true },
      },
    },
  };
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly key: string }) => {
    out.sent.push(input.key);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { askSpeakUpAfterTask, offersWait } =
  await import("@agent/lib/messaging/intro");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.sent.length = 0;
});

let count = 0;

async function chatWithAPlan() {
  count += 1;
  const externalId = String(81_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `telegram-intro-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  // The plan, said back: it asks with its [Start] alone, never in words.
  await database.insert(conversationMessages).values({
    conversationId,
    channel: "telegram",
    direction: "out",
    body: "#1, here's the plan:\n1. Watch the Delhi to Sydney fare, hourly.",
    status: "sent",
    idempotencyKey: `turn-${String(count)}:reply:chain-1`,
  });
  const offer = await keepOffer(database, {
    conversationId,
    userId: identity.userId,
    market: "us",
    channel: "telegram",
    errandId: undefined,
    source: "turn",
    action: "chain",
    label: "Delhi to Sydney",
    line: "plan",
    slots: { chain: "c", place: 0 },
    standsMs: 12 * 60 * 60_000,
    now: Date.now(),
  });
  const asking = {
    conversationId,
    conversation: { channel: "telegram" as const, conversationId: externalId },
    market: "us",
    subject: `subject-intro-${String(count)}`,
  };
  return { asking, offerId: offer.id };
}

describe("no unasked offer after a serious moment (PSV7)", () => {
  it("waits on a crisis pause, a warmth hold, a health yes and a hard read", async () => {
    const waits = await Promise.all(
      (
        [
          { crisis: true },
          { warmthHeld: true },
          { health: "yes" },
          { eqMode: "care" },
          { eqMode: "heard" },
          { eqMode: "steady" },
          { eqMode: "held" },
        ] as const
      ).map((turn) => offersWait(turn, "nobody"))
    );
    expect(waits).toEqual(waits.map(() => true));
  });

  it("goes on a light or plain turn, and waits once a late read has started the hold", async () => {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "telegram",
      externalId: "81999",
      market: "us",
      method: "channel_sender",
      syntheticEmail: "telegram-intro-hold@channel.invalid",
    });
    const light = await Promise.all(
      (["plain", "play", "celebrate", "repair", undefined] as const).map(
        (eqMode) => offersWait({ eqMode }, identity.userId)
      )
    );
    expect(light).toEqual(light.map(() => false));
    // The NICU turn's read was late for its note: plain on the turn, and the hold landed after.
    const conversationId = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: "thread-intro-hold",
      userId: identity.userId,
      market: "us",
    });
    await holdWarmth(database, {
      userId: identity.userId,
      now: Date.now(),
      conversationId,
    });
    expect(await offersWait({ eqMode: "plain" }, identity.userId)).toBe(true);
  });
});

describe("the speak-up question after a finished task (FI7, XB4, XD8)", () => {
  it("waits while a plan's [Start] still stands, and goes once nothing of ours is asked", async () => {
    const { asking, offerId } = await chatWithAPlan();
    await expect(askSpeakUpAfterTask(asking)).resolves.toBe(false);
    expect(out.sent).toEqual([]);
    // Their tap, or the plan running out: nothing of ours stands now.
    await database
      .update(offers)
      .set({ state: "taken", answeredAt: new Date() })
      .where(eq(offers.id, offerId));
    await expect(askSpeakUpAfterTask(asking)).resolves.toBe(true);
    expect(out.sent).toHaveLength(1);
  });
});

describe("the speak-up question waits while they write in another language (OH4)", () => {
  /** A chat whose newest message of theirs is these words, after our answer to an earlier one. */
  async function aChatEndingWith(words: string) {
    const { asking, offerId } = await chatWithAPlan();
    await database
      .update(offers)
      .set({ state: "taken", answeredAt: new Date() })
      .where(eq(offers.id, offerId));
    await database.insert(conversationMessages).values({
      conversationId: asking.conversationId,
      channel: "telegram",
      direction: "in",
      body: words,
      status: "received",
      providerEventId: `event-language-${String(count)}`,
      providerMessageId: `message-language-${String(count)}`,
      dispatchedAt: new Date(),
    });
    // Our answer to it, so the question may go as the last thing on their screen.
    await database.insert(conversationMessages).values({
      conversationId: asking.conversationId,
      channel: "telegram",
      direction: "out",
      body: "⏰ Done.",
      status: "sent",
      idempotencyKey: `turn-language-${String(count)}:reply:0`,
    });
    return asking;
  }

  it("waits after Hindi, Hindi in Latin letters and Tamil, and goes after English", async () => {
    for (const words of [
      "मुझे कल सुबह याद दिलाना कि दूध लाना है",
      "kal 3 baje dentist ka reminder laga do",
      "நாளை காலை பால் வாங்க நினைவூட்டு",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chat at a time.
      const asking = await aChatEndingWith(words);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chat at a time.
      await expect(askSpeakUpAfterTask(asking)).resolves.toBe(false);
    }
    expect(out.sent).toEqual([]);
    const english = await aChatEndingWith(
      "remind me tomorrow morning to buy milk"
    );
    await expect(askSpeakUpAfterTask(english)).resolves.toBe(true);
    expect(out.sent).toHaveLength(1);
  });
});
