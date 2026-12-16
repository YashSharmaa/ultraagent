/**
 * The one offer, on Telegram, of iMessage too (decisions IMO1 to IMO10), on the real `deliverText`
 * and the real offers, on real SQL with a fake channel: someone whose sign-up came from an iPhone
 * hears it once, as the last line of a light reply's one message with [Yes] [No] under it, and never
 * again; never on a crisis, an unread danger, a serious moment or a warmth hold read fresh, in a
 * group or incognito, without an iPhone on record, where iMessage is off or has no line, once
 * iMessage is theirs, or under a reply that asks or offers something of its own. A yes is the code
 * of ID1 in fixed words, as that turn's one answer, and nothing at all goes to iMessage. A reply that
 * never went gives the one offer back. What the EQ read says reaches the line only as that read's
 * one answer, a yes or a no (`agent/lib/eq/offers.ts`, SXR19), which is no in every hard moment.
 * Nor does it ride the message an app's connect code resumes, which carries "Done, Outlook is
 * connected." (OLK8 with MZ2; SXR24). Made-up people, a fake line.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { adapterRegistry } from "@compose/registry";
import { openRegistrySource } from "@compose/registry-source";
import { promptSeeds } from "@config/prompts/seeds";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane } from "@core/control-plane/types";
import type {
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import { inboundRef } from "@core/errands/model";
import { channelPairings } from "@db/schema/channel-links";
import { offers } from "@db/schema/errands";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import { channelProfiles } from "@db/schema/portal";
import { linkMessage } from "@db/services/errands";
import {
  ensureConversation,
  finishOutboundMessage,
  openConversationTurn,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { holdToRide } from "@db/services/send-budget";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { seedPrompts } from "@tests/helpers/prompts";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  plane?: ControlPlane;
  /** The iMessage line the door can be texted at, or no door at all. */
  line?: string | undefined;
  /** The next send the channel takes is refused, as a blocked chat refuses it. */
  refuseNext?: boolean;
  /** What each reply's offer came to, as the operators count it (IMO9). */
  outcomes: string[];
  /** The reading of a cut reply's rest says it was extra detail, so "Want the rest?" stays (QA4). */
  restExtra?: boolean;
}

const state = vi.hoisted((): Hoisted => ({ outcomes: [] }));

// The person in these turns is a founder at `internal`, as INTERNAL_SUBJECTS would list them.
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
}));

const { deliverText } = await import("@agent/lib/messaging/outbound");
const { keepDraftOffer, linkNoteFor, replyToOffer, runOffer } =
  await import("@agent/lib/messaging/offers");
const { keepOfferFor } = await import("@agent/lib/errands/offers");
const { offerMayRide, offerMayRideNow } = await import("@agent/lib/eq/offers");
const { sendOwed } = await import("@agent/lib/messaging/delivery");
const { oneReplyIn } = await import("@agent/lib/messaging/one-reply");

vi.setConfig({ testTimeout: 30_000 });

const client = new PGlite();
const database = drizzle(client);
const declarations = adapterRegistry.map((definition) => definition.handling);
const ourLine = "+15550100171";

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
  buttons: { url: "none", app: "none", copy: "native", callback: "native" },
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
  transport: "telegram",
};

/** Each separate send: the channel it went to, its words, and the buttons under it. */
const said: {
  readonly channel: string;
  readonly words: string;
  readonly buttons: readonly string[];
}[] = [];

const channel = {
  policy: () =>
    Promise.resolve({
      canSendFreeform: true,
      canInitiate: "yes" as const,
      budget: { minGapMs: 0 },
    }),
  capabilities: () => Promise.resolve(capabilities),
  showWorking: () => Promise.resolve({ mode: "native" as const }),
  stopWorking: () => Promise.resolve({ mode: "native" as const }),
  acknowledge: () => Promise.resolve({ mode: "native" as const }),
  say(
    conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: {
      readonly idempotencyKey: string;
      readonly buttons?:
        | readonly (readonly { readonly label: string }[])[]
        | undefined;
    }
  ) {
    if (state.refuseNext === true) {
      state.refuseNext = false;
      return Promise.resolve(
        bubbles.map(() => ({ mode: "blocked" as const, reason: "market" }))
      );
    }
    said.push({
      channel: conversation.channel,
      words: bubbles.map(({ text }) => text).join("\n\n"),
      buttons: (options.buttons ?? []).flat().map(({ label }) => label),
    });
    return Promise.resolve(
      bubbles.map((_, index) => ({
        mode: "native" as const,
        id: `${options.idempotencyKey}:${String(index)}`,
      }))
    );
  },
};

