/**
 * One person has one age (finding 2, decision A2B1). An age stop read on one chat holds on every
 * chat that is the same person: the same account across a link, and another account on the same
 * number. Linking an adult chat to a stopped one stays stopped, a sign-up tick cannot make
 * someone adult who is stopped elsewhere, and the door and the proactive path treat every one of
 * their chats as under age. Two linked adults who are nobody's minor keep their adult status.
 * Real SQL on PGlite; made-up people and numbers.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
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
import { channelIdentities } from "@db/schema/messaging";
import { channelProfiles } from "@db/schema/portal";
import { scheduledAgentJobs } from "@db/schema/schedules";
import {
  correctMinorStatus,
  reverseMinorStatus,
  setAgeStatus,
} from "@db/services/age";
import {
  ensureConversation,
  findChannelIdentity,
  provisionChannelIdentity,
  reserveOutboundMessage,
} from "@db/services/messaging";
import type { InboundMessage } from "@core/ports/channel";
import type * as Delivery from "@agent/lib/messaging/delivery";
import type * as Reacting from "@agent/lib/messaging/reacting";
import type * as Proactive from "@db/services/proactive";
import { openAppSession } from "@db/services/app";
import { moveOnboarding } from "@db/services/onboarding";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly ended: (readonly string[])[];
  readonly said: string[];
  /** Pausing their schedules fails, as a database blip would. */
  schedulesFail: boolean;
}
const seen = vi.hoisted((): Seen => ({
  ended: [],
  said: [],
  schedulesFail: false,
}));

vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  // The founders' overlay (FD1) has the Mini App on; the file alone has it off.
  const plane = {
    ...file,
    markets: {
      ...file.markets,
      us: {
        ...file.markets.us,
        features: { ...file.markets.us?.features, miniApp: true },
      },
    },
  };
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      recordPreMarketDecline: () => undefined,
      stackFor: () => ({
        authorize: async () => ({ outcome: "allow", reasons: [] }),
        // A year that reads as 14.
        age: {
          read: async () => ({
            status: "minor",
            method: "self_declare",
            ageAtMost: 14,
          }),
        },
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof Delivery>()),
  sendOwed: async (input: { readonly key: string }) => {
    seen.said.push(input.key);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));
