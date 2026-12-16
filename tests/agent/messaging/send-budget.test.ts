/**
 * A send budget per channel (decisions RBC1 to RBC9), on real SQL and the real senders: the reply,
 * a status line, an early first bubble, a job's hand-back, an approval ask, the apology and a
 * reminder, through `deliverText`, `askInThread`, `deliverWorkResult`, `reachPerson`, the resend
 * sweep and `settleTurn`, to a fake channel that writes down every separate message it is asked to
 * send, as a person would count them.
 *
 * 1. Telegram and iMessage state no budget: ten scripted turns send exactly what they sent before
 *    the budget existed, counted and worded. The `before` lists were recorded by this same script
 *    on v0.20.1's code (bd78b930), before any of this round's changes.
 * 2. A channel that charges per message and states one send a turn gets one message for a turn with
 *    a status line, an early first bubble, a hand-back and a reply, and an approval ask intact.
 * 3. Outside its service window a proactive send is held, counted, and goes with the next reply.
 *    On v0.20.1 it was dropped as `channel_refuses`, and every case of 2 and 3 fails there.
 *
 * Made-up people and words only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { InteractionOpenedData } from "eve/events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedRegistry } from "@tests/helpers/prompts";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { sendBudget } from "@config/settings";
import { pickOnItLine } from "@core/turn/send-budget";
import type * as settings from "@config/settings";
import type * as tasks from "@db/services/tasks";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ChannelId } from "@core/control-plane/types";
import type {
  ChoiceOption,
  ConversationCapabilities,
  ConversationPolicy,
  ConversationRef,
  MessageRef,
} from "@core/ports/channel";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { mintLiveHandoff, settleLiveHandoff } from "@db/services/live-handoffs";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  recordTurnProgress,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { rideOf } from "@db/services/send-budget";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /** One reply for each message (ONR1), on as the file has it unless a case turns it off. */
  oneReplyOn?: boolean;
  /** How long work runs before the "On it" line, where a case shortens it (SXS2-S2-8). */
  onItAfterMs?: number;
  /** Run once a turn's open jobs have been read, as an answer reserved just then would be. */
  afterJobsRead?: (() => Promise<void>) | undefined;
  /** What the decision layer answers, where a case gives it one; otherwise it fails. */
  decide?: (questionIds: readonly string[]) => readonly unknown[];
  /**
   * What happens in the chat while a line we started goes on the record, after it read whether a
   * turn is open and before it is sent or held, once: the turn ending there is SXR37's moment.
   */
  onLedger?: () => Promise<void>;
}

const state = vi.hoisted((): Hoisted => ({}));

// The person in these turns is a founder at `internal`, as INTERNAL_SUBJECTS would list them: a
// closed-beta tester there is told and guarded as everyone else is (CBT2), which its own tests hold.
vi.mock("@agent/lib/founders", () => ({
  isFounder: () => true,
  isFounderAccount: () => Promise.resolve(true),
}));
vi.mock("@config/settings", async (importOriginal) => {
  const real: typeof settings = await importOriginal();
  return {
    ...real,
    oneReply: {
      ...real.oneReply,
      get on() {
        return state.oneReplyOn ?? real.oneReply.on;
      },
      get onItAfterMs() {
        return state.onItAfterMs ?? real.oneReply.onItAfterMs;
      },
    },
  };
});
// A turn's open jobs, read as the real read reads them, then whatever a case runs just after.
vi.mock("@db/services/tasks", async (importOriginal) => {
  const real: typeof tasks = await importOriginal();
  return {
    ...real,
    openRootsOfTurn: async (
      ...args: Parameters<typeof real.openRootsOfTurn>
    ) => {
      const roots = await real.openRootsOfTurn(...args);
      await state.afterJobsRead?.();
      return roots;
    },
  };
});

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { deliverText, askInThread, settleTurn, stillWorkingLater } =
  await import("@agent/lib/messaging/outbound");
const { beginWriting, keepWriting, restOfPart } =
  await import("@agent/lib/messaging/first-bubble");
const { deliverWorkResult, reachPerson } =
  await import("@agent/lib/messaging/proactive");
const { resendDueMessages, sendOwed } =
  await import("@agent/lib/messaging/delivery");
const { readingLineLater } = await import("@agent/lib/messaging/outbound");
const { showLiving } = await import("@agent/lib/messaging/living");
const { noteOwnMessage, startMarkedByReaction } =
  await import("@agent/lib/messaging/one-reply");
const { showWorkCard } = await import("@agent/lib/work/cards");
const { createWorkCard } = await import("@db/services/work");

vi.setConfig({ testTimeout: 30_000 });

const client = new PGlite();
const database = drizzle(client);
const declarations = adapterRegistry.map((definition) => definition.handling);

/** One separate message the channel was asked to send. */
interface Sent {
  readonly as: "say" | "ask" | "file" | "link";
  readonly words: string;
  readonly buttons: number;
}

const capabilities = (buttons: boolean): ConversationCapabilities => ({
  reaction: {
    out: "native",
    in: "none",
    arbitraryEmoji: true,
    remove: true,
    maxPerMessage: 1,
  },
  typing: { out: "native", in: "none" },
  read: { out: "native", in: "none", groups: false },
  threadedReply: "none",
  media: {
    image: { out: "none", in: "none" },
    video: { out: "none", in: "none" },
    document: { out: "none", in: "none" },
    audio: { out: "none", in: "none" },
  },
  voiceNote: { out: "none", in: "none" },
  edit: { support: "none" },
  editMedia: "none",
  pin: "none",
  buttons: { url: "none", app: "none", copy: "none", callback: "none" },
  thumbnail: "none",
  unsend: { support: "none" },
  draftStream: "none",
  choices: { support: buttons ? "native" : "emulated" },
  effect: "none",
  contactCard: "none",
  location: { share: "none", request: "none", live: "none" },
  group: { member: false },
  delivery: { sent: true, delivered: false, read: false, played: false },
  secureHandoff: "link",
  transport: "simulator",
});

/** Whether the budgeted channel's service window is open, as its last inbound left it. */
let windowOpen = true;
/** Whether the channel answers a send with a provider's wait, as a flood limit does. */
let rateLimited = false;

/** The channels as their adapters state themselves, and one that charges per message. */
const policies = {
  // `adapters/channel/telegram/port.ts`: no budget beyond the gap.
  telegram: (): ConversationPolicy => ({
    canSendFreeform: true,
    canInitiate: "yes",
    budget: { minGapMs: 1000 },
  }),
  // `adapters/channel/linq-imessage/port.ts`: a gap and a run of unanswered messages, no budget.
  imessage: (): ConversationPolicy => ({
    canSendFreeform: true,
    canInitiate: "no",
    budget: { minGapMs: 800, consecutiveOutboundLeft: 4 },
  }),
  // `adapters/channel/whatsapp-cloud/port.ts`, for a recipient in Brazil's paid lane.
  whatsapp: (): ConversationPolicy => ({
    canSendFreeform: windowOpen,
    canInitiate: "template_only",
    marketLane: "general_purpose",
    budget: {
      minGapMs: 6000,
      costPerMessageUsd: 0.0625,
      mostSendsPerTurn: 1,
    },
  }),
} as const;

type Scripted = keyof typeof policies;

const landed = (key: string) => ({ mode: "native" as const, id: key });

/** A channel that writes down each separate message, and refuses free text into a shut window. */
/** Names of files the fake channel skips, as a channel that cannot show one says so. */
const filesNotShown = new Set<string>();

function fakeChannel(input: {
  readonly log: Sent[];
  readonly count: MessageCount;
  readonly policy: () => ConversationPolicy;
  readonly buttons: boolean;
  /** It places reactions; one that cannot says so, as a channel with none does. */
  readonly reactions: boolean;
}) {
  return {
    policy: () => Promise.resolve(input.policy()),
    capabilities: () => Promise.resolve(capabilities(input.buttons)),
    showWorking: () => Promise.resolve({ mode: "native" as const }),
    stopWorking: () => Promise.resolve({ mode: "native" as const }),
    acknowledge(_conversation: ConversationRef, _on: MessageRef, tone: string) {
      if (!input.reactions)
        return Promise.resolve({ mode: "skipped" as const });
      input.count.reacted(tone);
      return Promise.resolve({ mode: "native" as const });
    },
    say(
      _conversation: ConversationRef,
      bubbles: readonly { readonly text: string }[],
      options: {
        readonly idempotencyKey: string;
        readonly buttons?: readonly (readonly unknown[])[] | undefined;
      }
    ) {
      if (!input.policy().canSendFreeform) {
        return Promise.resolve(
          bubbles.map(() => ({
            mode: "blocked" as const,
            reason: "window" as const,
          }))
        );
      }
      if (rateLimited) {
        return Promise.resolve(
          bubbles.map(() => ({
            mode: "blocked" as const,
            reason: "rate" as const,
            retryAfter: new Date(Date.now() + 30_000).toISOString(),
          }))
        );
      }
      input.count.bubbles(bubbles.map(({ text }) => text));
      input.log.push({
        as: "say",
        words: bubbles.map(({ text }) => text).join("\n\n"),
        buttons: options.buttons?.flat().length ?? 0,
      });
      return Promise.resolve(
        bubbles.map((_, index) =>
          landed(`${options.idempotencyKey}:${String(index)}`)
        )
      );
    },
    askChoice(
      _conversation: ConversationRef,
      prompt: string,
      options: readonly ChoiceOption[],
      key: string
    ) {
      input.count.one("ask", prompt);
      input.log.push({ as: "ask", words: prompt, buttons: options.length });
      return Promise.resolve(landed(key));
    },
    sendFile(
      _conversation: ConversationRef,
      file: { readonly name: string },
      options?: { readonly caption?: string | undefined }
    ) {
      // A file this channel cannot show here, as iMessage over SMS with no fallback link.
      if (filesNotShown.has(file.name)) {
        return Promise.resolve({
          mode: "skipped" as const,
          reason: "not_supported",
        });
      }
      input.count.one("file", options?.caption ?? file.name);
      input.log.push({ as: "file", words: file.name, buttons: 0 });
      return Promise.resolve(landed(file.name));
    },
    handoff(_conversation: ConversationRef, _purpose: string, url: string) {
      input.count.one("link", url);
      input.log.push({ as: "link", words: url, buttons: 0 });
      return Promise.resolve(landed(url));
    },
  };
}

