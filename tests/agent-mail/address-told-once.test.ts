/**
 * Told their own address exactly once, on positive proof (am-proof, AMH19): the turn's context
 * carries a note while they have not been told, and they count as told only once words that say
 * that exact address have reached them. Real SQL, the real note, the real address tool, the real
 * reply path (`deliverText`, the send, the resend sweep, `settleTurn`), to a fake channel that
 * writes down every message it is asked to send. This replaces the rider's tests (AMH13 to AMH17's
 * held line, its drop and its suppression in the tool), whose behaviour is gone.
 *
 * Across a failed turn, an empty one after a tool, a reaction alone, a reply that leaves it out and
 * a reply the provider held, nothing is marked and the note stays; the reply that says it marks it,
 * once, and the note goes. The apology and the fallback are main's, word for word, and never carry
 * the address. Made-up people and words only.
 */
import { slotFromStore } from "@core/control-plane/registry/slot-text";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type {
  ConversationCapabilities,
  ConversationPolicy,
  ConversationRef,
  MessageRef,
  Outcome,
} from "@core/ports/channel";
import { failureText } from "@core/turn/entry";
import { agentMailAddresses } from "@db/schema/agent-mail";
import { channelIdentities } from "@db/schema/messaging";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import type * as UserProfile from "@db/services/user-profile";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@agent/lib/founders", () => ({
  isFounder: () => true,
  isFounderAccount: () => Promise.resolve(true),
}));
vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));
vi.mock("@agent/lib/turn-routing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveTurnRouting: () =>
    Promise.resolve({ market: "us", correlationHash: "c".repeat(32) }),
}));
vi.mock("@db/services/user-profile", async (importOriginal) => ({
  ...(await importOriginal<typeof UserProfile>()),
  readUserProfile: () =>
    Promise.resolve({ firstName: "Yash", lastName: "Sharma" }),
}));

const { deliverText, settleTurn } =
  await import("@agent/lib/messaging/outbound");
const { resendDueMessages, sendOwed } =
  await import("@agent/lib/messaging/delivery");
const { addressNote, addressNoteText } =
  await import("@agent/lib/agent-mail/introduce");
/** The note as a turn carries it: the address's own words, then that they can write to it (EMC8). */
const noteFor = (address: string) =>
  `${addressNoteText(seedPrompts, slotFromStore(address)).text} ${seedPrompts.text("system/agent-mail.write-to-it").text}`;
const { agentEmailAddress } = await import("@agent/tools/agent_email");
const { messagingAuth } = await import("@agent/lib/messaging/attributes");

vi.setConfig({ testTimeout: 30_000 });

const client = new PGlite();
const database = drizzle(client);
const declarations = adapterRegistry.map((definition) => definition.handling);
const domain = "mail.example.com";
const address = `yash.ua@${domain}`;

const capabilities: ConversationCapabilities = {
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
  choices: { support: "native" },
  effect: "none",
  contactCard: "none",
  location: { share: "none", request: "none", live: "none" },
  group: { member: false },
  delivery: { sent: true, delivered: false, read: false, played: false },
  secureHandoff: "link",
  transport: "simulator",
};

/** Every message the channel was asked to send, as words, and every reaction placed. */
const said: string[] = [];
const reacted: string[] = [];
/** The channel answers a send with a provider's wait, as a flood limit does. */
let rateLimited = false;
/** How the channel answers each message of a send by its place, where a case says; else it lands. */
let plan: ((index: number) => Outcome | undefined) | undefined;

const channel = {
  // `adapters/channel/telegram/port.ts`: no budget beyond the gap.
  policy: (): Promise<ConversationPolicy> =>
    Promise.resolve({
      canSendFreeform: true,
      canInitiate: "yes",
      budget: { minGapMs: 1000 },
    }),
  capabilities: () => Promise.resolve(capabilities),
  showWorking: () => Promise.resolve({ mode: "native" as const }),
  stopWorking: () => Promise.resolve({ mode: "native" as const }),
  acknowledge(_conversation: ConversationRef, _on: MessageRef, tone: string) {
    reacted.push(tone);
    return Promise.resolve({ mode: "native" as const });
  },
  say(
    _conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: { readonly idempotencyKey: string }
  ) {
    if (rateLimited) {
      return Promise.resolve(
        bubbles.map(() => ({
          mode: "blocked" as const,
          reason: "rate" as const,
          retryAfter: new Date(Date.now() + 30_000).toISOString(),
        }))
      );
    }
    if (plan !== undefined) {
      const planned = plan;
      const outcomes = bubbles.map(
        (_, index): Outcome =>
          planned(index) ?? {
            mode: "native",
            id: `${options.idempotencyKey}:${String(index)}`,
          }
      );
      // Only what landed reached them.
      said.push(
        ...bubbles.flatMap(({ text }, index) =>
          outcomes[index]?.mode === "native" ? [text] : []
        )
      );
      return Promise.resolve(outcomes);
    }
    said.push(bubbles.map(({ text }) => text).join("\n\n"));
    return Promise.resolve(
      bubbles.map((_, index) => ({
        mode: "native" as const,
        id: `${options.idempotencyKey}:${String(index)}`,
      }))
    );
  },
};