/**
 * The founders' standing (FD1) in the US, with iMessage on or off, and the line's provider
 * switched off there or not.
 */
function planeWith(imessageOn: boolean, lineKilled = false) {
  const us = controlPlane.markets.us;
  if (!us) throw new Error("no us market");
  return buildEffectiveControlPlane({
    file: {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        us: {
          ...us,
          status: "internal",
          channels: {
            ...us.channels,
            imessage: { ...us.channels.imessage, enabled: imessageOn },
          },
          adapters: lineKilled
            ? { ...us.adapters, "linq-imessage": { enabled: false } }
            : us.adapters,
          features: { ...us.features, judgeChatReplies: false },
        },
      },
    },
    declarations,
    layers: [],
  }).plane;
}

const onPlane = planeWith(true);
const offPlane = planeWith(false);
const killedPlane = planeWith(true, true);
const offerLine = onPlane.copy.channels.imessageOffer;

let turns = 0;

interface Someone {
  readonly userId: string;
  readonly externalId: string;
  readonly conversationId: string;
  readonly thread: string;
}

/** Someone on Telegram, signed up on the page from a device of this kind, or not on the page. */
async function someone(device: "ios" | "android" | "no sign-up" = "ios") {
  turns += 1;
  const externalId = String(81_000 + turns);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `imessage-offer-${String(turns)}@channel.invalid`,
  });
  // Told what this is long ago, and their year asked: nothing else is due on these turns.
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageAskedAt: new Date(Date.now() - 60 * 60_000),
    })
    .where(eq(channelIdentities.externalId, externalId));
  if (device !== "no sign-up") {
    await database
      .insert(channelProfiles)
      .values({ channel: "telegram", externalId, signup: "portal", device });
  }
  const thread = externalId;
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: thread,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, externalId, conversationId, thread };
}

/**
 * A message of theirs, and the turn that answers it: a light one unless it says otherwise, with the
 * tags its dispatch kept (a spoken reply's reason, VR1).
 */