const us = controlPlane.markets.us;
if (!us) throw new Error("no us market");
// The founders' standing (FD1), with the early first bubble on, so every sender is in play.
const plane = buildEffectiveControlPlane({
  file: {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      us: {
        ...us,
        status: "internal",
        features: {
          ...us.features,
          firstBubbleEarly: true,
          judgeChatReplies: false,
        },
      },
    },
  },
  declarations,
  layers: [],
}).plane;

/** The fake the composition hands out, set per case, every message it is asked for counted. */
let current: ReturnType<typeof fakeChannel> | undefined;
/** The labels a count of a held line carries, as the senders write them. */
interface Labels {
  readonly id?: string;
  readonly outcome?: string;
}

/** Every metric the senders counted, by name and labels. */
const metrics: { readonly name: string; readonly labels: Labels }[] = [];

let people = 0;

/** Someone on this channel, let in and told what this is, with their own thread. */
async function aPerson(channel: ChannelId) {
  people += 1;
  const externalId = `budget-${channel}-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date(Date.now() - 60 * 60_000) })
    .where(eq(channelIdentities.userId, identity.userId));
  const thread = `thread-${externalId}`;
  const conversationId = await ensureConversation(database, {
    channel,
    providerConversationId: thread,
    userId: identity.userId,
    market: "us",
  });
  return { channel, conversationId, thread, userId: identity.userId };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

/** Someone on a scripted channel, and what reaches them. */
async function onChannel(channel: Scripted, reactions = true) {
  const person = await aPerson(channel);
  const log: Sent[] = [];
  const counted = messageCount();
  current = fakeChannel({
    log,
    count: counted,
    policy: policies[channel],
    buttons: channel === "telegram",
    reactions,
  });
  return { person, log, counted };
}

let turns = 0;

/** A message from them and the turn that answers it. */
async function aTurn(person: Person, body: string): Promise<TurnAttributes> {
  turns += 1;
  const stored = await storeInboundMessage(database, {
    conversationId: person.conversationId,
    channel: person.channel,
    providerEventId: `event-${String(turns)}`,
    providerMessageId: `message-${String(turns)}`,
    body,
  });
  const turnKey = `turn-${String(turns)}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId: person.conversationId,
    market: "us",
    stages: {},
    tags: {},
  });
  return {
    channel: person.channel,
    conversationId: person.conversationId,
    conversation: { channel: person.channel, conversationId: person.thread },
    market: "us",
    route: "tools",
    turnKey,
    inboundId: stored.id,
    subjectHash: "f".repeat(16),
    dangerRead: true,
  };
}

const settled = (
  turn: TurnAttributes,
  more: {
    readonly onlyNoted?: boolean;
    readonly failed?: boolean;
    readonly workRan?: boolean;
  } = {}
) =>
  settleTurn(turn, {
    outcome: more.failed === true ? "failed" : "completed",
    workRan: more.workRan ?? false,
    onlyNoted: more.onlyNoted,
  });

/** A text part as the framework streams it: its first words, the rest, then the whole of it. */
async function streamed(turn: TurnAttributes, partId: string, text: string) {
  const [first = "", ...rest] = text.split(/(?<=[.!?] )/u);
  beginWriting(turn, partId, first);
  for (const piece of rest) keepWriting(turn, partId, piece);
  const left = await restOfPart(turn, partId, text);
  if (left.early && left.text.trim() === "") return;
  await deliverText(turn, {
    partId,
    phase: "reply",
    text: left.text,
    spent: left.spent,
  });
}

const askWords = "Book the table for 2 at 7pm, A$80 deposit?";

const approval = (id: string): InteractionOpenedData => ({
  interactionId: id,
  subject: { callId: `call-${id}` },
  request: {
    kind: "approval",
    prompt: askWords,
    options: [
      { id: "yes", label: "Book it" },
      { id: "no", label: "Not now" },
    ],
  },
});

const handBack =
  "Found three quiet cafes near the office: Brew Lab, Hearth and The Reading Room.";
const tripText =
  "Flights are booked for Friday morning, leaving at 7:40 and landing just after ten. The hotel is two streets from the venue, with breakfast included and a late checkout at noon on Sunday. Your talk is on Saturday at 2pm in the main hall.";
const leaseText =
  "It is a lease for 12 months from March, with an option to renew for another year at the same rent. Rent is A$2,400 a month, paid on the first, and the bond is four weeks held by the state board. Pets are allowed with written consent.";

/** A job's result, arriving whenever it is called. */
const resultFor = (person: Person, text = handBack) =>
  deliverWorkResult({
    conversationId: person.conversationId,
    key: `result:${crypto.randomUUID()}`,
    text,
    requestedAt: Date.now() - 60_000,
  });

/** Ten scripted turns, the same on any channel: what a person sees from each, in order. */
async function tenTurns(channel: Scripted) {
  const { person, log, counted } = await onChannel(channel);
  lastCounted = counted;
  const perTurn: Sent[][] = [];
  const turn = async (script: () => Promise<void>) => {
    counted.from(String(perTurn.length + 1));
    const before = log.length;
    await script();
    perTurn.push(log.slice(before));
  };
  // 1. A plain reply.
  await turn(async () => {
    const t = await aTurn(person, "are you free at 3?");
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "Yes, 3pm is free.",
    });
    await settled(t);
  });
  // 2. A status line on the way to a tool, then the answer.
  await turn(async () => {
    const t = await aTurn(person, "what's on tomorrow?");
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "Checking your calendar.",
    });
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "Two things: standup at 9 and lunch with Sam at 1.",
    });
    await settled(t);
  });
  // 3. A long answer whose first bubble goes early.
  await turn(async () => {
    const t = await aTurn(person, "how was the trip planned?");
    await streamed(t, "p", tripText);
    await settled(t);
  });
  // 4. An approval ask with its buttons.
  await turn(async () => {
    const t = await aTurn(person, "book the table");
    await askInThread(t, approval("ask-4"));
    await settled(t);
  });
  // 5. A job's hand-back arriving while a turn is open, then the turn's reply.
  await turn(async () => {
    const t = await aTurn(person, "and the weather?");
    await resultFor(person);
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "Sunny, 24 degrees.",
    });
    await settled(t);
  });
  // 6. A turn that fails says so once.
  await turn(async () => {
    const t = await aTurn(person, "send it");
    await settled(t, { failed: true });
  });
  // 7. Something noted, with a reaction and no words.
  await turn(async () => {
    const t = await aTurn(person, "fyi my flight is QF1");
    await settled(t, { onlyNoted: true });
  });
  // 8. A status line, an early first bubble and a reply on one turn.
  await turn(async () => {
    const t = await aTurn(person, "summarise the doc");
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "Reading it now.",
    });
    await streamed(t, "p", leaseText);
    await settled(t);
  });
  // 9. A reminder they asked for, with no turn open.
  await turn(async () => {
    await reachPerson({
      kind: "reminder",
      conversationId: person.conversationId,
      key: `reminder:${crypto.randomUUID()}`,
      text: "Reminder: call the dentist.",
      askedForThisTime: true,
      requestedAt: Date.now() - 3_600_000,
    });
  });
  // 10. Two messages answered on one turn, each in its own part.
  await turn(async () => {
    const t = await aTurn(person, "what time is it in Tokyo? also, any mail?");
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "[[to:1]] It's 9pm in Tokyo.\n[[to:2]] No new mail since this morning.",
    });
    await settled(t);
  });
  return perTurn;
}

/** What the last `tenTurns` counted, message by message (ONR1). */
let lastCounted: MessageCount | undefined;

const say = (words: string): Sent => ({ as: "say", words, buttons: 0 });
const apology =
  "Something broke on my side and I didn't finish that. Mind trying again?";

/** What the ten turns sent on v0.20.1 (bd78b930), before this round, recorded by this script. */
const before = (ask: Sent): readonly (readonly Sent[])[] => [
  [say("Yes, 3pm is free.")],
  [
    say("Checking your calendar."),
    say("Two things: standup at 9 and lunch with Sam at 1."),
  ],
  [
    say(
      "Flights are booked for Friday morning, leaving at 7:40 and landing just after ten."
    ),
    say(
      "The hotel is two streets from the venue, with breakfast included and a late checkout at noon on Sunday. Your talk is on Saturday at 2pm in the main hall."
    ),
  ],
  [ask],
  [say(handBack), say("Sunny, 24 degrees.")],
  [say(apology)],
  [],
  [
    say("Reading it now."),
    say(
      "It is a lease for 12 months from March, with an option to renew for another year at the same rent."
    ),
    say(
      "Rent is A$2,400 a month, paid on the first, and the bond is four weeks held by the state board. Pets are allowed with written consent."
    ),
  ],
  [say("Reminder: call the dentist.")],
  [say("It's 9pm in Tokyo."), say("No new mail since this morning.")],
];

/** Rows in a conversation whose key starts so, with where each stands. */
async function rowsLike(conversationId: string, prefix: string) {
  return database
    .select({
      status: conversationMessages.status,
      deferred: conversationMessages.deferred,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        like(conversationMessages.idempotencyKey, `${prefix}%`)
      )
    );
}

const budgetCounts = (id: string, outcome: string) =>
  metrics.filter(
    ({ name, labels }) =>
      name === "channel.outcome" &&
      labels.id === id &&
      labels.outcome === outcome
  ).length;

