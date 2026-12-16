/**
 * Check-ins on real SQL (decisions EQ7 and EQ80 to EQ89; the EQ round's plan, section 3.6): the
 * narrow stop takes only check-ins, a stop of everything takes them too so "resume reminders"
 * gives back the rest, "check in again" brings them back, a cold reply within a day stops them
 * once, a yes to speaking up is never a yes to them above `internal`, and the founders' request
 * is their yes at `internal`, recorded once. Made-up people; nothing is sent anywhere.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import type { InboundMessage } from "@core/ports/channel";
import { introCopySchema, readIntroAnswer } from "@core/turn/intro";
import { eqDayCounts } from "@db/schema/eq";
import { conversationMessages } from "@db/schema/messaging";
import { consentRecords } from "@db/schema/rights";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "../../helpers/living-world";

const out = vi.hoisted(() => ({
  sent: new Array<{ key: string; body: string }>(),
  metrics: new Array<{ name: string; labels: Record<string, string> }>(),
  founders: new Set<string>(),
}));

vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  const { in: india, au } = base.markets;
  const plane = {
    ...base,
    markets: {
      ...base.markets,
      in: india && { ...india, status: "internal" as const },
      au: au && { ...au, status: "beta" as const },
    },
  };
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      internalSubjects: () => ({
        hashes: out.founders,
        subjects: [],
        issues: [],
      }),
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly key: string; readonly body: string }) => {
    out.sent.push({ key: input.key, body: input.body });
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: (
    name: string,
    _value: number,
    labels: Record<string, string>
  ) => {
    out.metrics.push({ name, labels });
  },
}));

const client = new PGlite();
const database = drizzle(client);
const {
  checkinsFor,
  noteSpeakUpAnswer,
  objectionStop,
  passCheckinsWords,
  stopCheckinsWithAll,
} = await import("@agent/lib/proactive/checkins");

const hour = 60 * 60 * 1000;
const copy = introCopySchema.parse({});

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
  out.metrics.length = 0;
  out.founders.clear();
});

let count = 0;

async function aPerson(market = "in") {
  count += 1;
  const externalId = String(91_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `telegram-checkins-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market,
  });
  return {
    userId: identity.userId,
    conversationId,
    externalId,
    market,
    subject: subjectHash("telegram", externalId),
  };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

function said(person: Person, text: string): InboundMessage {
  count += 1;
  const conversation = {
    channel: "telegram",
    conversationId: person.externalId,
  } as const;
  return {
    type: "message.in",
    eventId: `event-${String(count)}`,
    conversation,
    message: { conversation, messageId: `message-${String(count)}` },
    senderId: person.externalId,
    transport: "telegram",
    text,
    attachments: [],
    occurredAt: new Date().toISOString(),
  };
}

/** A person's next word comes later than this one, never in the same millisecond. */
async function later() {
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
}

/** What they said, run as the door would: the work it gives back is the reply. */
async function say(person: Person, text: string) {
  const work = await passCheckinsWords({
    message: said(person, text),
    subject: person.subject,
    userId: person.userId,
    market: person.market,
    conversationId: person.conversationId,
  });
  await work?.();
  return work !== undefined;
}

async function recordsOf(person: Person) {
  return database
    .select({
      scope: consentRecords.scope,
      action: consentRecords.action,
      source: consentRecords.source,
      template: consentRecords.template,
    })
    .from(consentRecords)
    .where(eq(consentRecords.subjectHash, person.subject))
    .orderBy(consentRecords.at);
}

async function give(person: Person, scope: "checkins" | "proactive", at: Date) {
  await database.insert(consentRecords).values({
    subjectHash: person.subject,
    channel: "telegram",
    market: person.market,
    scope,
    action: "given",
    source: "natural_language",
    at,
  });
}

/** A follow-up after a moment, as builder C's sweep keys one (`proactive:help:moment:`). */
async function followUpAt(person: Person, at: number) {
  await database.insert(conversationMessages).values({
    conversationId: person.conversationId,
    channel: "telegram",
    direction: "out",
    body: "Hope the interview went well ❤️",
    status: "sent",
    idempotencyKey: `proactive:help:moment:${String(at)}`,
    createdAt: new Date(at),
  });
}

