/**
 * A full answer is delivered as `fullAnswer` sized it (decisions OWN5, QCN23, QCN25): whole, in the
 * one message it was held to, with no second cut by the depth page and no "Want the rest?" added
 * at delivery; past a channel's own hard limit it goes on at a paragraph and loses nothing. A depth
 * answer that is not a full one is cut as before. On real SQL (PGlite with the tree's schema), the
 * real delivery path and Telegram adapter, and a fake Bot API over real sockets. Made-up people and
 * words only; no model wrote any of it.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import { oneReply } from "@config/settings";
import type { ChannelPort } from "@core/ports/channel";
import { createTelegramPort } from "@adapters/channel/telegram/port";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  telegram?: ChannelPort;
}

const state = vi.hoisted((): State => ({}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { deliverWorkResult } = await import("@agent/lib/messaging/proactive");

// Real SQL and real sockets: room for a loaded machine.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const token = "777006:full-answer-token-never-to-appear";
const plane = controlPlane;
const hint = plane.copy.overflowHint;
let fake: FakeTelegram;

/** Noon in Los Angeles, so no daily line comes due by the wall clock (as result-resend's). */
const noonInLosAngeles = Date.parse("2026-11-30T20:00:00Z");

beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ["Date"],
    shouldAdvanceTime: true,
    now: noonInLosAngeles,
  });
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  state.telegram = createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: fake.fetch,
    now: () => Date.now(),
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
  state.composition = {
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({ channel: state.telegram }),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await fake.close();
  await client.close();
  vi.useRealTimers();
});

let nextChat = 8300;

/** Someone on Telegram who is let in, an adult, and told what this is. */
async function person() {
  nextChat += 1;
  const externalId = String(nextChat);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `person-${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  return { conversationId, chat: externalId };
}

type Person = Awaited<ReturnType<typeof person>>;

/** Every text Telegram took for this chat, in order. */
function textsTo(who: Person) {
  return fake
    .callsTo("sendMessage")
    .filter(
      (call) =>
        call.refused !== true &&
        z.string().catch("").parse(call.params.chat_id) === who.chat
    )
    .map((call) => z.string().catch("").parse(call.params.text));
}

const wordsIn = (text: string) => text.split(/\s+/u).filter(Boolean).length;

/** The count's own line and the next step, as a records count ends (QCN, OWN5). */
const readLine =
  "Gone quiet for 7 days or more: 3 wrote to you and have no answer from you, and 4 have no answer to yours.";
const nextStep = "Want me to draft a short note to the first three?";

/**
 * A full answer as `fullAnswer` renders one: an opener, ranked items, the read's line and the next
 * step, one per line, each item about 45 words. `items` sets its length.
 */
function fullText(tag: string, items: number) {
  const item = (n: number) =>
    `${String(n)}. Person ${String(n)} of ${tag} (mail${String(n)}.example): one email thread; your mail of October ${String(n)}, 2026 has had no answer from them; their last mail to you is dated October ${String(n)}, 2026; about the shipment plan for shelf ${String(n)}. A steady thread that stopped after your reply, worth picking up again.`;
  return [
    `Here's who you've gone quiet with in the last three months, for ${tag}.`,
    "Where I'd start, best first:",
    ...Array.from({ length: items }, (_, at) => item(at + 1)),
    readLine,
    nextStep,
  ].join("\n");
}

async function deliver(
  who: Person,
  key: string,
  more: Partial<Parameters<typeof deliverWorkResult>[0]> & {
    readonly text: string;
  }
) {
  return deliverWorkResult({
    conversationId: who.conversationId,
    key,
    requestedAt: Date.now(),
    retakes: true,
    ...more,
  });
}

describe("a full answer is delivered as fullAnswer sized it (OWN5, QCN25)", () => {
  it("arrives whole, in one message, with the read's line and the next step, and never 'Want the rest?'", async () => {
    const who = await person();
    const text = fullText("whole", 12);
    expect(wordsIn(text)).toBeGreaterThan(600);
    expect(text.length).toBeLessThanOrEqual(oneReply.messageChars);
    // As fan-in asks for a full answer: held to one message, not the bubbles' cap.
    const outcome = await deliver(who, "result:full-whole", {
      text,
      full: true,
      depth: true,
    });
    expect(outcome).toEqual({ outcome: "sent" });
    const said = textsTo(who);
    expect(said).toHaveLength(1);
    const [message = ""] = said;
    expect(message).toContain(readLine);
    expect(message.trimEnd().endsWith(nextStep)).toBe(true);
    expect(message).not.toContain(hint);
    for (const line of text.split("\n")) expect(message).toContain(line);
  });

  it("goes on at a paragraph past a channel's hard limit, and loses nothing", async () => {
    const who = await person();
    // Past Telegram's 4,096 characters once said, as a link line or a question added at delivery
    // could take it: the split falls between lines, never inside one.
    const text = fullText("long", 17);
    expect(text.length).toBeGreaterThan(oneReply.channelChars);
    await deliver(who, "result:full-long", { text, full: true, depth: true });
    const said = textsTo(who);
    expect(said.length).toBeGreaterThan(1);
    for (const message of said) {
      expect(message.length).toBeLessThanOrEqual(oneReply.channelChars);
      expect(message).not.toContain(hint);
    }
    const lines = said.flatMap((message) =>
      message.split("\n").filter((line) => line !== "")
    );
    expect(lines).toEqual(text.split("\n"));
  });

  it("keeps on its row that it was a full answer, so every later try says it whole (OWN39)", async () => {
    const who = await person();
    const key = "result:full-retake";
    const text = fullText("retake", 12);
    await deliver(who, key, { text, full: true, depth: true });
    const [row] = await database
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.idempotencyKey, `proactive:${key}`));
    expect(row?.attempt?.cut).toMatchObject({ full: true });
  });
});

describe("an answer that is not a full one is delivered as before", () => {
  it("cuts a depth answer of 600 words by the depth page, ending 'Want the rest?'", async () => {
    const who = await person();
    const text = fullText("depth", 12);
    expect(wordsIn(text)).toBeGreaterThan(600);
    await deliver(who, "result:depth", { text, depth: true });
    const said = textsTo(who);
    expect(said).toHaveLength(1);
    const [message = ""] = said;
    expect(message.trimEnd().endsWith(hint)).toBe(true);
    expect(message).not.toContain(nextStep);
    expect(wordsIn(message)).toBeLessThan(wordsIn(text));
  });
});