beforeAll(async () => {
  // A weekday afternoon on the person's clock, outside quiet hours.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-18T19:00:00Z"));
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({
      channel: current,
      llm: {
        decide: (request: {
          readonly questions: readonly { readonly id: string }[];
        }) =>
          state.decide === undefined
            ? Promise.reject(new Error("No model here."))
            : Promise.resolve({
                answers: state.decide(request.questions.map(({ id }) => id)),
                usage: {},
              }),
      },
      authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      available: () => Promise.resolve(false),
    }),
    openDoor: () => undefined,
    ledger: {
      require: async () => {
        const meanwhile = state.onLedger;
        state.onLedger = undefined;
        await meanwhile?.();
      },
      record: () => Promise.resolve(),
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: (name: string, _value: number, labels: Labels) => {
        metrics.push({ name, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
});

afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});

describe("where one reply is off, Telegram and iMessage state no budget, and send what they always sent", () => {
  // The shape before ONR1, kept behind `oneReply` for a market that lists itself in `offIn`.
  beforeAll(() => {
    state.oneReplyOn = false;
  });
  afterAll(() => {
    state.oneReplyOn = undefined;
  });

  it("sends the same 15 messages on ten scripted turns on Telegram", async () => {
    const sent = await tenTurns("telegram");
    expect(sent).toEqual(before({ as: "ask", words: askWords, buttons: 2 }));
    expect(sent.flat()).toHaveLength(15);
  });

  it("sends the same 15 messages on ten scripted turns on iMessage", async () => {
    const sent = await tenTurns("imessage");
    expect(sent).toEqual(before(say(`${askWords}\n\nBook it / Not now`)));
    expect(sent.flat()).toHaveLength(15);
  });
});

/**
 * One reply for each message a person sends (ONR1 to ONR12), on every channel, counted at the channel
 * port by `messageCount`: every bubble a separate message, as Telegram shows it, and reactions
 * and typing not messages. This replaces on purpose what section 1 keeps behind the setting: "One
 * sec." and a line before a tool (ONR2, ONR3), an answer over two bubbles and an early first bubble
 * (ONR4), a hand-back beside an answer (RBC4 on every channel, ONR1), two answers to one message
 * (ONR11), and "Got it." where no reaction can go (ONR9).
 */
describe("one reply for each message they send (ONR1)", () => {
  it("sends at most one message for each of the ten scripted turns, on Telegram and iMessage", async () => {
    for (const channel of ["telegram", "imessage"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One channel at a time, one fake each.
      const sent = await tenTurns(channel);
      const counted = lastCounted;
      if (!counted) throw new Error("Nothing was counted.");
      // A note kept with a reaction is the one turn with nothing to say (turn 7).
      expect(Object.values(counted.perMessage())).toEqual([
        1, 1, 1, 1, 1, 1, 0, 1, 1, 1,
      ]);
      const words = sent
        .flat()
        .map((one) => one.words)
        .join("\n\n");
      // Nothing that had to be said is lost: the answers, the ask, the hand-back, the reminder.
      for (const line of [
        "Yes, 3pm is free.",
        "Two things: standup at 9 and lunch with Sam at 1.",
        "Your talk is on Saturday at 2pm in the main hall.",
        askWords,
        handBack,
        "Sunny, 24 degrees.",
        apology,
        "Pets are allowed with written consent.",
        "Reminder: call the dentist.",
        "It's 9pm in Tokyo.",
        "No new mail since this morning.",
      ]) {
        expect(words).toContain(line);
      }
      // And nothing a person can do without goes as words of its own.
      expect(words).not.toContain("Checking your calendar.");
      expect(words).not.toContain("Reading it now.");
    }
  });

  it("says a line before a tool that asks them something, once, in the turn's one message", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "clear out the newsletters");
    counted.from("ask");
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "Do you want the ones from the bank kept?",
    });
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "I've found 14 newsletters from 6 senders.",
    });
    await settled(t);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.words).toBe(
      "Do you want the ones from the bank kept?\n\nI've found 14 newsletters from 6 senders."
    );
  });

  it("says nothing while a document is read, then answers in one message, in Spanish", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "¿qué dice este contrato?");
    counted.from("es");
    readingLineLater({
      conversationId: person.conversationId,
      conversation: t.conversation,
      ctl: { market: "us", signal: new AbortController().signal },
      turnKey: t.turnKey,
      inboundId: t.inboundId,
      text: "Lo estoy leyendo.",
    });
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "Voy a revisar las cláusulas.",
    });
    // Past the reading line's own wait, so it would have gone by now.
    await new Promise((resolve) => {
      setTimeout(resolve, 3900);
    });
    const answer =
      "Es un alquiler de 12 meses desde marzo. La renta es de 900 euros al mes y la fianza es de dos meses. Se permiten mascotas con permiso por escrito.";
    await streamed(t, "p", answer);
    await settled(t);
    expect(counted.perMessage()).toEqual({ es: 1 });
    expect(counted.arrived[0]?.words).toContain("Se permiten mascotas");
    expect(counted.arrived[0]?.words).not.toContain("Lo estoy leyendo.");
  });

  it("answers a long answer they asked for in depth in one message, cut nowhere", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = {
      ...(await aTurn(person, "walk me through the whole tenancy in detail")),
      depth: true,
    };
    counted.from("depth");
    const points = Array.from(
      { length: 12 },
      (_, n) =>
        `Clause ${String(n + 1)} sets out who repairs what, and the notice either side must give.`
    ).join(" ");
    await streamed(t, "p", points);
    await settled(t);
    expect(counted.perMessage()).toEqual({ depth: 1 });
    expect(counted.arrived[0]?.words).toContain("Clause 1 sets out");
    expect(counted.arrived[0]?.words).toContain("Clause 12 sets out");
  });

  it("answers a Hindi message with a tool in one message", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "कल सुबह 9 बजे दवा की याद दिलाना");
    counted.from("hi");
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "ठीक है, सेट कर रहा हूँ।",
    });
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "हो गया। कल सुबह 9 बजे याद दिला दूँगा। दवा के साथ पानी भी रख लेना।",
    });
    await settled(t);
    expect(counted.perMessage()).toEqual({ hi: 1 });
    expect(counted.arrived[0]?.words).not.toContain("सेट कर रहा हूँ");
  });

  it("marks a job's start with a reaction alone, shows no card, and hands back in one message", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(
      person,
      "compare the three gym memberships near work and tell me the cheapest"
    );
    counted.from("job");
    const reactions = counted.reactions.length;
    await expect(startMarkedByReaction(t)).resolves.toBe(true);
    expect(counted.reactions.slice(reactions)).toEqual(["looking"]);
    // The job's card would have gone now, with its clock; where one reply holds it never does.
    const card = await showLiving({
      target: {
        conversationId: person.conversationId,
        conversation: t.conversation,
        market: "us",
        subjectHash: t.subjectHash,
        kind: "job",
        subjectId: crypto.randomUUID(),
      },
      capabilities: capabilities(true),
      mayStart: true,
      render: () =>
        Promise.resolve({
          text: "Gyms · 1 page read, 0:17 in.",
          content: "Gyms · 1 page read",
          settled: false,
        }),
    });
    expect(card).toBe("waiting");
    await settled(t);
    const long = [
      "The cheapest is Pulse at A$39 a fortnight, with no joining fee and a 4-week notice to leave.",
      "Iron Yard is A$45 with a pool but a 12-month contract.",
      "Northside is A$52 and open all night, with classes included.",
      "All three are under 10 minutes' walk from your office.",
    ].join(" ");
    await resultFor(person, long);
    expect(counted.perMessage()).toEqual({ job: 1 });
    expect(counted.arrived[0]?.words).toContain("Pulse at A$39");
  });

  // DZ1: the start_task call is work on the turn and the reaction is no delivered answer, so the
  // turn read as work that came to nothing and said so before the job's own answer (2 messages).
  it.each([
    [
      "telegram",
      true,
      "compare the three gym memberships near work",
      "Pulse is the cheapest at A$39 a fortnight.",
    ],
    [
      "telegram",
      true,
      "ढूंढो पुणे में सबसे सस्ता फ्लैट किराया, 2BHK, कोथरूड के पास",
      "कोथरूड में 2BHK का सबसे कम किराया ₹22,000 है।",
    ],
    [
      "imessage",
      false,
      "find me a thai place near the office that does takeaway",
      "Thai Lotus on King St does takeaway until 9.",
    ],
    [
      "whatsapp",
      true,
      "busca vuelos baratos de Madrid a Lisboa el viernes",
      "El más barato sale a las 7:05 por 48 €.",
    ],
    ["whatsapp", true, "research", "Here is what I found."],
    [
      "telegram",
      true,
      "read the five pages on the council's site about the new bin days and tell me what changes for our street, with dates, and anything I need to put out differently",
      "From 2 December your recycling goes out on Tuesdays, not Thursdays. Garden waste stops for winter on 16 December and restarts in March.",
    ],
  ] as const)(
    "on %s (reactions %s), a job started by a reaction gets one message after work ran",
    async (channel, reactions, asked, answer) => {
      const { person, counted } = await onChannel(channel, reactions);
      const t = await aTurn(person, asked);
      counted.from("job");
      await expect(startMarkedByReaction(t)).resolves.toBe(true);
      await settled(t, { workRan: true });
      await resultFor(person, answer);
      expect(counted.perMessage()).toEqual({ job: 1 });
      expect(counted.arrived.at(-1)?.words).toContain(answer.slice(0, 20));
    }
  );

  it("still says so when a turn that started a job then failed", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "compare three phone plans");
    counted.from("failed");
    await expect(startMarkedByReaction(t)).resolves.toBe(true);
    await settled(t, { workRan: true, failed: true });
    expect(counted.perMessage()).toEqual({ failed: 1 });
  });

  it("asks an approval in one message, and its result is the next message's one reply", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "book the table for friday");
    counted.from("ask");
    await askInThread(t, approval("ask-or"));
    await settled(t);
    const yes = await aTurn(person, "yes");
    counted.from("yes");
    await deliverText(yes, {
      partId: "p",
      phase: "reply",
      text: "Booked for 7pm on Friday. The A$80 deposit is paid and the confirmation is in your mail.",
    });
    await settled(yes);
    expect(counted.perMessage()).toEqual({ ask: 1, yes: 1 });
    expect(counted.arrived[0]?.as).toBe("ask");
  });

  it("sends words that go with one file as its caption: one message", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "make me a csv of my expenses");
    counted.from("file");
    await sendOwed({
      conversationId: person.conversationId,
      conversation: t.conversation,
      market: "us",
      subjectHash: t.subjectHash,
      turnKey: t.turnKey,
      key: `${t.turnKey}:reply:file`,
      body: "Here are your 23 expenses for October, A$1,284 in all.",
      bubbles: [
        "Here are your 23 expenses for October.",
        "A$1,284 in all, most of it rent.",
      ],
      file: {
        name: "expenses.csv",
        mediaType: "text/csv",
        bytes: new TextEncoder().encode("date,amount\n"),
      },
    });
    await settled(t);
    expect(counted.perMessage()).toEqual({ file: 1 });
    expect(counted.arrived[0]).toEqual({
      as: "file",
      words:
        "Here are your 23 expenses for October.\n\nA$1,284 in all, most of it rent.",
      after: "file",
    });
  });

  // DZ3: with the words on the file as its caption and the file skipped, nothing reached them.
  it.each([
    [
      "telegram",
      "expenses.csv",
      "text/csv",
      ["Here are your 23 expenses for October.", "A$1,284 in all."],
    ],
    [
      "imessage",
      "statement.pdf",
      "application/pdf",
      ["Your statement for March, 4 pages."],
    ],
    [
      "imessage",
      "plan.png",
      "image/png",
      ["El plano del piso, con las medidas."],
    ],
    [
      "whatsapp",
      "बजट.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ["आपका बजट तैयार है।", "कुल ₹48,200।"],
    ],
    [
      "telegram",
      "trip.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ["Your 4-day Kyoto plan, a day to a page."],
    ],
    ["whatsapp", "notes.txt", "text/plain", ["Ok."]],
  ] as const)(
    "on %s, words meant as the caption of a file it skips (%s) still arrive",
    async (channel, name, mediaType, bubbles) => {
      const { person, counted } = await onChannel(channel);
      const t = await aTurn(person, "send me the file");
      counted.from("file");
      filesNotShown.add(name);
      try {
        await sendOwed({
          conversationId: person.conversationId,
          conversation: t.conversation,
          market: "us",
          subjectHash: t.subjectHash,
          turnKey: t.turnKey,
          key: `${t.turnKey}:reply:file`,
          body: bubbles.join(" "),
          bubbles: [...bubbles],
          file: { name, mediaType, bytes: new TextEncoder().encode("x") },
        });
      } finally {
        filesNotShown.delete(name);
      }
      expect(counted.perMessage()).toEqual({ file: 1 });
      const words = counted.arrived.map((arrived) => arrived.words).join("\n");
      for (const bubble of bubbles) expect(words).toContain(bubble);
    }
  );

  it("puts nothing in a reaction's place where a channel has none", async () => {
    const { person, counted } = await onChannel("imessage", false);
    const t = await aTurn(person, "fyi the plumber comes thursday");
    counted.from("noted");
    // A note written down by a tool, with nothing for a model to add.
    await settleTurn(t, {
      outcome: "completed",
      workRan: true,
      onlyNoted: true,
    });
    expect(counted.perMessage()).toEqual({ noted: 0 });
  });
});