describe("the narrow stop (EQ7)", () => {
  it("takes check-ins back and nothing else, and says what still comes", async () => {
    const person = await aPerson();
    await give(person, "checkins", new Date(Date.now() - hour));
    expect(await say(person, "no check-ins")).toBe(true);
    const records = await recordsOf(person);
    expect(records.map(({ scope, action }) => [scope, action])).toEqual([
      ["checkins", "given"],
      ["checkins", "withdrawn"],
    ]);
    expect(records.at(-1)).toEqual({
      scope: "checkins",
      action: "withdrawn",
      source: "natural_language",
      template: null,
    });
    expect(out.sent.map(({ body }) => body)).toEqual([
      "Got it, no more check-ins. Reminders and anything you ask for still come.",
    ]);
    expect(out.sent[0]?.key).toMatch(/^checkins-word:/u);
    expect(out.metrics).toEqual([
      { name: "eq.checkins", labels: { market: "in", outcome: "stop" } },
    ]);
    expect(
      (await checkinsFor({ userId: person.userId, market: "in" })).allowed
    ).toBe(false);
  });

  it("hears the Hinglish phrases", async () => {
    const person = await aPerson();
    expect(await say(person, "check-in mat karo")).toBe(true);
    expect(await say(person, "check in band karo")).toBe(true);
    expect((await recordsOf(person)).map(({ action }) => action)).toEqual([
      "withdrawn",
      "withdrawn",
    ]);
  });

  it("leaves a stop of everything to the door's own stop, and anything else to a turn", async () => {
    const person = await aPerson();
    expect(await say(person, "stop check-ins")).toBe(false);
    expect(await say(person, "check in for my flight")).toBe(false);
    expect(await recordsOf(person)).toEqual([]);
  });
});

describe("check in again (EQ7)", () => {
  it("is a yes only from someone whose check-ins were stopped", async () => {
    const person = await aPerson();
    // An airline's check-in, from someone who never stopped ours, goes on to a turn.
    expect(await say(person, "check in again")).toBe(false);
    await say(person, "no check-ins");
    out.sent.length = 0;
    await later();
    expect(await say(person, "check in again")).toBe(true);
    expect((await recordsOf(person)).at(-1)).toEqual({
      scope: "checkins",
      action: "given",
      source: "natural_language",
      template: "checkins.own-words",
    });
    expect(out.sent.map(({ body }) => body)).toEqual([
      'Okay, check-ins are back on. "no check-ins" stops them again.',
    ]);
    expect(
      (await checkinsFor({ userId: person.userId, market: "in" })).allowed
    ).toBe(true);
  });

  it("brings them back after a stop of everything, and says the rest stays off", async () => {
    const person = await aPerson();
    await give(person, "checkins", new Date(Date.now() - 2 * hour));
    // "stop check-ins", as the door's stop records it: everything, and check-ins with it.
    await database.insert(consentRecords).values({
      subjectHash: person.subject,
      channel: "telegram",
      market: "in",
      scope: "proactive",
      action: "withdrawn",
      source: "natural_language",
      at: new Date(Date.now() - hour),
    });
    const line = await stopCheckinsWithAll({
      subject: person.subject,
      channel: "telegram",
      market: "in",
      source: "natural_language",
      text: "stop check-ins",
    });
    expect(line).toBe(
      'Done, I won\'t message you first. If you only meant the check-ins after events, say "resume reminders" to get the rest back.'
    );
    expect(
      (await checkinsFor({ userId: person.userId, market: "in" })).allowed
    ).toBe(false);
    await later();
    expect(await say(person, "check in again")).toBe(true);
    expect(out.sent.at(-1)?.body).toBe(
      'Okay, check-ins are back on. Everything else I\'d message you about first stays off until you say "resume reminders".'
    );
    // Their yes is newer than the stop, so it stands, and says since when.
    const now = await checkinsFor({ userId: person.userId, market: "in" });
    expect(now.allowed).toBe(true);
    expect(now.since).toBeGreaterThan(Date.now() - hour);
  });
});

describe("a stop of everything (EQ7)", () => {
  it("takes check-ins too, so resume reminders gives back everything but them", async () => {
    const person = await aPerson();
    await give(person, "checkins", new Date(Date.now() - 3 * hour));
    const line = await stopCheckinsWithAll({
      subject: person.subject,
      channel: "telegram",
      market: "in",
      source: "natural_language",
      text: "stop reminders",
    });
    // It did not name check-ins, so the usual stop line goes.
    expect(line).toBeUndefined();
    // "resume reminders": the door gives `proactive` back.
    await give(person, "proactive", new Date());
    expect(
      (await checkinsFor({ userId: person.userId, market: "in" })).allowed
    ).toBe(false);
  });
});