async function turnOf(
  who: Someone,
  body: string,
  attributes: Partial<TurnAttributes> = {},
  tags: Readonly<Record<string, string>> = {}
): Promise<TurnAttributes> {
  turns += 1;
  const stored = await storeInboundMessage(database, {
    conversationId: who.conversationId,
    channel: "telegram",
    providerEventId: `telegram:event-${String(turns)}`,
    providerMessageId: `message-${String(turns)}`,
    body,
  });
  const turnKey = `imessage-offer-turn-${String(turns)}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId: who.conversationId,
    market: "us",
    stages: {},
    tags,
  });
  return {
    channel: "telegram",
    conversationId: who.conversationId,
    conversation: { channel: "telegram", conversationId: who.thread },
    market: "us",
    // Not plain chat, so the names check (QW5), which a decision layer would answer, has no say.
    route: "tools",
    turnKey,
    inboundId: stored.id,
    subjectHash: "e".repeat(16),
    dangerRead: true,
    eqMode: "play",
    ...attributes,
  };
}

const answer = "Sunny all week in Sydney, 24 to 27.";

async function replied(turn: TurnAttributes, text = answer) {
  said.length = 0;
  state.outcomes.length = 0;
  await deliverText(turn, { partId: "p", phase: "reply", text });
  return [...said];
}

/** What the reply's offer came to, by the code the operators count. */
function outcome() {
  return state.outcomes.at(-1);
}

async function offerOf(turn: TurnAttributes) {
  const [row] = await database
    .select()
    .from(offers)
    .where(and(eq(offers.turnKey, turn.turnKey), eq(offers.action, "link")));
  return row;
}

async function offeredAt(who: Someone) {
  const [row] = await database
    .select({ at: channelIdentities.secondChannelOfferedAt })
    .from(channelIdentities)
    .where(eq(channelIdentities.externalId, who.externalId));
  return row?.at ?? null;
}

const decide = (request: {
  readonly questions?: readonly { readonly id: string }[];
}) =>
  state.restExtra === true &&
  (request.questions ?? []).some(({ id }) => id === "cut_part_was_asked_for")
    ? Promise.resolve({
        answers: [
          { id: "cut_part_was_asked_for", value: false, probability: 0.01 },
        ],
      })
    : Promise.reject(new Error("No model here."));

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.plane = onPlane;
  state.line = `sms:${ourLine}`;
  state.composition = {
    source: {
      effective: () => Promise.resolve({ plane: state.plane ?? onPlane }),
    },
    // The real prompt registry on its deployed seeds, as a server with no rows reads it.
    prompts: openRegistrySource({
      seeds: promptSeeds,
      readEnvOverrides: () => undefined,
      now: Date.now,
    }),
    stackFor: () => ({
      channel,
      llm: { decide },
      authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      available: () => Promise.resolve(false),
    }),
    // The iMessage door, whose line is all these turns read of it: nothing is ever sent through it.
    openDoor: (opened: string) =>
      Promise.resolve(
        opened === "imessage" && state.line !== undefined
          ? {
              adapter: "linq-imessage",
              reachLink: () => Promise.resolve(state.line),
            }
          : undefined
      ),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: (
        name: string,
        _value: number,
        labels: Readonly<Record<string, string | undefined>>
      ) => {
        if (name === "channel.link_offer") {
          state.outcomes.push(labels.outcome ?? "");
        }
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
});

afterAll(async () => {
  await client.close();
});

describe("the one offer of iMessage, on Telegram (IMO1 to IMO7)", () => {
  it("rides a light reply once, as the last line of its one message, with [Yes] and [No]", async () => {
    const who = await someone();
    const turn = await turnOf(who, "weather in sydney this week?");
    const sent = await replied(turn);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.channel).toBe("telegram");
    expect(sent[0]?.words).toBe(`${answer}\n\n${offerLine}`);
    expect(sent[0]?.buttons).toEqual([
      onPlane.copy.errands.buttonYes,
      onPlane.copy.errands.buttonNo,
    ]);
    const offer = await offerOf(turn);
    expect({
      state: offer?.state,
      source: offer?.source,
      slots: offer?.slots,
      messageKey: offer?.messageKey,
    }).toEqual({
      state: "open",
      source: "help",
      slots: { channel: "imessage" },
      messageKey: `${turn.turnKey}:reply:p`,
    });
    expect(await offeredAt(who)).not.toBeNull();
    expect(outcome()).toBe("offered");

    // Never again, however light the next reply is.
    const later = await turnOf(who, "and next week?");
    const again = await replied(later);
    expect(again.map(({ words }) => words)).toEqual([answer]);
    expect(await offerOf(later)).toBeUndefined();
    expect(outcome()).toBe("told");
  });

  it("is never said in a crisis, an unread danger, a serious moment, a group or before the persona", async () => {
    for (const [attributes, refused] of [
      [{ crisis: true }, "crisis"],
      [{ dangerRead: undefined }, "danger_unread"],
      [{ eqMode: "care" }, "not_light"],
      [{ eqMode: "steady" }, "not_light"],
      [{ eqMode: "plain", light: undefined }, "not_light"],
      [{ eqMode: "plain", light: true, health: "yes" }, "not_light"],
      [{ eqMode: undefined }, "not_light"],
      [{ warmthHeld: true }, "not_light"],
      // A referral stands on this turn: a safety turn, whatever the reply's shape (SXR19).
      [{ referred: true }, "not_light"],
      // Light, but theirs: a goodbye keeps no hook, a repair answers our mistake, a win is about
      // them (the cold check of IMO3). The EQ read's one answer is no on each, and the line is never
      // told which, so each is counted as any other no of it is (SXR20).
      [{ eqMode: "farewell" }, "not_light"],
      [{ eqMode: "repair" }, "not_light"],
      [{ eqMode: "celebrate" }, "not_light"],
      [{ inGroup: true }, "group"],
      [{ personaOff: true }, "persona_off"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person each.
      const who = await someone();
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const turn = await turnOf(who, "weather in sydney?", attributes);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const sent = await replied(turn);
      expect([attributes, sent.map(({ words }) => words), outcome()]).toEqual([
        attributes,
        [answer],
        refused,
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect([attributes, await offeredAt(who)]).toEqual([attributes, null]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect([attributes, await offerOf(turn)]).toEqual([
        attributes,
        undefined,
      ]);
    }
  });

  it("is never said on a turn whose answer goes as a voice note too, so it is never read out (VR1, CR6)", async () => {
    for (const reason of ["always", "asked", "voice_in"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person each.
      const who = await someone();
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const turn = await turnOf(
        who,
        "weather in sydney?",
        {},
        {
          voice_reply: reason,
        }
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const sent = await replied(turn);
      expect([reason, sent.map(({ words }) => words), outcome()]).toEqual([
        reason,
        [answer],
        "spoken",
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect([reason, await offeredAt(who)]).toEqual([reason, null]);
    }
  });

  it("is never said in incognito, whatever becomes of the reply there (F48)", async () => {
    const who = await someone();
    const turn = await turnOf(who, "weather in sydney?", { incognito: true });
    const sent = await replied(turn);
    expect(sent.some(({ words }) => words.includes(offerLine))).toBe(false);
    // A reply that goes is refused the offer by its code; one that does not go never reads it.
    expect([undefined, "incognito"]).toContain(outcome());
    expect(await offeredAt(who)).toBeNull();
  });

  it("waits while grave news holds unasked warmth back, read fresh at the send (PSV7)", async () => {
    const who = await someone();
    await database
      .update(channelIdentities)
      .set({ warmthHeldUntil: new Date(Date.now() + 24 * 60 * 60_000) })
      .where(eq(channelIdentities.externalId, who.externalId));
    const sent = await replied(await turnOf(who, "weather in sydney?"));
    expect(sent.map(({ words }) => words)).toEqual([answer]);
    expect(outcome()).toBe("not_light");
    expect(await offeredAt(who)).toBeNull();
  });

  it("waits while their age question is still to be asked, which comes first (XJ8)", async () => {
    const who = await someone();
    await database
      .update(channelIdentities)
      .set({ ageStatus: "unknown", ageAskedAt: null })
      .where(eq(channelIdentities.externalId, who.externalId));
    const sent = await replied(await turnOf(who, "weather in sydney?"));
    expect(sent.map(({ words }) => words)).toEqual([answer]);
    expect(outcome()).toBe("age_first");
    expect(await offeredAt(who)).toBeNull();
  });

  it("is never said without an iPhone on record, and stays theirs to get later", async () => {
    for (const device of ["android", "no sign-up"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person each.
      const who = await someone(device);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const sent = await replied(await turnOf(who, "weather in sydney?"));
      expect([device, sent.map(({ words }) => words), outcome()]).toEqual([
        device,
        [answer],
        "no_device",
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect(await offeredAt(who)).toBeNull();
    }
  });

  it("is never said where iMessage is off for their market, its provider is switched off there, or it has no line here", async () => {
    state.plane = offPlane;
    const off = await someone();
    const offSent = await replied(await turnOf(off, "weather?"));
    const offOutcome = outcome();
    state.plane = killedPlane;
    const killed = await someone();
    const killedSent = await replied(await turnOf(killed, "weather?"));
    const killedOutcome = outcome();
    state.plane = onPlane;
    state.line = undefined;
    const noLine = await someone();
    const noLineSent = await replied(await turnOf(noLine, "weather?"));
    const noLineOutcome = outcome();
    state.line = `sms:${ourLine}`;
    expect([
      offSent.map(({ words }) => words),
      offOutcome,
      killedSent.map(({ words }) => words),
      killedOutcome,
      noLineSent.map(({ words }) => words),
      noLineOutcome,
    ]).toEqual([
      [answer],
      "channel_off",
      [answer],
      "channel_off",
      [answer],
      "channel_off",
    ]);
    expect([
      await offeredAt(off),
      await offeredAt(killed),
      await offeredAt(noLine),
    ]).toEqual([null, null, null]);
  });

  it("is never said once iMessage is on their account", async () => {
    const who = await someone();
    await database.insert(channelIdentities).values({
      channel: "imessage",
      externalId: "+15550100999",
      userId: who.userId,
      market: "us",
      method: "verified_phone",
    });
    const sent = await replied(await turnOf(who, "weather?"));
    expect(sent.map(({ words }) => words)).toEqual([answer]);
    expect(outcome()).toBe("linked");
    expect(await offeredAt(who)).toBeNull();
  });

  it("never rides a reply that asks something, so there is one question at a time", async () => {
    const asking = await someone();
    const question = "Sunny all week. Want me to remind you on Friday?";
    const sent = await replied(await turnOf(asking, "weather?"), question);
    expect(sent.map(({ words }) => words)).toEqual([question]);
    expect(outcome()).toBe("reply_asks");
    // A bill's draft offer is a question of the reply's own, under its own buttons.
    const drafting = await someone();
    const turn = await turnOf(drafting, "is this bill right?");
    const line =
      "Want me to draft a note to Harbourline Joinery asking them to correct it?";
    await keepDraftOffer({
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
      label: "note to Harbourline Joinery",
      line,
      slots: { draft: "a note", party: "Harbourline Joinery" },
    });
    const drafted = await replied(
      turn,
      `It is 500.00 over the timesheet.\n\n${line}`
    );
    expect(drafted.map(({ words }) => words.includes("iMessage"))).toEqual([
      false,
    ]);
    expect(outcome()).toBe("reply_asks");
    expect(await offerOf(turn)).toBeUndefined();
    expect([await offeredAt(asking), await offeredAt(drafting)]).toEqual([
      null,
      null,
    ]);
  });

  it("never rides a reply that carries another offer of its turn, or a line held to ride with it", async () => {
    const offering = await someone();
    const turn = await turnOf(offering, "remind me to call the bank");
    await keepOfferFor({
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
      draft: {
        source: "turn",
        action: "tool",
        tool: "schedules-create",
        label: "a reminder",
        line: "I can set that for 9.",
        slots: { at: "2026-11-28T09:00:00+11:00" },
      },
    });
    await replied(turn, "Noted for the morning.");
    expect(outcome()).toBe("reply_carries");
    const riding = await someone();
    const held = await reserveOutboundMessage(database, {
      conversationId: riding.conversationId,
      channel: "telegram",
      idempotencyKey: "held-footnote",
      body: "Your calendar needs a new sign-in.",
    });
    if (held === undefined) throw new Error("not reserved");
    await holdToRide(database, held, {
      retryAt: new Date(Date.now() + 60_000).toISOString(),
      firstDeferredAt: new Date().toISOString(),
      bubbles: ["Your calendar needs a new sign-in."],
      landedIds: [],
      withNotice: false,
      rides: "turn",
      place: "after",
    });
    const sent = await replied(await turnOf(riding, "weather in sydney?"));
    expect(sent.some(({ words }) => words.includes(offerLine))).toBe(false);
    expect(outcome()).toBe("reply_carries");
    expect([await offeredAt(offering), await offeredAt(riding)]).toEqual([
      null,
      null,
    ]);
  });

  it("never follows a line of the turn's own that went first, as a scam check's does", async () => {
    const who = await someone();
    const turn = await turnOf(who, "is this text from my bank real?");
    const scam = await reserveOutboundMessage(database, {
      conversationId: who.conversationId,
      channel: "telegram",
      idempotencyKey: `scam:${turn.turnKey}`,
      turnKey: turn.turnKey,
      body: "That looks like a scam: don't tap the link.",
    });
    if (scam === undefined) throw new Error("not reserved");
    await finishOutboundMessage(database, scam, "sent");
    const sent = await replied(
      turn,
      "Your bank never asks for a code by text."
    );
    expect(sent.some(({ words }) => words.includes(offerLine))).toBe(false);
    expect(outcome()).toBe("turn_said");
    expect(await offeredAt(who)).toBeNull();
  });

  it("gives the one offer back where the reply that carried it never went (IMO7)", async () => {
    const who = await someone();
    const turn = await turnOf(who, "weather in sydney?");
    state.refuseNext = true;
    await replied(turn);
    expect(state.outcomes).toEqual(["offered", "released"]);
    expect((await offerOf(turn))?.state).toBe("withdrawn");
    expect(await offeredAt(who)).toBeNull();
    // So a later light reply that lands is the one that carries it.
    const later = await replied(await turnOf(who, "and tomorrow?"));
    expect(later.at(-1)?.words).toBe(`${answer}\n\n${offerLine}`);
  });
});

describe("the one answer the EQ read gives it (EQ18, SXR19)", () => {
  it("is no in every hard moment, from the turn's own read and again as the reply goes", async () => {
    const who = await someone();
    for (const attributes of [
      // A crisis, a crisis turn's own shape, a referral, and a danger not read as none.
      { crisis: true },
      { crisis: true, eqMode: "held" },
      { eqMode: "held" },
      { referred: true },
      { dangerRead: undefined },
      { dangerRead: false },
      // A warmth hold, a health yes, grief and the other serious shapes, and no proof of light.
      { warmthHeld: true },
      { health: "yes" },
      { eqMode: "care" },
      { eqMode: "heard" },
      { eqMode: "steady" },
      { eqMode: "plain", light: undefined },
      { eqMode: "plain", light: false },
      { eqMode: "plain", light: true, health: "yes" },
      { eqMode: undefined },
      // Light, but theirs (IMO3).
      { eqMode: "farewell" },
      { eqMode: "repair" },
      { eqMode: "celebrate" },
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn each, in order.
      const turn = await turnOf(who, "weather in sydney?", attributes);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const asItGoes = await offerMayRideNow(turn, who.userId);
      expect([attributes, offerMayRide(turn), asItGoes]).toEqual([
        attributes,
        false,
        false,
      ]);
    }
  });

  it("is yes only on a light turn with nothing held, and no once grave news is on record, read fresh", async () => {
    const who = await someone();
    for (const attributes of [
      { eqMode: "play" },
      { eqMode: "plain", light: true },
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn each, in order.
      const turn = await turnOf(who, "weather in sydney?", attributes);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const asItGoes = await offerMayRideNow(turn, who.userId);
      expect([attributes, offerMayRide(turn), asItGoes]).toEqual([
        attributes,
        true,
        true,
      ]);
    }
    // Grave news holds unasked warmth back for a week: the turn's own read was made before it and
    // still says yes, and the answer as the reply goes says no (PSV7).
    await database
      .update(channelIdentities)
      .set({ warmthHeldUntil: new Date(Date.now() + 24 * 60 * 60_000) })
      .where(eq(channelIdentities.externalId, who.externalId));
    const held = await turnOf(who, "weather in sydney?");
    expect([
      offerMayRide(held),
      await offerMayRideNow(held, who.userId),
    ]).toEqual([true, false]);
  });
});

describe("a yes to it (IMO5)", () => {
  it("is the code of ID1 in fixed words, as that turn's one answer, and nothing goes to iMessage", async () => {
    const who = await someone();
    const offered = await turnOf(who, "weather in sydney?");
    await replied(offered);
    const yes = await turnOf(who, "yes");
    const stack = {
      authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      available: () => Promise.resolve(true),
      llm: { decide },
    };
    const ctl = { market: "us", signal: new AbortController().signal };
    // SAFETY: `replyToOffer` reads a bare yes in code, and `runOffer` reads nothing of the stack
    // for a link: these are the three members either could read.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As above.
    const asStack = stack as never;
    const read = await replyToOffer({
      conversationId: who.conversationId,
      beforeId: yes.inboundId,
      words: "yes",
      stack: asStack,
      ctl,
      channel: "telegram",
      prompts: () => Promise.reject(new Error("a bare yes is read in code")),
    });
    if (!read) throw new Error("no offer read for the yes");
    expect(read.reply).toEqual({ kind: "run", pick: 1 });
    expect(read.offer.action).toBe("link");
    said.length = 0;
    const ran = await runOffer({
      offer: read.offer,
      pick: 1,
      words: "yes",
      conversationId: who.conversationId,
      conversation: yes.conversation,
      userId: who.userId,
      market: "us",
      subject: yes.subjectHash,
      turnKey: yes.turnKey,
      inboundId: yes.inboundId,
      triage: "offer",
      stages: {},
      stack: asStack,
      ctl,
    });
    expect(ran).toBe("started");
    expect(said).toHaveLength(1);
    expect(said[0]?.channel).toBe("telegram");
    const words = said[0]?.words ?? "";
    expect(
      words.startsWith(
        "To link iMessage, send this from your iPhone's Messages to"
      )
    ).toBe(true);
    expect(words).toContain(ourLine);
    expect(words).toMatch(/PAIR \d{3} \d{3}/u);
    expect(said[0]?.buttons).toEqual([onPlane.copy.channels.pairCopyButton]);
    const [pairing] = await database
      .select({
        state: channelPairings.state,
        forChannel: channelPairings.forChannel,
      })
      .from(channelPairings)
      .where(eq(channelPairings.homeConversationId, who.conversationId));
    expect(pairing).toEqual({ state: "waiting", forChannel: "imessage" });
    expect((await offerOf(offered))?.state).toBe("taken");
  });
});

describe("a yes after its hour, and a reply code does not take up (IMO12)", () => {
  // SAFETY: `replyToOffer` reads a bare yes and a tap in code, and `runOffer` reads nothing of the
  // stack for a link: these are the members either could read.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As above.
  const stack = {
    authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
    available: () => Promise.resolve(true),
    llm: { decide },
  } as never;
  const ctl = { market: "us", signal: new AbortController().signal };

  function readReply(who: Someone, turn: TurnAttributes, words: string) {
    return replyToOffer({
      conversationId: who.conversationId,
      beforeId: turn.inboundId,
      words,
      stack,
      ctl,
      channel: "telegram",
      prompts: () => Promise.reject(new Error("a yes is read in code")),
    });
  }

  /** The offer's hour has passed, and nothing has closed it. */
  async function lapse(turn: TurnAttributes) {
    await database
      .update(offers)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(and(eq(offers.turnKey, turn.turnKey), eq(offers.action, "link")));
  }

  async function offeredThenLapsed() {
    const who = await someone();
    const offered = await turnOf(who, "weather in sydney?");
    await replied(offered);
    await lapse(offered);
    return { who, offered };
  }

  it("a [Yes] tapped, or a yes typed under it, after its hour still gets the code, since a code alone links nothing", async () => {
    for (const how of ["typed", "tapped"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person each.
      const { who, offered } = await offeredThenLapsed();
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const offer = await offerOf(offered);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const yes = await turnOf(who, how === "typed" ? "yes" : "Yes");
      if (how === "tapped") {
        // The door links a tap on [Yes] to that very offer, then reads it as the word it shows.
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        const [stored] = await database
          .select({ eventId: conversationMessages.providerEventId })
          .from(conversationMessages)
          .where(eq(conversationMessages.id, yes.inboundId));
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await linkMessage(database, {
          conversationId: who.conversationId,
          ref: inboundRef(
            "telegram",
            (stored?.eventId ?? "").replace(/^telegram:/u, "")
          ),
          offerId: offer?.id,
          role: "tap",
          now: Date.now(),
        });
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const read = await readReply(who, yes, how === "typed" ? "yes" : "Yes");
      expect([how, read?.offer.id, read?.reply]).toEqual([
        how,
        offer?.id,
        { kind: "run", pick: 1 },
      ]);
      if (!read) throw new Error("no offer read for the late yes");
      said.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const ran = await runOffer({
        offer: read.offer,
        pick: 1,
        words: "yes",
        conversationId: who.conversationId,
        conversation: yes.conversation,
        userId: who.userId,
        market: "us",
        subject: yes.subjectHash,
        turnKey: yes.turnKey,
        inboundId: yes.inboundId,
        triage: "offer",
        stages: {},
        stack,
        ctl,
      });
      expect([how, ran, said.length]).toEqual([how, "started", 1]);
      expect(said[0]?.words).toMatch(/PAIR \d{3} \d{3}/u);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect((await offerOf(offered))?.state).toBe("taken");
    }
  });

  it("past its hour, only what was said last or a tap takes it: nothing reaches back further up", async () => {
    const { who } = await offeredThenLapsed();
    // Answered since, a lapsed link offer is no question of ours, as any other offer's time ends it
    // (C-08 reads only offers still in their time).
    await turnOf(who, "thanks, and what about Melbourne?");
    const reply = await reserveOutboundMessage(database, {
      conversationId: who.conversationId,
      channel: "telegram",
      idempotencyKey: "imessage-offer-melbourne:reply:p",
      body: "Cooler in Melbourne, 18 to 21.",
    });
    if (reply === undefined) throw new Error("not reserved");
    await finishOutboundMessage(database, reply, "sent");
    const later = await turnOf(who, "yes, link it");
    expect(await readReply(who, later, "yes, link it")).toBeUndefined();
  });

  it("a reply code does not take up, a yes that could not start, or a spoken answer, is told the one way there", async () => {
    const who = await someone();
    const offered = await turnOf(who, "weather in sydney?");
    await replied(offered);
    const offer = await offerOf(offered);
    if (!offer) throw new Error("no offer kept");
    const asked = await turnOf(who, "how would that work?");
    const note = async (input: Partial<Parameters<typeof linkNoteFor>[0]>) =>
      (
        await linkNoteFor({
          offered: undefined,
          spoken: false,
          conversationId: who.conversationId,
          beforeId: asked.inboundId,
          prompts: seedPrompts,
          ...input,
        })
      )?.text;
    const told = await note({ offered: { offer, reply: { kind: "other" } } });
    // In the registry's words: no tool links chats, the code comes when they ask for it here, and
    // no code, number or step is made up.
    expect(told).toBe(
      seedPrompts.text("note/offer.link", { channel: "iMessage" }).text
    );
    expect(told).toContain('"link iMessage"');
    expect(told).not.toMatch(/PAIR \d/u);
    // The same for a yes with a change that names another chat, and a yes that could not start.
    expect(await note({ offered: { offer, reply: { kind: "change" } } })).toBe(
      told
    );
    expect(
      await note({ offered: { offer, reply: { kind: "run", pick: 1 } } })
    ).toBe(told);
    // A spoken answer, which code does not read (CC1), finds the offer on what was said last,
    // however late; typed words that found no offer, or another offer, are told nothing of it.
    await lapse(offered);
    expect(await note({ spoken: true })).toBe(told);
    expect(await note({})).toBeUndefined();
    const [kept] = await database
      .select()
      .from(offers)
      .where(eq(offers.id, offer.id));
    if (!kept) throw new Error("no offer row");
    expect(
      await note({
        offered: {
          offer: { ...kept, action: "tool", tool: "schedules-create" },
          reply: { kind: "other" },
        },
      })
    ).toBeUndefined();
  });
});

describe("the message an app's connect code resumes (OLK8 with MZ2; SXR24)", () => {
  // A code from their chat that connected Outlook through the connection service resumes the turn
  // that was waiting, and where one reply holds its fixed line is held to ride that turn's one
  // message (inbound's `sayOutOfBand`, `ride: "turn"`): a line held to ride, so the offer stays off.
  it("never carries the iMessage line, and says it is connected in the turn's one message", async () => {
    const connecting = await someone();
    const turn = await turnOf(connecting, "482913");
    expect(oneReplyIn(turn.market)).toBe(true);
    const connected = controlPlane.copy.connect.apps.confirmed.replaceAll(
      "{{app}}",
      "Outlook"
    );
    expect(connected).toContain("Done, Outlook is connected.");
    // As inbound sends it, with the code's own key and nothing of the turn's.
    await sendOwed({
      ride: "turn",
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:code`,
      body: connected,
      bubbles: [connected],
      retryFailed: true,
    });
    const sent = await replied(
      turn,
      "You have three new mails since this morning."
    );
    expect(sent.some(({ words }) => words.includes(offerLine))).toBe(false);
    expect(outcome()).toBe("reply_carries");
    expect(await offerOf(turn)).toBeUndefined();
    expect(await offeredAt(connecting)).toBeNull();
    expect(sent.map(({ words }) => words).join("\n")).toContain(connected);
  });
});