/** The decision layer's reading of words after a sent file: under 0.2 they add nothing. */
const reads = (adds: number) => (ids: readonly string[]) =>
  ids.map((id) => ({ id, value: adds >= 0.5, probability: adds }));

describe("a tool's own message and the closing words: one message that still says what matters (MG4, MW1)", () => {
  /** What a tool sends the person itself in a turn (a file, a page), noted as its turn's answer. */
  async function toolSends(
    person: Person,
    t: TurnAttributes,
    sent: { readonly words: string; readonly file: string }
  ) {
    await sendOwed({
      conversationId: person.conversationId,
      conversation: t.conversation,
      market: "us",
      subjectHash: t.subjectHash,
      key: `${t.turnKey}:file:own`,
      body: sent.words,
      // A file goes as one message, its words its caption.
      bubbles: [],
      file: {
        name: sent.file,
        mediaType: "text/csv",
        bytes: new TextEncoder().encode("from,subject,date\n"),
        caption: sent.words,
      },
    });
    await noteOwnMessage(t.turnKey, "a tool", {
      as: "sent",
      text: `${sent.words}\n${sent.file}`,
    });
  }

  /** An inbox card a tool shows as its turn's answer, held for the closing words (MW1). */
  async function toolShowsCard(
    person: Person,
    t: TurnAttributes,
    heading: { readonly who: string; readonly subject: string }
  ) {
    const row = await createWorkCard({
      kind: "inbox",
      userId: person.userId,
      scopeUserId: person.userId,
      workspaceId: `workspace-${person.userId}`,
      conversationId: person.conversationId,
      market: "us",
      subjectHash: t.subjectHash,
      provider: "google",
      card: (tag) => ({
        tag,
        provider: "google",
        since: Date.now() - 86_400_000,
        read: 30,
        notRead: 0,
        counts: {
          more: 0,
          newsletter: 13,
          notification: 12,
          linkedin: 0,
          receipt: 1,
          deck: 0,
          fyi: 0,
          unsorted: 1,
        },
        rows: [
          {
            threadId: "thread-1",
            messageIds: ["mail-1"],
            who: heading.who,
            subject: heading.subject,
            why: "asks for a reply",
            flagged: false,
            maybe: false,
            state: "open",
          },
        ],
      }),
    });
    return showWorkCard(row.id, row.conversationId, row.tag, {
      answers: { turnKey: t.turnKey, tool: "inbox-triage" },
    });
  }

  it.each([
    [
      "telegram",
      "check unread emails",
      { who: "Ines Calloway", subject: "Quarterly figures" },
      "25 unread: 12 from people, 8 newsletters, 1 receipt and 4 alerts. Ines Calloway's figures look like the one to open first.",
    ],
    [
      "imessage",
      "what needs me today, and is my calendar free at 4",
      { who: "Tomas Reyes", subject: "Lease renewal" },
      "I couldn't read your calendar just now, so I can't say whether 4 is free.",
    ],
    [
      "telegram",
      "मेरे ईमेल में क्या ज़रूरी है?",
      { who: "Asha Menon", subject: "किराया" },
      "एक मेल को आपके जवाब की ज़रूरत है, और कल का कोई मेल नहीं पढ़ा जा सका।",
    ],
    [
      "whatsapp",
      "anything urgent in my inbox?",
      { who: "Priya Nandakumar", subject: "Contract draft" },
      "Want me to draft a reply to the contract one?",
    ],
  ] as const)(
    "on %s, the held card goes with the closing words leading it, as one message (%s)",
    async (channel, ask, heading, closing) => {
      const { person, counted } = await onChannel(channel);
      const t = await aTurn(person, ask);
      counted.from("ask");
      await expect(toolShowsCard(person, t, heading)).resolves.toBe("held");
      // Nothing has gone yet: the card waits for the words.
      expect(counted.perMessage()).toEqual({ ask: 0 });
      await deliverText(t, { partId: "p", phase: "reply", text: closing });
      await settled(t, { workRan: true });
      expect(counted.perMessage()).toEqual({ ask: 1 });
      const [message] = counted.arrived;
      expect(message?.words.startsWith(closing)).toBe(true);
      expect(message?.words).toContain(heading.who);
    }
  );

  it("a held card with no words to lead it goes alone as the turn settles, and the turn counts answered", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "what needs me today");
    counted.from("ask");
    await toolShowsCard(person, t, {
      who: "Ola Brennan",
      subject: "Invoice question",
    });
    await settled(t, { workRan: true });
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.words).toContain("Ola Brennan");
  });

  it("two cards in one turn: the first goes alone, the second carries the words", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "what needs me, and the other inbox too");
    counted.from("ask");
    await toolShowsCard(person, t, { who: "Lin Ward", subject: "First card" });
    await toolShowsCard(person, t, { who: "Kai Moss", subject: "Second card" });
    const closing = "The second inbox has one thread from Kai Moss.";
    await deliverText(t, { partId: "p", phase: "reply", text: closing });
    await settled(t, { workRan: true });
    expect(counted.arrived.map(({ words }) => words)).toEqual([
      expect.stringContaining("Lin Ward"),
      expect.stringMatching(/^The second inbox[\s\S]*Kai Moss: /u),
    ]);
  });

  it("after a sent file, words its caption holds, shown by code, are not sent again", async () => {
    const { person, counted } = await onChannel("imessage");
    const t = await aTurn(person, "csv of everyone who emailed me this week");
    counted.from("ask");
    await toolSends(person, t, {
      words: "Who emailed you this week, by sender and date.",
      file: "senders.csv",
    });
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "Who emailed you this week, by sender and date.",
    });
    await settled(t, { workRan: true });
    expect(counted.perMessage()).toEqual({ ask: 1 });
  });

  it("after a sent file, words a clear reading finds add nothing are not a second message", async () => {
    state.decide = reads(0.05);
    try {
      const { person, counted } = await onChannel("telegram");
      const t = await aTurn(person, "turn this into a pdf");
      counted.from("ask");
      await toolSends(person, t, { words: "Your PDF", file: "notes.pdf" });
      await deliverText(t, {
        partId: "p",
        phase: "reply",
        text: "Here's the PDF you asked for.",
      });
      await settled(t, { workRan: true });
      expect(counted.perMessage()).toEqual({ ask: 1 });
    } finally {
      state.decide = undefined;
    }
  });

  it.each([
    ["a caveat the reading finds", reads(0.9)],
    ["no reading at all", undefined],
  ] as const)(
    "after a sent file, a caveat about what they asked is never dropped (%s)",
    async (_case, decide) => {
      state.decide = decide;
      try {
        const { person, counted } = await onChannel("imessage");
        const t = await aTurn(
          person,
          "fill in this form, my passport number too"
        );
        counted.from("ask");
        await toolSends(person, t, {
          words: "Filled 6 fields from your saved details.",
          file: "form.pdf",
        });
        const caveat =
          "Your passport number isn't saved with me, so that field is blank.";
        await deliverText(t, { partId: "p", phase: "reply", text: caveat });
        await settled(t, { workRan: true });
        expect(counted.arrived.map(({ words }) => words)).toContain(caveat);
      } finally {
        state.decide = undefined;
      }
    }
  );

  it("with no tool message noted, the model's words are the turn's one message, as before", async () => {
    const { person, counted } = await onChannel("imessage");
    const t = await aTurn(person, "how many unread do I have");
    counted.from("ask");
    const answer =
      "25 unread: 12 from people, 8 newsletters, 1 receipt, 4 alerts.";
    await deliverText(t, { partId: "p", phase: "reply", text: answer });
    await settled(t, { workRan: true });
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.words).toBe(answer);
  });

  it("where one reply is off, the card goes at once and the closing words after it, as before", async () => {
    state.oneReplyOn = false;
    try {
      const { person, counted } = await onChannel("telegram");
      const t = await aTurn(person, "check my inbox");
      counted.from("ask");
      await expect(
        toolShowsCard(person, t, { who: "Rui Costa", subject: "Accounts" })
      ).resolves.toBe("plain");
      const closing = "One thread needs you, from your accountant.";
      await deliverText(t, { partId: "p", phase: "reply", text: closing });
      await settled(t, { workRan: true });
      expect(counted.arrived.at(-1)?.words).toContain(closing);
      expect(counted.perMessage()).toEqual({ ask: 2 });
    } finally {
      state.oneReplyOn = undefined;
    }
  });
});