describe("the yes (EQ7)", () => {
  it("above internal, a yes to speaking up alone gives no follow-up", async () => {
    const person = await aPerson("au");
    await database.insert(consentRecords).values({
      subjectHash: person.subject,
      channel: "telegram",
      market: "au",
      scope: "proactive_help",
      action: "given",
      source: "onboarding_tap",
    });
    expect(await checkinsFor({ userId: person.userId, market: "au" })).toEqual({
      allowed: false,
    });
    await give(person, "checkins", new Date());
    expect(
      (await checkinsFor({ userId: person.userId, market: "au" })).allowed
    ).toBe(true);
  });

  it("records each founder's request at internal as their yes, once", async () => {
    const founder = await aPerson("in");
    out.founders.add(founder.subject);
    expect(
      (await checkinsFor({ userId: founder.userId, market: "in" })).allowed
    ).toBe(true);
    expect(
      (await checkinsFor({ userId: founder.userId, market: "in" })).allowed
    ).toBe(true);
    expect(await recordsOf(founder)).toEqual([
      {
        scope: "checkins",
        action: "given",
        source: "natural_language",
        template: "decision.EQ7",
      },
    ]);
  });

  it("never records it over their own word, for anyone else, or above internal", async () => {
    const stopped = await aPerson("in");
    out.founders.add(stopped.subject);
    await say(stopped, "no check-ins");
    expect(
      (await checkinsFor({ userId: stopped.userId, market: "in" })).allowed
    ).toBe(false);
    // A stop of everything from before this round, with no check-ins word beside it, still holds.
    const stoppedAll = await aPerson("in");
    out.founders.add(stoppedAll.subject);
    await database.insert(consentRecords).values({
      subjectHash: stoppedAll.subject,
      channel: "telegram",
      market: "in",
      scope: "proactive",
      action: "withdrawn",
      source: "natural_language",
      at: new Date(Date.now() - 24 * hour),
    });
    expect(
      (await checkinsFor({ userId: stoppedAll.userId, market: "in" })).allowed
    ).toBe(false);
    expect((await recordsOf(stoppedAll)).map(({ scope }) => scope)).toEqual([
      "proactive",
    ]);
    const someone = await aPerson("in");
    expect(
      (await checkinsFor({ userId: someone.userId, market: "in" })).allowed
    ).toBe(false);
    const atBeta = await aPerson("au");
    out.founders.add(atBeta.subject);
    expect(
      (await checkinsFor({ userId: atBeta.userId, market: "au" })).allowed
    ).toBe(false);
    expect(await recordsOf(someone)).toEqual([]);
    expect(await recordsOf(atBeta)).toEqual([]);
  });
});

describe("a cold reply is a stop (EQ7, review-safety S16)", () => {
  const objections = async (market: string) =>
    database
      .select({ count: eqDayCounts.count })
      .from(eqDayCounts)
      .where(
        and(
          eq(eqDayCounts.name, "eq.checkins"),
          eq(eqDayCounts.code, "objection"),
          eq(eqDayCounts.market, market)
        )
      );

  it("takes check-ins back on an objection within a day, with its fixed line, once", async () => {
    const person = await aPerson();
    const now = Date.now();
    await give(person, "checkins", new Date(now - 5 * hour));
    await followUpAt(person, now - 2 * hour);
    const before = (await objections("in"))[0]?.count ?? 0;
    expect(
      await objectionStop(database, {
        userId: person.userId,
        conversationId: person.conversationId,
        via: "reply",
        now,
      })
    ).toEqual({
      stopped: true,
      line: 'Got it, no more check-ins. Say "check in again" if you change your mind.',
    });
    // A reply's turn ends with the line, so nothing goes from here.
    expect(out.sent).toEqual([]);
    expect((await recordsOf(person)).at(-1)).toMatchObject({
      scope: "checkins",
      action: "withdrawn",
      source: "natural_language",
    });
    await vi.waitFor(async () => {
      expect((await objections("in"))[0]?.count).toBe(before + 1);
    });
    // A 👎 after it says nothing more.
    expect(
      await objectionStop(database, {
        userId: person.userId,
        conversationId: person.conversationId,
        via: "reaction",
        now: now + 1000,
      })
    ).toEqual({ stopped: false });
    expect(out.sent).toEqual([]);
  });

  it("sends the line itself for a 👎, which has no turn to end with it", async () => {
    const person = await aPerson();
    const now = Date.now();
    await give(person, "checkins", new Date(now - 5 * hour));
    await followUpAt(person, now - 23 * hour);
    const stopped = await objectionStop(database, {
      userId: person.userId,
      conversationId: person.conversationId,
      via: "reaction",
      now,
    });
    expect(stopped.stopped).toBe(true);
    expect((await recordsOf(person)).at(-1)).toMatchObject({
      scope: "checkins",
      action: "withdrawn",
      source: "reaction",
    });
    expect(out.sent).toEqual([
      {
        key: `checkins-objection:${String(now - 23 * hour)}`,
        body: 'Got it, no more check-ins. Say "check in again" if you change your mind.',
      },
    ]);
  });

  it("does nothing a day after the follow-up, or with none, or for someone else", async () => {
    const person = await aPerson();
    const now = Date.now();
    await give(person, "checkins", new Date(now - 30 * hour));
    expect(
      await objectionStop(database, {
        userId: person.userId,
        conversationId: person.conversationId,
        via: "reply",
        now,
      })
    ).toEqual({ stopped: false });
    await followUpAt(person, now - 25 * hour);
    expect(
      await objectionStop(database, {
        userId: person.userId,
        conversationId: person.conversationId,
        via: "reaction",
        now,
      })
    ).toEqual({ stopped: false });
    const other = await aPerson();
    await followUpAt(person, now - hour);
    expect(
      await objectionStop(database, {
        userId: other.userId,
        conversationId: person.conversationId,
        via: "reply",
        now,
      })
    ).toEqual({ stopped: false });
    expect((await recordsOf(person)).map(({ action }) => action)).toEqual([
      "given",
    ]);
    expect(out.sent).toEqual([]);
  });
});