vi.mock("@agent/lib/messaging/reacting", async (importOriginal) => ({
  ...(await importOriginal<typeof Reacting>()),
  // The second reading agrees, so a plain statement stops them.
  secondReadingOfAge: async () => true,
}));
vi.mock("@db/services/proactive", async (importOriginal) => {
  const real = await importOriginal<typeof Proactive>();
  return {
    ...real,
    pauseSchedulesOf: (...args: Parameters<typeof real.pauseSchedulesOf>) =>
      seen.schedulesFail
        ? Promise.reject(new Error("the database blinked"))
        : real.pauseSchedulesOf(...args),
  };
});
vi.mock("@agent/lib/orchestration/ending", () => ({
  endWorkOf: async (input: { readonly userIds?: readonly string[] }) => {
    seen.ended.push(input.userIds ?? []);
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { answerAgeSign, passAgeStep } = await import("@agent/lib/messaging/age");
const { admit } = await import("@agent/lib/messaging/admission");
const { mayWorkFor } = await import("@agent/lib/messaging/proactive");
const { sessionOf } = await import("@agent/lib/app/session");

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
  seen.ended.length = 0;
  seen.said.length = 0;
  seen.schedulesFail = false;
});

let count = 0;

/** A chat of someone's, on its own account unless it is told whose it is. */
async function chat(input: {
  readonly channel: "telegram" | "imessage" | "whatsapp";
  readonly phone?: string | undefined;
  readonly age?: "adult" | "unknown" | undefined;
  readonly userId?: string | undefined;
}) {
  count += 1;
  const externalId =
    input.channel === "telegram"
      ? String(81_000 + count)
      : (input.phone ?? `+1202555${String(2000 + count)}`);
  const { identity } = await provisionChannelIdentity(database, {
    channel: input.channel,
    externalId,
    market: "us",
    verifiedPhone: input.phone,
    method: input.phone ? "verified_phone" : "channel_sender",
    syntheticEmail: `age-${String(count)}@channel.invalid`,
  });
  if (input.userId !== undefined) {
    await database
      .update(channelIdentities)
      .set({ userId: input.userId })
      .where(eq(channelIdentities.externalId, externalId));
  }
  if (input.age === "adult") {
    await setAgeStatus(database, {
      channel: input.channel,
      externalId,
      status: "adult",
      method: "self_declared",
    });
  }
  const userId = input.userId ?? identity.userId;
  const conversationId = await ensureConversation(database, {
    channel: input.channel,
    providerConversationId: externalId,
    userId,
    market: "us",
  });
  return { channel: input.channel, externalId, userId, conversationId };
}

type Chat = Awaited<ReturnType<typeof chat>>;

async function ageOf(who: Chat) {
  const [row] = await database
    .select({ ageStatus: channelIdentities.ageStatus })
    .from(channelIdentities)
    .where(eq(channelIdentities.externalId, who.externalId));
  return row?.ageStatus;
}

async function aReminder(who: Chat) {
  const [job] = await database
    .insert(scheduledAgentJobs)
    .values({
      workspaceId: accessScopeForUser(`better-auth:${who.userId}`).workspaceId,
      createdByUserId: `better-auth:${who.userId}`,
      prompt: "water the plants",
      say: "water the plants",
      conversationChannel: who.channel,
      conversationId: who.conversationId,
      timing: { kind: "once", at: "2099-01-01T00:00:00.000Z" },
      status: "active",
    })
    .returning({ id: scheduledAgentJobs.id });
  return job?.id ?? "";
}

async function statusOf(jobId: string) {
  const [row] = await database
    .select({ status: scheduledAgentJobs.status })
    .from(scheduledAgentJobs)
    .where(inArray(scheduledAgentJobs.id, [jobId]));
  return row?.status;
}

/** "I'm 14", read on triage and on a second reading, on this chat. */
async function statedMinorOn(who: Chat) {
  return answerAgeSign({
    signal: { kind: "stated", under13: false },
    senderId: who.externalId,
    conversationId: who.conversationId,
    conversation: { channel: who.channel, conversationId: who.externalId },
    market: "us",
    subject: `subject-${who.externalId}`,
    turnKey: `turn-${who.externalId}`,
    rowIds: [],
    // SAFETY: an age stop only ever restarts the session, the one part given here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one part the path calls.
    sender: { restart: async () => undefined } as never,
  });
}

function message(from: Chat): InboundMessage {
  count += 1;
  return {
    type: "message.in",
    eventId: `age-event-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: { channel: from.channel, conversationId: from.externalId },
    message: {
      conversation: { channel: from.channel, conversationId: from.externalId },
      messageId: `age-m-${String(count)}`,
    },
    senderId: from.externalId,
    text: "hey",
    attachments: [],
    transport: "telegram",
  };
}

async function admitted(who: Chat) {
  const admission = await admit(
    message(who),
    // SAFETY: the door's adapter is only handed to `authorize`, which is faked above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
    { adapter: "fake", entry: { numberProof: "none" } } as never,
    new AbortController().signal
  );
  return admission.outcome === "declined" ? admission.kind : admission.outcome;
}

describe("one person has one age (finding 2)", () => {
  it("a stop on one chat stops every chat of theirs, and the door and reach treat all as under age", async () => {
    const phone = "+12025553001";
    const home = await chat({ channel: "telegram", age: "adult" });
    const linkedChat = await chat({
      channel: "imessage",
      phone,
      userId: home.userId,
    });
    const sameNumber = await chat({ channel: "whatsapp", phone, age: "adult" });
    const reminder = await aReminder(sameNumber);

    expect(await statedMinorOn(linkedChat)).toBe("stopped");

    expect(await ageOf(linkedChat)).toBe("minor");
    expect(await ageOf(home)).toBe("minor");
    expect(await ageOf(sameNumber)).toBe("minor");
    // Their work ends on every account that is them, and the same number's reminder pauses.
    expect(seen.ended.flat()).toEqual(
      expect.arrayContaining([home.userId, sameNumber.userId])
    );
    expect(await statusOf(reminder)).toBe("paused");

    expect(await admitted(home)).toMatch(/^age_minor/u);
    expect(await admitted(sameNumber)).toMatch(/^age_minor/u);
    expect(await mayWorkFor({ conversationId: home.conversationId })).toEqual({
      action: "drop",
      reason: "minor",
    });
  });

  it("a chat left adult beside a stopped one is still turned away and never reached first", async () => {
    // A record from before one age held for one person: the door and reach read the person.
    const home = await chat({ channel: "telegram", age: "adult" });
    const other = await chat({ channel: "imessage", userId: home.userId });
    await database
      .update(channelIdentities)
      .set({ ageStatus: "minor", ageMethod: "signal" })
      .where(eq(channelIdentities.externalId, other.externalId));

    expect(await ageOf(home)).toBe("adult");
    expect(await admitted(home)).toMatch(/^age_minor/u);
    expect(await mayWorkFor({ conversationId: home.conversationId })).toEqual({
      action: "drop",
      reason: "minor",
    });
  });

  it("a sign-up tick or an answer cannot make someone adult who is stopped on another chat", async () => {
    const phone = "+12025553002";
    const stopped = await chat({ channel: "imessage", phone });
    expect(await statedMinorOn(stopped)).toBe("stopped");
    const fresh = await chat({ channel: "whatsapp", phone });

    expect(
      await setAgeStatus(database, {
        channel: fresh.channel,
        externalId: fresh.externalId,
        status: "adult",
        method: "attested",
      })
    ).toBe(false);
    expect(await ageOf(fresh)).not.toBe("adult");
    expect(await admitted(fresh)).toMatch(/^age_minor/u);
  });

  it("a correction or an operator's reversal lifts every chat of theirs, not one", async () => {
    const corrected = await chat({ channel: "telegram" });
    const correctedToo = await chat({
      channel: "imessage",
      userId: corrected.userId,
    });
    expect(await statedMinorOn(corrected)).toBe("stopped");
    expect(await ageOf(correctedToo)).toBe("minor");
    expect(
      await correctMinorStatus(database, {
        channel: corrected.channel,
        externalId: corrected.externalId,
        method: "self_declared",
      })
    ).toBe(true);
    expect(await ageOf(corrected)).toBe("adult");
    expect(await ageOf(correctedToo)).toBe("adult");

    const reversed = await chat({ channel: "telegram" });
    const reversedToo = await chat({
      channel: "imessage",
      userId: reversed.userId,
    });
    expect(await statedMinorOn(reversed)).toBe("stopped");
    expect(
      await reverseMinorStatus(database, {
        channel: reversed.channel,
        externalId: reversed.externalId,
      })
    ).toBe(reversed.userId);
    expect(await ageOf(reversed)).toBe("unknown");
    expect(await ageOf(reversedToo)).toBe("unknown");
  });

  it("two linked adults keep their adult status when someone else is stopped", async () => {
    // The founders' shape (FD1): one account on Telegram and iMessage, both adult.
    const founder = await chat({ channel: "telegram", age: "adult" });
    const founderPhone = await chat({
      channel: "imessage",
      phone: "+12025553003",
      userId: founder.userId,
      age: "adult",
    });
    const stranger = await chat({ channel: "imessage", phone: "+12025553004" });
    expect(await statedMinorOn(stranger)).toBe("stopped");

    expect(await ageOf(founder)).toBe("adult");
    expect(await ageOf(founderPhone)).toBe("adult");
    expect(await admitted(founder)).toBe("admitted");
    expect(await admitted(founderPhone)).toBe("admitted");
  });
});

// The cold check's bearer link (SMS10): the number a sign-up page proved reaches a chat through a
// link anyone holding it could open, so it may be someone else's. It turns a number under age away
// at the door, failing closed, and is never kept as that chat's own, so a stop or a pause said on
// the number's own chat never reaches the chat that opened the link.
describe("a number the sign-up page proved (SMS10)", () => {
  /** A new Telegram chat coming in on a number the page proved, through its link. */
  async function cameByLink(phone: string) {
    count += 1;
    const externalId = String(91_000 + count);
    const who: Chat = {
      channel: "telegram",
      externalId,
      userId: "",
      conversationId: "",
    };
    const admission = await admit(
      { ...message(who), verifiedPhone: phone },
      // SAFETY: the door's adapter is only handed to `authorize`, which is faked above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
      { adapter: "fake", entry: { numberProof: "asked" } } as never,
      new AbortController().signal,
      { numberFromPage: true }
    );
    const [row] = await database
      .select()
      .from(channelIdentities)
      .where(eq(channelIdentities.externalId, externalId));
    return {
      outcome:
        admission.outcome === "declined" ? admission.kind : admission.outcome,
      row,
    };
  }

  it("is not kept as the chat's number, so the number's own stop never reaches it", async () => {
    const phone = "+12025553101";
    const holder = await chat({ channel: "imessage", phone, age: "adult" });
    const linked = await cameByLink(phone);
    expect(linked.outcome).toBe("admitted");
    expect(linked.row).toMatchObject({ method: "page_code", phoneE164: null });

    // The number's holder says they're 15 on their own chat: only they are held.
    expect(await statedMinorOn(holder)).toBe("stopped");
    expect(await ageOf(holder)).toBe("minor");
    expect(linked.row?.ageStatus).toBe("unknown");
    const [after] = await database
      .select({ ageStatus: channelIdentities.ageStatus })
      .from(channelIdentities)
      .where(eq(channelIdentities.externalId, linked.row?.externalId ?? ""));
    expect(after?.ageStatus).toBe("unknown");
    expect(seen.ended.flat()).not.toContain(linked.row?.userId);
  });

  // The cold check's get-to-know finding: the asks were set only by Telegram's consent door, so an
  // iMessage or WhatsApp newcomer, whom nothing names, was never asked. Set as anyone is made.
  it("marks anyone made at the door to be asked their name and email, on every channel (SMS7)", async () => {
    count += 1;
    const phone = `+1202555${String(4000 + count)}`;
    const who: Chat = {
      channel: "imessage",
      externalId: phone,
      userId: "",
      conversationId: "",
    };
    const admission = await admit(
      { ...message(who), verifiedPhone: phone, transport: "imessage" },
      // SAFETY: the door's adapter is only handed to `authorize`, which is faked above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
      { adapter: "fake", entry: { numberProof: "sender" } } as never,
      new AbortController().signal
    );
    expect(admission.outcome).toBe("admitted");
    const [profile] = await database
      .select({ from: channelProfiles.getToKnowFrom })
      .from(channelProfiles)
      .where(eq(channelProfiles.externalId, phone));
    expect(profile?.from).toBeInstanceOf(Date);
  });

  it("still turns away a number under age at the door, whoever opened the link", async () => {
    const phone = "+12025553102";
    const stopped = await chat({ channel: "imessage", phone });
    expect(await statedMinorOn(stopped)).toBe("stopped");
    const linked = await cameByLink(phone);
    expect(linked.outcome).toMatch(/^age_minor/u);
    expect(linked.row).toBeUndefined();
  });
});

describe("an age stop holds whatever fails after it (finding 51)", () => {
  it("a year that reads under age stops them even when pausing their schedules throws", async () => {
    const who = await chat({ channel: "telegram" });
    await database
      .update(channelIdentities)
      .set({ ageAskedAt: new Date() })
      .where(eq(channelIdentities.externalId, who.externalId));
    await reserveOutboundMessage(database, {
      conversationId: who.conversationId,
      channel: who.channel,
      idempotencyKey: "age:question",
      body: "What year were you born?",
    });
    const identity = await findChannelIdentity(
      database,
      who.channel,
      who.externalId
    );
    seen.schedulesFail = true;

    if (!identity) throw new Error("The identity was just made.");
    const step = await passAgeStep({
      message: { ...message(who), text: "2012" },
      identity,
      market: "us",
      subject: `subject-${who.externalId}`,
      conversationId: who.conversationId,
      // SAFETY: an age stop only ever restarts the session, the one part given here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one part the path calls.
      sender: () => ({ restart: async () => undefined }) as never,
    });

    expect(step.outcome).toBe("stopped");
    expect(await ageOf(who)).toBe("minor");
    // Their work still ended, though the schedules step threw before it.
    expect(seen.ended.flat()).toContain(who.userId);
  });
});

describe("the Mini App after an age stop (finding 201)", () => {
  it("a session opened before the stop answers off after it, on every chat of theirs", async () => {
    const who = await chat({ channel: "telegram" });
    const other = await chat({ channel: "imessage", userId: who.userId });
    const subject = subjectHash("telegram", who.externalId);
    await moveOnboarding(database, {
      channel: "telegram",
      handleHash: subject,
      from: undefined,
      to: { stage: "admitted", prompts: 0, prompted: false, consent: "give" },
    });
    const { token } = await openAppSession(database, {
      userId: who.userId,
      channel: "telegram",
      externalId: who.externalId,
      subjectHash: subject,
      market: "us",
      via: "menu",
      now: Date.now(),
    });
    expect((await sessionOf(token, Date.now())).ok).toBe(true);

    expect(await statedMinorOn(other)).toBe("stopped");

    // The stop closes it, and nothing it held opens again.
    expect(await sessionOf(token, Date.now())).toEqual({
      ok: false,
      code: "gone",
    });
  });

  it("a session left open is still refused once the person behind it is under age", async () => {
    // Under age by a way that closed no session, such as a link to a stopped chat.
    const who = await chat({ channel: "telegram" });
    const subject = subjectHash("telegram", who.externalId);
    await moveOnboarding(database, {
      channel: "telegram",
      handleHash: subject,
      from: undefined,
      to: { stage: "admitted", prompts: 0, prompted: false, consent: "give" },
    });
    const { token } = await openAppSession(database, {
      userId: who.userId,
      channel: "telegram",
      externalId: who.externalId,
      subjectHash: subject,
      market: "us",
      via: "menu",
      now: Date.now(),
    });
    await database
      .update(channelIdentities)
      .set({ ageStatus: "minor", ageMethod: "linked" })
      .where(eq(channelIdentities.externalId, who.externalId));
    expect(await sessionOf(token, Date.now())).toEqual({
      ok: false,
      code: "off",
    });
  });
});