/**
 * A reminder's line, as `toldBack` sends it (its own key under the turn, its row reserved first,
 * held to ride where one reply holds), and the turn's answer: one message, the line first (S13,
 * JM3). Made-up reminders, in three languages.
 */
describe("a reminder set in a turn and the turn's answer are one message (S13, JM3)", () => {
  async function toldInTurn(t: TurnAttributes, line: string) {
    const key = `${t.turnKey}:reply:set-${crypto.randomUUID()}`;
    const reserved = await reserveOutboundMessage(database, {
      conversationId: t.conversationId,
      channel: t.conversation.channel,
      idempotencyKey: key,
      turnKey: t.turnKey,
      body: line,
    });
    if (reserved === undefined) throw new Error("Reserved before.");
    return sendOwed({
      conversationId: t.conversationId,
      conversation: t.conversation,
      market: t.market,
      subjectHash: t.subjectHash,
      turnKey: t.turnKey,
      key,
      reserved,
      body: line,
      bubbles: [line],
      ride: "turn",
    });
  }

  it.each([
    {
      channel: "telegram" as const,
      ask: "remind me at 8 to water the plants, and is the pharmacy open late?",
      line: '⏰ Done, set for Tue 24 Nov, 8:00 pm: "Water the plants."',
      reply: "The pharmacy on King St is open until 10 tonight.",
    },
    {
      channel: "imessage" as const,
      ask: "kal subah 7 baje yaad dilana dawai leni hai, aur aaj kitni garmi hai?",
      line: '⏰ Ho gaya, Wed 25 Nov ko subah 7:00 baje ke liye set hai: "Dawai leni hai."',
      reply: "Aaj 34 degree tak jayega, dopahar mein dhoop tez rahegi.",
    },
    {
      channel: "telegram" as const,
      ask: "recuérdame el viernes llamar a mamá, ¿y cuántos días faltan para Navidad?",
      line: '⏰ Listo, programado para el vie 27 nov, 6:00 pm: "Llamar a mamá."',
      reply: "Faltan 32 días para Navidad.",
    },
  ])(
    "on $channel: the line rides ahead of the answer, as one message",
    async ({ channel, ask, line, reply }) => {
      const { person, counted } = await onChannel(channel);
      const t = await aTurn(person, ask);
      counted.from("ask");
      expect(await toldInTurn(t, line)).toBe("deferred");
      // Nothing has gone yet: the line waits for the answer.
      expect(counted.arrived).toHaveLength(0);
      await deliverText(t, { partId: "p", phase: "reply", text: reply });
      await settled(t);
      expect(counted.perMessage()).toEqual({ ask: 1 });
      expect(counted.arrived[0]?.words).toBe(`${line}\n\n${reply}`);
      // Its row is sent under its own key, so a "that" next names this reminder (O5, OG9).
      const rows = await rowsLike(t.conversationId, `${t.turnKey}:reply:set-`);
      expect(rows.map(({ status }) => status)).toEqual(["sent"]);
    }
  );

  it("where the model adds nothing, the line goes alone as the turn settles, never dropped", async () => {
    const { person, counted } = await onChannel("telegram");
    const t = await aTurn(person, "remind me at 6 to call the plumber");
    counted.from("ask");
    await toldInTurn(
      t,
      '⏰ Done, set for Tue 24 Nov, 6:00 pm: "Call the plumber."'
    );
    await settled(t);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.words).toContain("Call the plumber.");
  });
});

/** What follows the held lines in one message: the answer, its bubbles joined (ONR4). */
function answerAfter(words: string | undefined, lines: readonly string[]) {
  const head = lines.map((line) => `${line}\n\n`).join("");
  expect(words?.startsWith(head)).toBe(true);
  return (words ?? "").slice(head.length).replaceAll("\n\n", " ");
}

/**
 * One "connected" line for an account, the newest replacing any still held (decision SXSY4-2). The
 * acceptance run 15 (2026-11-26): two codes for one Google account, each line held to ride its
 * turn's answer (MZ2), and the answer carried both, "Done, your Google account is connected."
 * printed twice with two lists. Its own words, as `sayOutOfBand` holds a code's line: its key under
 * the code's turn, no turn of its own.
 */
describe("one connected line for an account, the newest replacing any held (SXSY4-2)", () => {
  const first =
    "Done, your Google account is connected. I can read your calendar, look up your contacts and read your email when you ask now.";
  const second =
    "Done, your Google account is connected. I can read your calendar, look up your contacts, read the Docs, Sheets and Slides I made for you or you open with me, save files I make for you as Docs, Sheets and Slides, and add to them what you've approved and read your email when you ask now.";
  const answer =
    "Your primary calendar has no events for the rest of the week. Friday 27 November, 2:00-3:00 pm is free for a call. Your investor call at 9:30 am Friday isn't on that calendar.";

  /** A code's "connected" line, held to ride the turn the code runs, as the code step holds it. */
  const connectedLine = (t: TurnAttributes, line: string, account = "google") =>
    sendOwed({
      ride: "turn",
      replaces: `connected:${account}`,
      conversationId: t.conversationId,
      conversation: t.conversation,
      market: t.market,
      subjectHash: t.subjectHash,
      key: `${t.turnKey}:code`,
      body: line,
      bubbles: [line],
      retryFailed: true,
    });

  it("carries only the newest of two held for one account, and the older is never sent", async () => {
    const { person, counted } = await onChannel("telegram");
    const firstCode = await aTurn(person, "/start LINK-062530");
    counted.from("ask");
    expect(await connectedLine(firstCode, first)).toBe("deferred");
    const secondCode = await aTurn(person, "/start LINK-417208");
    expect(await connectedLine(secondCode, second)).toBe("deferred");
    await deliverText(secondCode, {
      partId: "p",
      phase: "reply",
      text: answer,
    });
    await settled(secondCode);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(answerAfter(counted.arrived[0]?.words, [second])).toBe(answer);
    const said = counted.arrived.map(({ words }) => words).join("\n");
    expect(said.split("Done, your Google account is connected.")).toHaveLength(
      2
    );
    expect(
      (await rowsLike(person.conversationId, `${firstCode.turnKey}:code`)).map(
        ({ status }) => status
      )
    ).toEqual(["suppressed"]);
    // The older line goes nowhere later either: nothing is left to ride.
    await settled(firstCode);
    expect(counted.perMessage()).toEqual({ ask: 1 });
  });

  it("keeps one line for each account: another account's line still rides", async () => {
    const { person, counted } = await onChannel("telegram");
    const google = await aTurn(person, "/start LINK-062530");
    counted.from("ask");
    await connectedLine(google, first);
    const outlook = "Done, your Outlook account is connected.";
    const microsoft = await aTurn(person, "/start LINK-551204");
    await connectedLine(microsoft, outlook, "microsoft");
    await deliverText(microsoft, { partId: "p", phase: "reply", text: answer });
    await settled(microsoft);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(answerAfter(counted.arrived[0]?.words, [first, outlook])).toBe(
      answer
    );
  });
});

describe("a channel that charges per message, at one send a turn", () => {
  it("folds a status line, an early first bubble, a hand-back and the reply into one message", async () => {
    windowOpen = true;
    const { person, log } = await onChannel("whatsapp");
    const t = await aTurn(
      person,
      "summarise the doc, and any luck with cafes?"
    );
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "Reading it now.",
    });
    const [first = "", ...rest] = leaseText.split(/(?<=[.!?] )/u);
    beginWriting(t, "p", first);
    // The job finishes while the answer is being written.
    await expect(resultFor(person)).resolves.toEqual({ outcome: "deferred" });
    for (const piece of rest) keepWriting(t, "p", piece);
    const left = await restOfPart(t, "p", leaseText);
    // Nothing went early: the answer is still whole.
    expect(left.early).toBe(false);
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: left.text,
      spent: left.spent,
    });
    await settled(t);
    expect(log).toHaveLength(1);
    const [message] = log;
    // The hand-back was ready first, so it reads first; then the whole answer.
    expect(message?.words.startsWith(handBack)).toBe(true);
    expect(message?.words).toContain("It is a lease for 12 months from March");
    expect(message?.words).toContain("Pets are allowed with written consent.");
    expect(message?.words).not.toContain("Reading it now.");
    // Its row says it went, as one with the answer.
    const results = await rowsLike(person.conversationId, "proactive:result:");
    expect(results.map(({ status }) => status)).toEqual(["sent"]);
    expect(budgetCounts("channel_budget", "hold")).toBeGreaterThanOrEqual(1);
    expect(budgetCounts("channel_budget", "sent")).toBeGreaterThanOrEqual(1);
  });

  it("keeps an approval ask whole, with its buttons, and folds the rest into the answer", async () => {
    windowOpen = true;
    const { person, log } = await onChannel("whatsapp");
    const t = await aTurn(person, "book the table, and the cafes?");
    await deliverText(t, {
      partId: "n",
      phase: "narration",
      text: "Checking the booking page.",
    });
    await resultFor(person);
    await askInThread(t, approval("ask-wa"));
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "Booked for 7pm.",
    });
    await settled(t);
    // The ask as it was written, its own message with its two choices, and one answer after it.
    expect(log).toEqual([
      say(`${askWords}\n\nBook it / Not now`),
      say(`${handBack}\n\nBooked for 7pm.`),
    ]);
  });

  it("sends a hand-back on its own when the turn has no answer to carry it", async () => {
    windowOpen = true;
    const { person, log } = await onChannel("whatsapp");
    const t = await aTurn(person, "fyi my flight is QF1");
    await resultFor(person);
    expect(log).toEqual([]);
    await settled(t, { onlyNoted: true });
    expect(log).toEqual([say(handBack)]);
  });

  it("answers two messages of one turn in one message, in the order asked", async () => {
    windowOpen = true;
    const { person, log } = await onChannel("whatsapp");
    const t = await aTurn(person, "what time is it in Tokyo? also, any mail?");
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "[[to:1]] It's 9pm in Tokyo.\n[[to:2]] No new mail since this morning.",
    });
    await settled(t);
    expect(log).toHaveLength(1);
    expect(log[0]?.words).toMatch(/9pm in Tokyo[\s\S]*No new mail/u);
  });
});