/** Every button a reply's sends carried, by its label. */
const tapsOf = (sent: readonly { readonly buttons: readonly string[] }[]) =>
  sent.flatMap(({ buttons }) => buttons);

describe("a turn's own offer under a reply cut short (LQC11, the LQC cold check)", () => {
  const offerOn = async (turn: TurnAttributes) =>
    keepOfferFor({
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
      draft: {
        source: "turn",
        action: "tool",
        tool: "schedules-create",
        label: "a reminder",
        line: "Want me to set that for 9?",
        slots: { at: "2026-11-28T09:00:00+11:00" },
      },
    });

  it("rides under the words that end on it", async () => {
    const who = await someone();
    const turn = await turnOf(who, "remind me to call the bank");
    await offerOn(turn);
    const sent = await replied(turn, "Noted. Want me to set that for 9?");
    expect(tapsOf(sent)).toEqual([
      controlPlane.copy.errands.buttonYes,
      controlPlane.copy.errands.buttonNo,
    ]);
  });

  it("never rides under 'Want the rest?', where the cut held the offer back", async () => {
    state.restExtra = true;
    onTestFinished(() => {
      state.restExtra = false;
    });
    const who = await someone();
    const turn = await turnOf(who, "remind me to call the bank");
    await offerOn(turn);
    const long = Array.from(
      { length: 12 },
      (_, index) =>
        `Bank ${String(index)} opens at nine on weekdays and closes at five, and its phone line is busiest on Monday mornings.`
    ).join(" ");
    const sent = await replied(turn, `${long} Want me to set that for 9?`);
    const words = sent.map(({ words: text }) => text).join("\n");
    expect(words).toContain(controlPlane.copy.overflowHint);
    expect(tapsOf(sent)).toEqual([]);
  });
});