const us = controlPlane.markets.us;
if (!us) throw new Error("no us market");
// The founders' standing (FD1), with their own address on (AMH10).
const plane = buildEffectiveControlPlane({
  file: {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      us: {
        ...us,
        status: "internal",
        features: { ...us.features, agentEmail: true, judgeChatReplies: false },
      },
    },
  },
  declarations,
  layers: [],
}).plane;

const apology = failureText(plane, "turn_failed");
const fallback = failureText(plane, "empty_after_work");

/** Someone at `internal` named Yash Sharma, with their own chat, let in and told what this is. */
async function aPerson(externalId: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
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
    channel: "telegram",
    providerConversationId: thread,
    userId: identity.userId,
    market: "us",
  });
  return { conversationId, thread, userId: identity.userId };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

let turns = 0;

/** A message from them, the turn that answers it, and the note that turn's context carries. */
async function aTurn(person: Person, body: string) {
  turns += 1;
  const stored = await storeInboundMessage(database, {
    conversationId: person.conversationId,
    channel: "telegram",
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
  const turn: TurnAttributes = {
    channel: "telegram",
    conversationId: person.conversationId,
    conversation: { channel: "telegram", conversationId: person.thread },
    market: "us",
    route: "tools",
    turnKey,
    inboundId: stored.id,
    subjectHash: "f".repeat(16),
    dangerRead: true,
  };
  const note = await addressNote({
    prompts: seedPrompts,
    userId: person.userId,
    market: "us",
    subjectHash: turn.subjectHash,
    inGroup: false,
    crisis: false,
    withoutPersona: false,
    incognito: false,
  });
  return { turn, note: note?.text };
}

/** The address tool, asked on this turn, as the model calls it. */
async function askTheTool(person: Person, turn: TurnAttributes) {
  const ctx = {
    session: {
      id: `session-${turn.turnKey}`,
      auth: {
        current: messagingAuth({
          userId: person.userId,
          channel: "telegram",
          conversationId: person.conversationId,
          conversation: turn.conversation,
          market: "us",
          route: "tools",
          turnKey: turn.turnKey,
          inboundId: turn.inboundId,
          subjectHash: turn.subjectHash,
        }),
        initiator: null,
      },
    },
  };
  return z
    .looseObject({ ready: z.boolean(), address: z.string().optional() })
    .parse(
      // SAFETY: the tool reads only the session's auth from its context.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool context with its session alone.
      await agentEmailAddress.execute({}, ctx as never)
    );
}

async function toldAt(person: Person) {
  const [row] = await database
    .select({ toldAt: agentMailAddresses.toldAt })
    .from(agentMailAddresses)
    .where(eq(agentMailAddresses.userId, person.userId));
  return row?.toldAt;
}

const reply = (turn: TurnAttributes, text: string) =>
  deliverText(turn, { partId: "p", phase: "reply", text });

/** Their own address, made on a turn of theirs and not told yet. */
async function untoldAddressOf(person: Person) {
  const { turn } = await aTurn(person, "hi");
  const [row] = await database
    .select({
      localPart: agentMailAddresses.localPart,
      toldAt: agentMailAddresses.toldAt,
    })
    .from(agentMailAddresses)
    .where(eq(agentMailAddresses.userId, person.userId));
  if (row?.toldAt !== null) throw new Error("No untold address.");
  return { theirs: `${row.localPart}@${domain}`, turn };
}

/** A send of the turn's, straight to the send, as its callers hand it over. */
function owed(
  person: Person,
  turn: TurnAttributes,
  key: string,
  more: Partial<Parameters<typeof sendOwed>[0]> &
    Pick<Parameters<typeof sendOwed>[0], "bubbles">
) {
  return sendOwed({
    conversationId: person.conversationId,
    conversation: turn.conversation,
    market: "us",
    subjectHash: turn.subjectHash,
    key: `${turn.turnKey}:${key}`,
    turnKey: turn.turnKey,
    body: more.bubbles.join("\n"),
    ...more,
  });
}

/** Words long enough that two of them stay two messages where one reply holds (3,800). */
const filler = (word: string) => `${word} `.repeat(400).trim();

beforeAll(async () => {
  // A weekday afternoon on the person's clock, outside quiet hours.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-18T19:00:00Z"));
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    // The real registry on its deployed seeds: the address reading is worded as production words it.
    prompts: seedRegistry,
    source: { effective: () => Promise.resolve({ plane }) },
    openMailDoor: () => Promise.resolve({ domain: () => domain }),
    stackFor: () => ({
      channel,
      llm: {
        // A sure no to every "does this pass for someone else" question: their name is theirs.
        decide: (request: {
          readonly questions: readonly { readonly id: string }[];
        }) =>
          Promise.resolve({
            answers: request.questions.map(({ id }) => ({
              id,
              value: false,
              probability: 0.01,
            })),
            usage: {},
          }),
      },
      authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      available: () => Promise.resolve(false),
    }),
    openDoor: () => undefined,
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
});

afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});