/**
 * A line that comes due in a turn's last moments (SXR37). It reads the turn open and so is held to
 * ride with that turn's answer (RBC3); the turn's answer has gone, and the turn ends and sends what
 * rode, before the hold is written. On v0.33.19's gate the poll's result then waited two minutes,
 * and went inside the next answer, to something else (`e2e-groups` GR-10 and OC-03).
 */
describe("a line held as its turn ends goes at once (SXR37)", () => {
  const asked = "Asked Family. I'll tell you at 8.";

  it("held after the turn it read open had ended and sent what rode, it goes on its own then, not later or inside the next answer", async () => {
    const { person, log } = await onChannel("telegram");
    const t = await aTurn(person, "ask the family what they want for dinner");
    await deliverText(t, { partId: "p", phase: "reply", text: asked });
    expect(log).toEqual([say(asked)]);
    // It reads the turn open; the turn then ends, and sends what rode, before it holds itself.
    state.onLedger = () => settled(t).then(() => undefined);
    await resultFor(person);
    expect(state.onLedger).toBeUndefined();
    expect(log).toEqual([say(asked), say(handBack)]);
    const results = await rowsLike(person.conversationId, "proactive:result:");
    expect(results.map(({ status }) => status)).toEqual(["sent"]);
    // The next answer is its own words alone.
    const next = await aTurn(person, "what's the time in Tokyo?");
    await deliverText(next, {
      partId: "p",
      phase: "reply",
      text: "It's 9pm in Tokyo.",
    });
    await settled(next);
    expect(log).toEqual([say(asked), say(handBack), say("It's 9pm in Tokyo.")]);
  });

  it("a crisis pause written as that turn ended still holds it, for the resend to wait out", async () => {
    const { person, log } = await onChannel("telegram");
    const t = await aTurn(person, "ask the family what they want for dinner");
    await deliverText(t, { partId: "p", phase: "reply", text: asked });
    // A crisis turn's end sends nothing that rode (RBC5), and its pause is written as it ends.
    state.onLedger = async () => {
      await settled({ ...t, crisis: true });
      await database
        .update(conversations)
        .set({ crisisUntil: new Date(Date.now() + 60 * 60_000) })
        .where(eq(conversations.id, person.conversationId));
    };
    await expect(resultFor(person)).resolves.toEqual({ outcome: "deferred" });
    expect(log).toEqual([say(asked)]);
    const results = await rowsLike(person.conversationId, "proactive:result:");
    expect(results.map(({ status }) => status)).toEqual(["deferred"]);
    expect(rideOf(results[0]?.deferred)).toBe("turn");
  });

  it("held while its turn is still open, it waits for that turn's end and goes then, as before", async () => {
    const { person, log } = await onChannel("telegram");
    const t = await aTurn(person, "ask the family what they want for dinner");
    await deliverText(t, { partId: "p", phase: "reply", text: asked });
    await expect(resultFor(person)).resolves.toEqual({ outcome: "deferred" });
    expect(log).toEqual([say(asked)]);
    await settled(t);
    expect(log).toEqual([say(asked), say(handBack)]);
  });
});

describe("outside the channel's service window", () => {
  it("holds a reminder, counts it, keeps it through the sweep, and says it with the next reply", async () => {
    const { person, log } = await onChannel("whatsapp");
    windowOpen = false;
    const holds = budgetCounts("window", "hold");
    const outcome = await reachPerson({
      kind: "reminder",
      conversationId: person.conversationId,
      key: `reminder:${crypto.randomUUID()}`,
      text: "Reminder: call the dentist.",
      askedForThisTime: true,
      requestedAt: Date.now() - 3_600_000,
    });
    expect(outcome).toEqual({ outcome: "deferred" });
    expect(log).toEqual([]);
    const held = await rowsLike(person.conversationId, "proactive:reminder:");
    expect(held.map(({ status }) => status)).toEqual(["deferred"]);
    expect(rideOf(held[0]?.deferred)).toBe("window");
    expect(budgetCounts("window", "hold")).toBe(holds + 1);

    // A week on the window is still shut: the sweep looks, holds it again, and sends nothing.
    vi.setSystemTime(Date.now() + sendBudget.windowRideMs + 60_000);
    await resendDueMessages(Date.now());
    expect(log).toEqual([]);
    expect(
      (await rowsLike(person.conversationId, "proactive:reminder:")).map(
        ({ status }) => status
      )
    ).toEqual(["deferred"]);

    // They write, the window opens, and the reminder goes with the answer, as one message.
    windowOpen = true;
    const t = await aTurn(person, "morning! what's the weather?");
    await deliverText(t, {
      partId: "p",
      phase: "reply",
      text: "Sunny, 24 degrees.",
    });
    await settled(t);
    expect(log).toEqual([
      say("Reminder: call the dentist.\n\nSunny, 24 degrees."),
    ]);
    expect(
      (await rowsLike(person.conversationId, "proactive:reminder:")).map(
        ({ status }) => status
      )
    ).toEqual(["sent"]);
  });

  it("holds a job's result for the window too, and never drops it", async () => {
    const { person, log } = await onChannel("whatsapp");
    windowOpen = false;
    await expect(
      resultFor(person, "Your refund of A$42 has been approved.")
    ).resolves.toEqual({
      outcome: "deferred",
    });
    expect(log).toEqual([]);
    windowOpen = true;
    const t = await aTurn(person, "hi");
    await settled(t, { onlyNoted: true });
    expect(log).toEqual([say("Your refund of A$42 has been approved.")]);
  });
});

/**
 * A second look's message goes now or not at all (SLK27): it never waits in outbound, so a stop or a
 * forget its sender honours meanwhile always wins. A held line rides with their next message and a
 * provider's wait keeps it to go later, whatever happened since; this one is held before anything
 * is written, or refused with its row taken back, and its sender tries again on its own schedule.
 */
describe("what goes now or not at all never waits in outbound (SLK27)", () => {
  const lookText =
    "One correction on your Delhi flight. You collect your bag at the first Indian airport.\nhttps://airline.example/bags";
  const aLook = (person: Person, key: string) =>
    reachPerson({
      kind: "second_look",
      conversationId: person.conversationId,
      key,
      text: lookText,
      askedForThisTime: false,
      whole: true,
      nowOrNot: true,
    });

  it("into a shut window it is held with nothing written, and never rides with their next reply", async () => {
    const { person, log } = await onChannel("whatsapp");
    windowOpen = false;
    try {
      const key = `second-look:${crypto.randomUUID()}`;
      const outcome = await aLook(person, key);
      expect(outcome).toMatchObject({ action: "hold" });
      expect(log).toEqual([]);
      expect(
        await rowsLike(person.conversationId, "proactive:second-look:")
      ).toEqual([]);
      // They write, the window opens, and their answer carries nothing of it.
      windowOpen = true;
      const t = await aTurn(person, "morning! what's the weather?");
      await deliverText(t, {
        partId: "p",
        phase: "reply",
        text: "Sunny, 24 degrees.",
      });
      await settled(t);
      expect(log).toEqual([say("Sunny, 24 degrees.")]);
      expect(
        await rowsLike(person.conversationId, "proactive:second-look:")
      ).toEqual([]);
    } finally {
      windowOpen = true;
    }
  });

  it("a provider's wait refuses it and takes its row back, where a reminder is kept for then", async () => {
    const { person, log } = await onChannel("telegram");
    rateLimited = true;
    try {
      const key = `second-look:${crypto.randomUUID()}`;
      await expect(aLook(person, key)).resolves.toEqual({ outcome: "refused" });
      expect(log).toEqual([]);
      expect(
        await rowsLike(person.conversationId, "proactive:second-look:")
      ).toEqual([]);
      // What may wait is kept for the provider's time, as before.
      await expect(
        reachPerson({
          kind: "reminder",
          conversationId: person.conversationId,
          key: `reminder:${crypto.randomUUID()}`,
          text: "Reminder: call the dentist.",
          askedForThisTime: true,
          requestedAt: Date.now() - 3_600_000,
        })
      ).resolves.toEqual({ outcome: "deferred" });
      expect(
        (await rowsLike(person.conversationId, "proactive:reminder:")).map(
          ({ status }) => status
        )
      ).toEqual(["deferred"]);
      // Its sender's next try, once the wait is over, sends it once under the same key.
      rateLimited = false;
      await expect(aLook(person, key)).resolves.toEqual({ outcome: "sent" });
      expect(log.map(({ words }) => words)).toEqual([lookText]);
      expect(
        (await rowsLike(person.conversationId, "proactive:second-look:")).map(
          ({ status }) => status
        )
      ).toEqual(["sent"]);
    } finally {
      rateLimited = false;
    }
  });
});

/**
 * The verifier's attacks (RBV): with a budget of one, the same script on Telegram (no budget) and on
 * the channel that charges per message must leave a person holding the same required words. A
 * budget may fold what they read into fewer messages; it may never take anything away.
 */
