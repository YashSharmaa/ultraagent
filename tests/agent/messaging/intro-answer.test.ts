/**
 * A typed answer to the speak-up question is thanked, on real SQL (EQ75). The intro's start line
 * goes under "intro:done", and a line is sent once per conversation and key, as `sendOwed`
 * reserves it. The thanks for a typed yes or no went under that same key, so it was taken as sent
 * and the person heard nothing back, while their answer was recorded. Made-up people.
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
import controlPlane from "@config/control-plane";
import type { InboundMessage } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { introCopySchema } from "@core/turn/intro";
import { conversationMessages } from "@db/schema/messaging";
import { consentRecords } from "@db/schema/rights";
import {
  ensureConversation,
  provisionChannelIdentity,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "../../helpers/living-world";

/** What reached the person, by key and words, and the database the fake send reserves on. */
interface Heard {
  heard: { key: string; body: string }[];
  database: unknown;
}

const out = vi.hoisted((): Heard => ({
  heard: [],
  database: undefined,
}));

vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  const india = base.markets.in;
  const plane = {
    ...base,
    markets: {
      ...base.markets,
      in: india && {
        ...india,
        status: "internal" as const,
        features: {
          ...india.features,
          introExchange: true,
          proactiveHelp: true,
        },
      },
    },
  };
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      internalSubjects: () => ({ hashes: new Set(), subjects: [], issues: [] }),
      stackFor: () => ({
        channel: { acknowledge: async () => undefined },
        connectable: async () => false,
      }),
    },
  };
});
// The first thing `sendOwed` does: reserve the line under its key, once per conversation, and
// count a line already reserved as landed. Only a line it reserved reaches the person here.
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: {
    readonly conversationId: string;
    readonly conversation: { readonly channel: string };
    readonly key: string;
    readonly body: string;
  }) => {
    const reserved = await reserveOutboundMessage(
      // SAFETY: the PGlite database this file set up, the same query-builder contract.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Set in beforeAll.
      out.database as never,
      {
        conversationId: input.conversationId,
        channel: input.conversation.channel,
        idempotencyKey: input.key,
        body: input.body,
      }
    );
    if (reserved !== undefined) {
      out.heard.push({ key: input.key, body: input.body });
    }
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
const { passIntroStep, introQuestionOpen } =
  await import("@agent/lib/messaging/intro");
// The intro's words as a turn reads them from the file.
const copy = introCopySchema.parse(
  Object.fromEntries(
    Object.entries(controlPlane.copy.intro).map(([key, text]) => [
      key,
      fillName(controlPlane, text),
    ])
  )
);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  out.database = database;
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.heard.length = 0;
});

let count = 0;

/** Someone through the intro's start line, and then asked the speak-up question after a task. */
async function askedToSpeakUp() {
  count += 1;
  const externalId = String(97_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `telegram-intro-answer-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  for (const [key, body] of [
    [
      "intro:done",
      "Thanks, that's all I need. What can I take off your plate?",
    ],
    ["intro:help:after", copy.helpAfterTask],
  ] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One line after the other, in order.
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "out",
      body,
      status: "sent",
      idempotencyKey: key,
    });
  }
  return {
    userId: identity.userId,
    conversationId,
    externalId,
    subject: subjectHash("telegram", externalId),
  };
}

type Person = Awaited<ReturnType<typeof askedToSpeakUp>>;

function typed(person: Person, text: string): InboundMessage {
  count += 1;
  const conversation = {
    channel: "telegram",
    conversationId: person.externalId,
  } as const;
  return {
    type: "message.in",
    eventId: `event-intro-answer-${String(count)}`,
    conversation,
    message: { conversation, messageId: `message-${String(count)}` },
    senderId: person.externalId,
    transport: "telegram",
    text,
    attachments: [],
    occurredAt: new Date().toISOString(),
  };
}

async function answer(person: Person, text: string) {
  const work = await passIntroStep({
    message: typed(person, text),
    userId: person.userId,
    tapped: false,
    market: "in",
    subject: person.subject,
    conversationId: person.conversationId,
  });
  expect(work).toBeInstanceOf(Function);
  await work?.();
}

async function scopesOf(person: Person) {
  const rows = await database
    .select({ scope: consentRecords.scope, action: consentRecords.action })
    .from(consentRecords)
    .where(eq(consentRecords.subjectHash, person.subject))
    .orderBy(consentRecords.at);
  return rows.map(({ scope, action }) => `${scope}:${action}`);
}

describe("a typed answer to the speak-up question (EQ75, FI7)", () => {
  it("a yes after the intro's start line is thanked, and recorded", async () => {
    const person = await askedToSpeakUp();
    await answer(person, "yes");
    expect(out.heard.map(({ body }) => body)).toEqual([copy.helpYes]);
    expect(out.heard[0]?.key).not.toBe("intro:done");
    expect(await scopesOf(person)).toContain("proactive_help:given");
    // The thanks asks nothing, so what they say next goes on to a turn of its own.
    await expect(
      introQuestionOpen(person.conversationId, "in")
    ).resolves.toBeUndefined();
  });

  it("a no is thanked too, and takes speaking up back", async () => {
    const person = await askedToSpeakUp();
    await answer(person, "no");
    expect(out.heard.map(({ body }) => body)).toEqual([copy.helpNo]);
    expect(await scopesOf(person)).toContain("proactive_help:withdrawn");
  });
});