describe("told exactly once, on the words that reached them (AMH19)", () => {
  it("keeps the note through every turn that did not say it, and marks it on the reply that did", async () => {
    const person = await aPerson("told-once");
    const note = noteFor(address);

    // A failed turn: main's apology, word for word, with no address in it. Not told.
    const failed = await aTurn(person, "what's on tomorrow?");
    expect(failed.note).toBe(note);
    await settleTurn(failed.turn, { outcome: "failed", workRan: false });
    expect(said).toEqual([apology]);
    expect(await toldAt(person)).toBeNull();

    // An empty turn after a tool (the address tool answered, the model wrote nothing): main's
    // fallback, word for word. The tool's answer never reached them, so not told.
    const empty = await aTurn(person, "do I have an email with you?");
    expect(empty.note).toBe(note);
    expect((await askTheTool(person, empty.turn)).address).toBe(address);
    await settleTurn(empty.turn, { outcome: "completed", workRan: true });
    expect(said).toEqual([apology, fallback]);
    expect(await toldAt(person)).toBeNull();

    // A reaction alone: nothing said, so not told.
    const noted = await aTurn(person, "fyi my flight is QF1");
    expect(noted.note).toBe(note);
    await settleTurn(noted.turn, {
      outcome: "completed",
      workRan: true,
      onlyNoted: true,
    });
    expect(said).toEqual([apology, fallback]);
    expect(reacted.length).toBeGreaterThan(0);
    expect(await toldAt(person)).toBeNull();

    // A reply that leaves it out, and one that names only a longer address: not told.
    const without = await aTurn(person, "are you free at 3?");
    expect(without.note).toBe(note);
    await reply(
      without.turn,
      `Yes, 3pm is free. Mail ayash.ua@${domain} later.`
    );
    await settleTurn(without.turn, { outcome: "completed", workRan: false });
    expect(await toldAt(person)).toBeNull();

    // A reply the provider held: not told until it lands, then told by the sweep that sends it.
    const held = await aTurn(person, "thanks");
    expect(held.note).toBe(note);
    rateLimited = true;
    await reply(held.turn, `Any time. Your own email is ${address}.`);
    rateLimited = false;
    expect(await toldAt(person)).toBeNull();
    const heldWords = `Any time. Your own email is ${address}.`;
    expect(said).not.toContain(heldWords);
    vi.setSystemTime(Date.now() + 60_000);
    await resendDueMessages(Date.now());
    expect(said.filter((words) => words === heldWords)).toHaveLength(1);
    expect(await toldAt(person)).toBeInstanceOf(Date);

    // Told: no note on the next turn, nor on any after it.
    expect((await aTurn(person, "ok")).note).toBeUndefined();
    expect((await aTurn(person, "and tomorrow?")).note).toBeUndefined();
  });

  it("the tool asked on the turn the note is on: its answer in the reply is the one telling", async () => {
    // A second Yash Sharma: `yash.ua` is the first one's, so theirs is the next form of the name.
    const person = await aPerson("told-with-tool");
    const theirs = `yash.sharma.ua@${domain}`;
    const before = said.length;
    const asked = await aTurn(person, "what email can I forward receipts to?");
    expect(asked.note).toBe(noteFor(theirs));
    const answer = await askTheTool(person, asked.turn);
    expect(answer.address).toBe(theirs);
    // The tool marks nothing: only words that reach them do.
    expect(await toldAt(person)).toBeNull();
    const words = `Forward them to ${theirs}. Which of your addresses will you forward from?`;
    await reply(asked.turn, words);
    await settleTurn(asked.turn, { outcome: "completed", workRan: true });
    // One message, saying it once, and nothing of ours beside it.
    expect(said.slice(before)).toEqual([words]);
    expect(await toldAt(person)).toBeInstanceOf(Date);
    expect((await aTurn(person, "great")).note).toBeUndefined();
  });
});