function helpOf(reading: ReturnType<typeof readIntroAnswer>) {
  if (reading.kind !== "help") throw new Error(reading.kind);
  return reading;
}

describe("the speak-up question's answer (EQ7, gate 4)", () => {
  async function asked(person: Person, key: string, body: string) {
    await database.insert(conversationMessages).values({
      conversationId: person.conversationId,
      channel: "telegram",
      direction: "out",
      body,
      status: "sent",
      idempotencyKey: key,
    });
  }

  it("at internal, one yes to words that name follow-ups gives both, against those words", async () => {
    const person = await aPerson("in");
    await asked(person, "intro:help:after", copy.helpAfterTask);
    await noteSpeakUpAnswer({
      subject: person.subject,
      channel: "telegram",
      market: "in",
      conversationId: person.conversationId,
      askedKey: "intro:help:after",
      reading: helpOf(readIntroAnswer("intro:help:after", "yes", copy)),
      copy,
      source: "onboarding_tap",
    });
    const records = await recordsOf(person);
    expect(records.map(({ scope, action }) => [scope, action])).toEqual([
      ["proactive_help", "given"],
      ["checkins", "given"],
    ]);
    expect(records[0]?.template).toMatch(/^intro\.help:[0-9a-f]{16}$/u);
    expect(records[1]?.template).toBe(records[0]?.template);
  });

  it("never takes a yes to the question from before this round as a yes to check-ins", async () => {
    const person = await aPerson("in");
    await asked(
      person,
      "intro:help:after",
      "Want me to speak up when I notice something like that, a clash or a bill? Only when it's worth it, twice a day at most and never at night. No is fine."
    );
    await noteSpeakUpAnswer({
      subject: person.subject,
      channel: "telegram",
      market: "in",
      conversationId: person.conversationId,
      askedKey: "intro:help:after",
      reading: helpOf(readIntroAnswer("intro:help:after", "yes", copy)),
      copy,
      source: "natural_language",
    });
    expect((await recordsOf(person)).map(({ scope }) => scope)).toEqual([
      "proactive_help",
    ]);
    expect(
      (await checkinsFor({ userId: person.userId, market: "in" })).allowed
    ).toBe(false);
  });

  it("above internal, just clashes and bills is a yes to speaking up and a no to check-ins", async () => {
    const person = await aPerson("au");
    await asked(person, "intro:help:split", copy.helpAfterTask);
    await noteSpeakUpAnswer({
      subject: person.subject,
      channel: "telegram",
      market: "au",
      conversationId: person.conversationId,
      askedKey: "intro:help:split",
      reading: helpOf(
        readIntroAnswer("intro:help:split", "Just clashes and bills", copy)
      ),
      copy,
      source: "onboarding_tap",
    });
    expect(
      (await recordsOf(person)).map(({ scope, action }) => [scope, action])
    ).toEqual([
      ["proactive_help", "given"],
      ["checkins", "withdrawn"],
    ]);
    expect(
      (await checkinsFor({ userId: person.userId, market: "au" })).allowed
    ).toBe(false);
  });
});