const wordsOf = (log: readonly Sent[]) =>
  log.map(({ words }) => words).join("\n\n");

describe("a budget of one never drops what has to be said (RBV)", () => {
  // Telegram is the reference that states no budget, as it is where one reply is off (ONR1).
  beforeAll(() => {
    state.oneReplyOn = false;
  });
  afterAll(() => {
    state.oneReplyOn = undefined;
  });

  async function both(script: (person: Person) => Promise<void>) {
    windowOpen = true;
    const results: Record<"telegram" | "whatsapp", Sent[]> = {
      telegram: [],
      whatsapp: [],
    };
    for (const channel of ["telegram", "whatsapp"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One channel at a time, one fake each.
      const { person, log } = await onChannel(channel);
      // oxlint-disable-next-line eslint/no-await-in-loop -- The same script on each.
      await script(person);
      results[channel] = log;
    }
    return results;
  }

  it("says the first turn's disclosure, as Telegram does", async () => {
    const { telegram, whatsapp } = await both(async (person) => {
      await database
        .update(channelIdentities)
        .set({ disclosedAt: null })
        .where(
          eq(
            channelIdentities.externalId,
            person.thread.replace(/^thread-/u, "")
          )
        );
      const t = await aTurn(person, "hi, what can you do?");
      await deliverText(t, {
        partId: "n",
        phase: "narration",
        text: "One moment.",
      });
      await deliverText(t, {
        partId: "p",
        phase: "reply",
        text: "I can help with your calendar, mail and errands.",
      });
      await settled(t);
    });
    expect(wordsOf(whatsapp)).toContain(
      "I can help with your calendar, mail and errands."
    );
    // Every line Telegram carried but the status line (which a budget may drop) reaches them.
    for (const line of wordsOf(telegram)
      .split("\n")
      .filter((text) => text.trim() !== "" && text !== "One moment.")) {
      expect(wordsOf(whatsapp)).toContain(line);
    }
    expect(whatsapp.length).toBeLessThanOrEqual(telegram.length);
  });

  it("keeps a crisis turn's referral whole and alone, and still delivers what was held beside it", async () => {
    const referral =
      "I'm really glad you told me. Please call or text 988 now, any time, day or night.";
    const { telegram, whatsapp } = await both(async (person) => {
      const t = {
        ...(await aTurn(person, "i can't do this anymore")),
        crisis: true,
      };
      await resultFor(person, "Your parcel was delivered at 2pm.");
      await deliverText(t, { partId: "p", phase: "reply", text: referral });
      await settled(t);
      // Held to ride, it goes on its own once its wait is up, never with the referral.
      vi.setSystemTime(Date.now() + sendBudget.rideMs + 60_000);
      await resendDueMessages(Date.now());
    });
    // The referral as Telegram says it (the composer's own edits included), alone in its message.
    const message = whatsapp.find(({ words }) => words.includes("988"));
    expect(message?.words).toBe(
      telegram.find(({ words }) => words.includes("988"))?.words
    );
    expect(wordsOf(whatsapp)).toContain("Your parcel was delivered at 2pm.");
    expect(wordsOf(telegram)).toContain("Your parcel was delivered at 2pm.");
    expect(
      whatsapp.filter(({ words }) => words.includes("parcel"))
    ).toHaveLength(1);
  });

  it("splits a reply past the channel's size by size and loses none of it", async () => {
    const sentences = Array.from(
      { length: 70 },
      (_, n) =>
        `Point ${String(n + 1)} of the review says the clause on renewal needs a firm date and a named party.`
    );
    const long = sentences.join(" ");
    expect(long.length).toBeGreaterThan(4096);
    const { telegram, whatsapp } = await both(async (person) => {
      const t = await aTurn(person, "go through the whole contract");
      await resultFor(person, handBack);
      await deliverText(t, { partId: "p", phase: "reply", text: long });
      await settled(t);
      vi.setSystemTime(Date.now() + sendBudget.rideMs + 60_000);
      await resendDueMessages(Date.now());
    });
    // Whatever Telegram does with a reply this long (bubbles, or the rest as a file), the budget
    // does the same with it: the same messages and files, and the hand-back delivered once.
    const seen = (log: readonly Sent[]) =>
      log
        .filter(({ words }) => words !== handBack)
        .map(({ as, words }) => [as, words]);
    expect(
      seen(
        whatsapp.map((sent) => ({
          ...sent,
          words: sent.words.replace(`${handBack}\n\n`, ""),
        }))
      )
    ).toEqual(seen(telegram));
    expect(
      whatsapp.filter(({ words }) => words.includes(handBack))
    ).toHaveLength(1);
  });

  it("sends no picture into a shut window, where it would be refused and lost, and holds the words", async () => {
    const { person, log } = await onChannel("whatsapp");
    windowOpen = false;
    let pictures = 0;
    const outcome = await deliverWorkResult({
      conversationId: person.conversationId,
      key: `result:${crypto.randomUUID()}`,
      text: "Three lamps under A$80: the Arc, the Dome and the Reed.",
      requestedAt: Date.now() - 60_000,
      beforeText: async () => {
        pictures += 1;
        await current?.sendFile(
          { channel: person.channel, conversationId: person.thread },
          { name: "card.png" }
        );
      },
    });
    expect(outcome).toEqual({ outcome: "deferred" });
    expect(pictures).toBe(0);
    expect(log).toEqual([]);
    const held = await rowsLike(person.conversationId, "proactive:result:");
    expect(held.map(({ status }) => status)).toEqual(["deferred"]);
  });

  it("sends no picture into a shut window on a retake either, and holds its words (RBC6, r36)", async () => {
    const { person, log } = await onChannel("whatsapp");
    const key = `result:${crypto.randomUUID()}`;
    const text = "Two lamps under A$80: the Arc and the Reed.";
    // A first try that failed, left for a retake (RW1).
    const id = await reserveOutboundMessage(database, {
      conversationId: person.conversationId,
      channel: person.channel,
      idempotencyKey: `proactive:${key}`,
      body: text,
    });
    if (id === undefined) throw new Error("The first try's row was not kept.");
    await database
      .update(conversationMessages)
      .set({ status: "failed" })
      .where(eq(conversationMessages.id, id));
    windowOpen = false;
    let pictures = 0;
    const outcome = await deliverWorkResult({
      conversationId: person.conversationId,
      key,
      text,
      requestedAt: Date.now() - 60_000,
      retakes: true,
      retake: { id, resend: true },
      beforeText: async () => {
        pictures += 1;
        await current?.sendFile(
          { channel: person.channel, conversationId: person.thread },
          { name: "card.png" }
        );
      },
    });
    expect(pictures).toBe(0);
    expect(log).toEqual([]);
    expect(outcome).toEqual({ outcome: "deferred" });
  });

  it("delivers a line held for the window once, though the sweep comes round after the reply took it", async () => {
    const { person, log } = await onChannel("whatsapp");
    windowOpen = false;
    await reachPerson({
      kind: "reminder",
      conversationId: person.conversationId,
      key: `reminder:${crypto.randomUUID()}`,
      text: "Reminder: renew the parking permit.",
      askedForThisTime: true,
      requestedAt: Date.now() - 3_600_000,
    });
    windowOpen = true;
    const t = await aTurn(person, "morning");
    await deliverText(t, { partId: "p", phase: "reply", text: "Morning!" });
    await settled(t);
    for (const later of [sendBudget.rideMs, sendBudget.windowRideMs]) {
      vi.setSystemTime(Date.now() + later + 60_000);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each sweep after the last.
      await resendDueMessages(Date.now());
    }
    expect(
      log.filter(({ words }) => words.includes("parking permit"))
    ).toHaveLength(1);
    const held = await rowsLike(person.conversationId, "proactive:reminder:");
    expect(held.map(({ status }) => status)).toEqual(["sent"]);
  });
});

describe("a watch's line asks once more, right before the channel, that its row is still sending (core-fix, L2)", () => {
  /** A watch's line reserved, then what happens to its row before the channel is asked. */
  async function watchLine(suppressed: boolean) {
    const { person, log } = await onChannel("telegram");
    const key = `proactive:errand:${crypto.randomUUID()}`;
    const body = "IndiGo's desk answered: bags go through to Sydney.";
    const reserved = await reserveOutboundMessage(database, {
      conversationId: person.conversationId,
      channel: "telegram",
      idempotencyKey: key,
      body,
    });
    if (reserved === undefined) throw new Error("Reserved before.");
    // Their stop lands between the reservation and the send: it drops the row (I5).
    if (suppressed) {
      await database
        .update(conversationMessages)
        .set({ status: "suppressed" })
        .where(eq(conversationMessages.id, reserved));
    }
    const sent = await sendOwed({
      conversationId: person.conversationId,
      conversation: { channel: "telegram", conversationId: person.thread },
      market: "us",
      subjectHash: "f".repeat(16),
      key,
      reserved,
      body,
      bubbles: [body],
      whileSending: true,
    });
    return { sent, log, rows: await rowsLike(person.conversationId, key) };
  }

  it("a stop's drop wins: nothing reaches the channel, and the row stays dropped", async () => {
    const { sent, log, rows } = await watchLine(true);
    expect(sent).toBe("refused");
    expect(log).toEqual([]);
    expect(rows.map(({ status }) => status)).toEqual(["suppressed"]);
  });

  it("a row still sending goes as it always did", async () => {
    const { sent, log, rows } = await watchLine(false);
    expect(sent).toBe("landed");
    expect(log).toHaveLength(1);
    expect(rows.map(({ status }) => status)).toEqual(["sent"]);
  });
});

/** Long enough for the "On it" line's wait, its reads and its send, with room under load. */
const settleFor = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The "On it" line (the founder's amendment of 2026-11-27 to one reply per message, decisions
 * SXS2-S2-8 and SXS2-S2-13), on real SQL and the real senders: one short fixed line of ours past the
 * line's wait, once, on the turn's one status key, and never where anything of the turn's own is on
 * its way to them or reached them, or the model has begun the answer's words. Its own row is
 * reserved before it is read again whether it is owed, so an answer reserved between the first
 * look and the send takes it back (the S2 cold check found it could go seconds before the answer,
 * or after it, promising what was already sent).
 */
/** A start reaction the channel refused (OWN6). */
function refusedReaction(): Promise<never> {
  return Promise.reject(new Error("The reaction was refused."));
}

describe("the On it line for work past its wait, where one reply holds", () => {
  // Any line of the set: which one a turn draws turns on its key and on what went before (OIR1).
  const onItWords: ReadonlySet<string> = new Set(plane.copy.onIt);
  beforeAll(() => {
    state.oneReplyOn = true;
    state.onItAfterMs = 40;
  });
  afterAll(() => {
    state.oneReplyOn = undefined;
    state.onItAfterMs = undefined;
    state.afterJobsRead = undefined;
  });

  const onItLines = (log: readonly Sent[]) =>
    log.filter(({ words }) => onItWords.has(words));
  /** The answer's own row, reserved as the reply's sender reserves one before it sends. */
  const answerReserved = (
    person: Person,
    turn: TurnAttributes,
    status?: "sending" | "suppressed"
  ) =>
    reserveOutboundMessage(database, {
      conversationId: person.conversationId,
      channel: person.channel,
      idempotencyKey: `${turn.turnKey}:reply:p:0`,
      turnKey: turn.turnKey,
      body: "Found three flights; the cheapest leaves at 7:40.",
      status,
    });

  it("goes once on a turn still at work with nothing of ours said, and is counted", async () => {
    const { person, log } = await onChannel("telegram");
    const turn = await aTurn(person, "find me the cheapest flight to goa");
    const countedBefore = metrics.filter(
      ({ name }) => name === "turn.on_it"
    ).length;
    // Armed twice, as a turn and a retry of it could arm it: said once, on the one status key.
    stillWorkingLater(turn);
    stillWorkingLater(turn);
    await settleFor(600);
    expect(onItLines(log)).toHaveLength(1);
    expect(log).toHaveLength(1);
    expect(
      metrics.filter(({ name }) => name === "turn.on_it").length - countedBefore
    ).toBe(1);
  });

  // The founder, 2026-12-06: the same words every time is a bad experience. Ten long turns in one
  // conversation: each line from the set, never the one before, and none again until the rest have
  // gone; another conversation's history moves nothing here (OIR1 to OIR3).
  it("rotates through its set across ten turns of one conversation, and keeps conversations apart", async () => {
    // The channel's fake is one at a time, so the other conversation goes first, on its own.
    const other = await onChannel("telegram");
    const otherTurn = await aTurn(other.person, "find a quiet cafe near work");
    stillWorkingLater(otherTurn);
    await settleFor(600);
    expect(onItLines(other.log)).toHaveLength(1);
    const { person, log } = await onChannel("telegram");
    const keys: string[] = [];
    for (let at = 0; at < 10; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each turn reads the lines before it.
      const turn = await aTurn(person, `find me flight option ${String(at)}`);
      keys.push(turn.turnKey);
      stillWorkingLater(turn);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Its line goes before the next turn.
      await settleFor(600);
      expect(onItLines(log)).toHaveLength(at + 1);
    }
    const said = onItLines(log).map(({ words }) => words);
    expect(said.every((words) => onItWords.has(words))).toBe(true);
    expect(new Set(said).size).toBe(said.length);
    // The first draw of this conversation is the one an empty history gives, whatever the other
    // conversation said before it.
    expect(said[0]).toBe(
      pickOnItLine({
        lines: plane.copy.onIt,
        turnKey: keys[0] ?? "",
        saidNewestFirst: [],
      }).line
    );
  });

  it("does not go where the answer is reserved, being sent or held for a provider's wait", async () => {
    const { person, log } = await onChannel("telegram");
    const sending = await aTurn(person, "compare the two leases");
    await answerReserved(person, sending);
    stillWorkingLater(sending);
    const held = await aTurn(person, "and the third one too");
    const heldRow = await answerReserved(person, held);
    if (heldRow === undefined) throw new Error("No row was reserved.");
    await database
      .update(conversationMessages)
      .set({ status: "deferred" })
      .where(eq(conversationMessages.id, heldRow));
    stillWorkingLater(held);
    await settleFor(600);
    expect(onItLines(log)).toEqual([]);
  });

  it("does not go once the model has begun the answer's words", async () => {
    const { person, log } = await onChannel("telegram");
    const turn = await aTurn(person, "plan the offsite budget");
    await recordTurnProgress(database, turn.turnKey, {
      stages: { eve_first_text: Date.now() },
    });
    stillWorkingLater(turn);
    await settleFor(600);
    expect(onItLines(log)).toEqual([]);
  });

  it("takes its row back where the answer is reserved between its first look and its send", async () => {
    const { person, log } = await onChannel("telegram");
    const turn = await aTurn(person, "summarise the agreement and the po");
    let reservedOnce = false;
    state.afterJobsRead = async () => {
      if (reservedOnce) return;
      reservedOnce = true;
      await answerReserved(person, turn);
    };
    try {
      stillWorkingLater(turn);
      await settleFor(600);
    } finally {
      state.afterJobsRead = undefined;
    }
    expect(reservedOnce).toBe(true);
    expect(onItLines(log)).toEqual([]);
    // The status key is free again, and nothing of the line is left waiting to go.
    expect(
      await rowsLike(person.conversationId, `${turn.turnKey}:status`)
    ).toEqual([]);
  });

  // OWN6's regression (the judge's sixth graft): a job's start reaction that the channel refused is
  // no message of ours, so the On it line still goes past its wait while the job runs.
  it("goes past its wait where the job's start reaction was refused", async () => {
    const { person, log } = await onChannel("telegram");
    const turn = await aTurn(person, "who have I not written to in a while");
    const channel = current;
    if (channel === undefined) throw new Error("No channel.");
    current = {
      ...channel,
      acknowledge: refusedReaction,
    };
    try {
      await expect(startMarkedByReaction(turn)).resolves.toBe(true);
      stillWorkingLater(turn);
      await settleFor(600);
    } finally {
      current = channel;
    }
    expect(onItLines(log)).toHaveLength(1);
    expect(log).toHaveLength(1);
  });

  /** A job of the turn's, root and one part, still running. */
  async function aJobOf(person: Person, turn: TurnAttributes) {
    const rootId = randomUUID();
    const partId = randomUUID();
    const row = (id: string, parentId: string | null) => ({
      id,
      rootId,
      parentId,
      conversationId: person.conversationId,
      userId: person.userId,
      market: "us",
      channel: person.channel,
      subjectHash: turn.subjectHash,
      originTurnKey: turn.turnKey,
      kind: "browser",
      label: "the dentist's booking",
      request: "book the dentist for friday",
      assignment: "book the dentist for friday",
      status: "running" as const,
      grantedTools: [],
      readOnly: false,
      tainted: false,
      stepLimit: 20,
      deadlineAt: new Date(Date.now() + 60 * 60_000),
      budgetMicros: 1,
      traceId: "0".repeat(32),
      vouchedHosts: [],
    });
    await database
      .insert(backgroundTasks)
      .values([row(rootId, null), row(partId, rootId)]);
    return { rootId, partId };
  }

  /** The job's part hands them its browser: the link is offered under the hand-over's own key. */
  const handedOver = (person: Person, taskId: string) =>
    mintLiveHandoff(database, {
      userId: person.userId,
      workspaceId: `w-${person.userId}`,
      browserSessionId: `browser-${taskId}`,
      taskId,
      interactionId: `interaction-${taskId}`,
      conversationId: person.conversationId,
      channel: person.channel,
      market: "us",
      reason: "login",
      now: Date.now(),
      linkMs: 10 * 60_000,
    });

  // e2e-live's reconnect after 30 s offline (OWN210): the job waits on them in the live view, so
  // "I'll send it here when it's ready" was a promise to someone holding the browser. Before the
  // fix the line went past its wait here.
  it("does not go where a job of the turn has handed them its browser, and goes once that hand-over has ended", async () => {
    const { person, log } = await onChannel("telegram");
    const turn = await aTurn(person, "book the dentist for friday");
    const { partId } = await aJobOf(person, turn);
    const { id: handoff } = await handedOver(person, partId);
    stillWorkingLater(turn);
    await settleFor(600);
    expect(onItLines(log)).toEqual([]);
    // Handed back, the job runs on with nothing of ours said, so the line is owed again.
    await settleLiveHandoff(database, {
      id: handoff,
      to: "returned",
      now: Date.now(),
    });
    const next = await aTurn(person, "and the eye doctor on monday");
    const job = await aJobOf(person, next);
    const { id: ended } = await handedOver(person, job.rootId);
    await settleLiveHandoff(database, {
      id: ended,
      to: "returned",
      now: Date.now(),
    });
    stillWorkingLater(next);
    await settleFor(600);
    expect(onItLines(log)).toHaveLength(1);
  });

  // BW72 (e2e-browser's "held for their answer"): the turn that started a browser job said "On it"
  // 28 s after the job's question, under it, and their yes 3 minutes on answered nothing. A job of
  // the turn waiting on their answer has a message of its own out to them, as a hand-over does.
  it("does not go where a job of the turn waits on their answer, and goes for a job still running", async () => {
    const { person, log } = await onChannel("telegram");
    const turn = await aTurn(person, "book the table at book.example");
    const { partId } = await aJobOf(person, turn);
    await database
      .update(backgroundTasks)
      .set({ status: "waiting_approval" })
      .where(eq(backgroundTasks.id, partId));
    stillWorkingLater(turn);
    await settleFor(600);
    expect(onItLines(log)).toEqual([]);
    const running = await aTurn(person, "and a table at grill.example");
    await aJobOf(person, running);
    stillWorkingLater(running);
    await settleFor(600);
    expect(onItLines(log)).toHaveLength(1);
  });

  it("does not go where one reply does not hold, where the status line already says it", async () => {
    state.oneReplyOn = false;
    try {
      const { person, log } = await onChannel("telegram");
      const turn = await aTurn(person, "find a dentist open on sunday");
      stillWorkingLater(turn);
      await settleFor(600);
      expect(onItLines(log)).toEqual([]);
    } finally {
      state.oneReplyOn = true;
    }
  });
});