// am-close5 (AMH26): told was read only on a send that landed whole, from the words handed to the
// send, so the address said in words that did reach them was never counted on a reply cut to fit on
// a file, a now-or-not send that landed in part, or a reply whose first message landed and whose
// second was held (the sweep then sends only the rest, so it was never counted at all). Now it is
// read on every send, from the words of each message that landed, as they went.
describe("told on whatever of a send reached them (AMH26)", () => {
  it("a reply cut to fit on a file: told where the lead that went says it, never where the cut took it", async () => {
    const person = await aPerson("told-on-a-card");
    const { theirs, turn } = await untoldAddressOf(person);
    const carried: string[] = [];
    const carrier = {
      mediaType: "image/png",
      cutsToFit: true,
      restLine: "The rest is on the page.",
      send: (words: string) => {
        carried.push(words);
        return Promise.resolve({
          mode: "native" as const,
          id: `card-${String(carried.length)}`,
        });
      },
    };
    // The address only past what a caption holds: the cut took it, so it never reached them.
    await owed(person, turn, "card-cut", {
      bubbles: [`${filler("Options")}\n\nForward receipts to ${theirs}.`],
      carrier,
    });
    expect(carried).toHaveLength(1);
    expect(carried[0]).not.toContain(theirs);
    expect(await toldAt(person)).toBeNull();
    // The lead that went says it.
    await owed(person, turn, "card-lead", {
      bubbles: [`Your own email is ${theirs}.\n\n${filler("Options")}`],
      carrier,
    });
    expect(carried).toHaveLength(2);
    expect(carried[1]).toContain(theirs);
    expect(await toldAt(person)).toBeInstanceOf(Date);
  });

  it("a now-or-not send that landed in part: told by the message that landed, never by the one that did not", async () => {
    const person = await aPerson("told-now-or-not");
    const { theirs, turn } = await untoldAddressOf(person);
    plan = (index) =>
      index === 1 ? { mode: "blocked", reason: "policy" } : undefined;
    // Only the message that did not land says it: not told.
    const first = await owed(person, turn, "now-1", {
      bubbles: [
        filler("Note"),
        `Your own email is ${theirs}. ${filler("More")}`,
      ],
      nowOrNot: true,
    });
    expect(first).toBe("landed");
    expect(await toldAt(person)).toBeNull();
    const second = await owed(person, turn, "now-2", {
      bubbles: [
        `Your own email is ${theirs}. ${filler("Note")}`,
        filler("More"),
      ],
      nowOrNot: true,
    });
    plan = undefined;
    expect(second).toBe("landed");
    expect(await toldAt(person)).toBeInstanceOf(Date);
  });

  it("two messages of one reply, the first landed and the second held for a wait: told by the first at once", async () => {
    const person = await aPerson("told-two-messages");
    const { theirs, turn } = await untoldAddressOf(person);
    plan = (index) =>
      index === 1
        ? {
            mode: "blocked",
            reason: "rate",
            retryAfter: new Date(Date.now() + 30_000).toISOString(),
          }
        : undefined;
    const words = `Your own email is ${theirs}. ${filler("Note")}`;
    const sent = await owed(person, turn, "reply:two", {
      bubbles: [words, filler("More")],
    });
    plan = undefined;
    expect(sent).toBe("deferred");
    expect(said).toContain(words);
    expect(await toldAt(person)).toBeInstanceOf(Date);
  });

  it("a result's try that landed in part: told by the message that landed", async () => {
    const person = await aPerson("told-retake");
    const { theirs, turn } = await untoldAddressOf(person);
    plan = (index) =>
      index === 1 ? { mode: "skipped", reason: "too_long" } : undefined;
    const sent = await owed(person, turn, "result", {
      bubbles: [`Your own email is ${theirs}.`, "And the rest."],
      retakes: { landedAt: [], landedIds: [] },
    });
    plan = undefined;
    expect(sent).toBe("refused");
    expect(await toldAt(person)).toBeInstanceOf(Date);
  });
});
