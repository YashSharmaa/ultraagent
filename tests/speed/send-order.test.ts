/**
 * C5 of the beta-one plan (fix-list F14, reply speed): the send's independent reads together, its
 * writes in order. Decisions BOB1, BOB6, BOB7 and BOB8.
 *
 * The span is `eve_first_text` to `first_delivered`: `deliverText` (outbound.ts) and `sendOwed`
 * (delivery.ts). On the founders' own chat turns it was 700 ms at the median and 1,523 ms at the
 * p90 (read by hand, 11 turns), against about 140 ms in the speed lane. This file:
 *
 * 1. Measures the send's own code on fakes with the sub-span timer: every read and write it awaits,
 *    one after another or together, and how many database round trips stand on its critical path.
 *    The numbers go to `$LOCAL_STATE_DIR/d4b-send-sub-spans.json` when that is set, for d4a's
 *    table, and are printed.
 * 2. Holds what C5 may never change, which passes today: the outbound row is reserved before the
 *    channel is asked, the channel once, and a stale reply, a reply whose incognito window ended
 *    and a reply the check holds still never reach the channel, nor attach an offer.
 * 3. Asks what C5 would change, which fails today: the reads that depend on nothing written in the
 *    same send run together, and the turn's row is read once, not twice.
 * 4. Measures the typed checks the send waits on (Gate 10's send-time check on a hard day, the
 *    narrow claims check on a claim), to `d4b-send-checks.json`, and holds that each still answers
 *    before a word reaches the channel and that a late send-time check still fails closed.
 *
 * Real SQL on PGlite, the real senders, a fake channel and a fake composition. Made up.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedRegistry } from "@tests/helpers/prompts";
import { adapterRegistry } from "@compose/registry";
import { claimsDoneInWords } from "@core/judge/chat";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ConversationRef } from "@core/ports/channel";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
} from "@db/schema/messaging";
import { incognitoWindows } from "@db/schema/rights";
import { openIncognito } from "@db/services/incognito";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import type * as Messaging from "@db/services/messaging";
import type * as Offers from "@db/services/offers";
import type * as SendBudget from "@db/services/send-budget";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import type * as ChatCheck from "@agent/lib/orchestration/chat-check";
import type * as Keeping from "@agent/lib/rights/keeping";
import { processEnvironment } from "@shared/environment/process";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { spanSummary } from "./sub-span";

/**
 * Phase B sets these once the change is built; until then the "fails today" cases are skipped,
 * not red (phase A landing check, 2026-11-19).
 * - `c5Built`: C5, the send's independent reads together. Ruled out on a developer's machine by BOB6 (the send's
 *   code is about 6 ms and its reads 10 to 20 ms of the founders' 700 ms), so these cases stay
 *   skipped unless the database moves off the host and C5 is built.
 * - `sendStartedBuilt`: BOB7's `send_started` mark in `delivery.ts` `sendOwed`, built in phase B1
 *   (2026-11-19); the cold verifier sets it back on a tree without the mark.
 */
const c5Built = false;
const sendStartedBuilt = true;

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

const hoisted = await vi.hoisted(async () => {
  const { subSpanTimer } = await import("./sub-span");
  return {
    timer: subSpanTimer(),
    /** The stand-in for one database round trip, per call. */
    rtt: { ms: 0 },
    /** The stand-in for the channel's own send, per call. */
    channelMs: { ms: 0 },
    holds: { reply: false },
    /** The stand-in for one typed check's round trip (the send-time check, the claims check). */
    judgeMs: { ms: 0 },
    /** The next typed check fails at once, as one past its limit does, and the one after answers. */
    lateOnce: { on: false },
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
// The database reads and writes the send awaits, by the service's own names, each a round trip.
vi.mock("@db/services/messaging", async (original) => {
  const real = await original<typeof Messaging>();
  const { time } = hoisted.timer;
  const trip = hoisted.rtt;
  return {
    ...real,
    newestInboundId: time("newestInboundId", real.newestInboundId, trip),
    turnDeliveryState: time("turnDeliveryState", real.turnDeliveryState, trip),
    readConversationTurn: time(
      "readConversationTurn",
      real.readConversationTurn,
      trip
    ),
    reserveOutboundMessage: time(
      "reserveOutboundMessage",
      real.reserveOutboundMessage,
      trip
    ),
    finishOutboundMessage: time(
      "finishOutboundMessage",
      real.finishOutboundMessage,
      trip
    ),
    stampSendAttempt: time("stampSendAttempt", real.stampSendAttempt, trip),
    readNoticeState: time("readNoticeState", real.readNoticeState, trip),
    recordNotice: time("recordNotice", real.recordNotice, trip),
    findIdentityForConversation: time(
      "findIdentityForConversation",
      real.findIdentityForConversation,
      trip
    ),
    providerIdsOfTurn: time("providerIdsOfTurn", real.providerIdsOfTurn, trip),
    bodiesOfTurn: time("bodiesOfTurn", real.bodiesOfTurn, trip),
  };
});
vi.mock("@db/services/offers", async (original) => {
  const real = await original<typeof Offers>();
  const { time } = hoisted.timer;
  return {
    ...real,
    offerOfTurn: time("offerOfTurn", real.offerOfTurn, hoisted.rtt),
    attachTurnOffer: time("attachTurnOffer", real.attachTurnOffer, hoisted.rtt),
  };
});
vi.mock("@db/services/send-budget", async (original) => {
  const real = await original<typeof SendBudget>();
  const { time } = hoisted.timer;
  return {
    ...real,
    ridersOf: time("ridersOf", real.ridersOf, hoisted.rtt),
    claimRiders: time("claimRiders", real.claimRiders, hoisted.rtt),
  };
});
vi.mock("@agent/lib/rights/keeping", async (original) => {
  const real = await original<typeof Keeping>();
  return {
    ...real,
    // Timed only: it reads the database only for a turn in incognito, through its own read.
    incognitoEndedSinceTurn: hoisted.timer.time(
      "incognitoEndedSinceTurn",
      real.incognitoEndedSinceTurn
    ),
  };
});
vi.mock("@agent/lib/orchestration/chat-check", async (original) => {
  const real = await original<typeof ChatCheck>();
  return {
    ...real,
    // The check's own verdict, or a hold where a case asks for one.
    holdsThisReply: hoisted.timer.time(
      "holdsThisReply",
      (...args: Parameters<typeof real.holdsThisReply>) =>
        hoisted.holds.reply
          ? Promise.resolve(true)
          : real.holdsThisReply(...args)
    ),
  };
});

const { deliverText } = await import("@agent/lib/messaging/outbound");
const { clearForgottenWords, noteForgottenWords } =
  await import("@agent/lib/messaging/forgotten-words");
const { claimsWhileWriting } =
  await import("@agent/lib/orchestration/chat-check");

vi.setConfig({ testTimeout: 60_000 });

const client = new PGlite();
const database = drizzle(client);
const declarations = adapterRegistry.map((definition) => definition.handling);

const us = controlPlane.markets.us;
if (!us) throw new Error("no us market");
// The founders' arm (FD1): `internal`, the early first bubble and the full chat check off.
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
          firstBubbleEarly: false,
          replyAtTriage: false,
          judgeChatReplies: false,
        },
      },
    },
  },
  declarations,
  layers: [],
}).plane;

/** What reached the channel, as one entry per call. */
const said: string[] = [];

const channel = {
  policy: () =>
    Promise.resolve({
      canSendFreeform: true,
      canInitiate: "yes" as const,
      budget: { minGapMs: 0 },
    }),
  capabilities: () => Promise.reject(new Error("Not read on this path.")),
  showWorking: () => Promise.resolve({ mode: "native" as const }),
  stopWorking: () => Promise.resolve({ mode: "native" as const }),
  acknowledge: () => Promise.resolve({ mode: "native" as const }),
  say: hoisted.timer.time(
    "say",
    (
      _conversation: ConversationRef,
      bubbles: readonly { readonly text: string }[],
      options: { readonly idempotencyKey: string }
    ) =>
      new Promise<readonly { mode: "native"; id: string }[]>((resolve) => {
        said.push(bubbles.map(({ text }) => text).join("\n\n"));
        setTimeout(() => {
          resolve(
            bubbles.map((_, index) => ({
              mode: "native" as const,
              id: `${options.idempotencyKey}:${String(index)}`,
            }))
          );
        }, hoisted.channelMs.ms);
      })
  ),
};

let people = 0;
let turns = 0;

/**
 * The founders this deployment lists (`INTERNAL_SUBJECTS`), by subject hash: only the people a case
 * makes founders itself, so `isFounder` answers no for everyone else, who stand at `internal` as a
 * closed-beta tester does (CBT2).
 */
const founders = new Set<string>();

/**
 * Someone on Telegram, let in and told what this is an hour ago, and one message of theirs: a
 * tester, or one of the founders where `as` says so.
 */
async function aTurn(
  body: string,
  more: Partial<TurnAttributes> = {},
  as: "tester" | "founder" = "tester"
): Promise<TurnAttributes> {
  people += 1;
  const externalId = `send-order-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  if (as === "founder") founders.add(subjectHash("telegram", externalId));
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
  turns += 1;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `event-${String(turns)}`,
    providerMessageId: `message-${String(turns)}`,
    body,
  });
  const turnKey = `turn-send-order-${String(turns)}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "us",
    stages: {},
    tags: {},
  });
  return {
    channel: "telegram",
    conversationId,
    conversation: { channel: "telegram", conversationId: thread },
    market: "us",
    route: "chat",
    turnKey,
    inboundId: stored.id,
    subjectHash: "f".repeat(16),
    dangerRead: true,
    ...more,
  };
}

/** Two bubbles that claim nothing done, so the narrow claims check asks nothing (KA5). */
const reply =
  "Yes, 3pm works for the call with Sam.\n\nThe dentist is on Thursday at 10, so that morning is busy. Want the afternoon kept clear?";

/** One plain reply sent, with the timer reading only this send. */
async function sendOne(turn: TurnAttributes) {
  hoisted.timer.reset();
  const startedAt = performance.now();
  await deliverText(turn, { partId: "p", phase: "reply", text: reply });
  return performance.now() - startedAt;
}

const writes = [
  "reserveOutboundMessage",
  "attachTurnOffer",
  "claimRiders",
  "recordNotice",
  "stampSendAttempt",
  "finishOutboundMessage",
  "say",
];
const reads = [
  "newestInboundId",
  "turnDeliveryState",
  "readConversationTurn",
  "incognitoEndedSinceTurn",
  "offerOfTurn",
  "ridersOf",
  "readNoticeState",
  "findIdentityForConversation",
];

/** The stand-in typed check: every question answered "no", after `judgeMs`, or late and refused. */
function answeringNo(
  request: { readonly questions: readonly { readonly id: string }[] },
  ctl: { readonly signal?: AbortSignal | undefined }
) {
  return new Promise<{
    answers: readonly { id: string; value: boolean; probability: number }[];
    usage: Record<string, never>;
  }>((resolve, reject) => {
    // Late once on the send-time check alone, which C9 is about, not the claims check beside it.
    if (
      hoisted.lateOnce.on &&
      !request.questions.some(({ id }) => id === "claims_action_not_done")
    ) {
      hoisted.lateOnce.on = false;
      reject(new Error("The check's limit passed."));
      return;
    }
    const timer = setTimeout(() => {
      resolve({
        answers: request.questions.map(({ id }) => ({
          id,
          value: false,
          probability: 0.02,
        })),
        usage: {},
      });
    }, hoisted.judgeMs.ms);
    ctl.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("The check's limit passed."));
    });
  });
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane }) },
    // No operators listed but the founders a case makes: isFounder answers no for a tester (CBT2).
    internalSubjects: () => ({
      hashes: founders,
      subjects: [],
      issues: [],
    }),
    stackFor: () => ({
      channel,
      // A typed check that answers "no" to every question after the stand-in round trip, and gives
      // up when its caller's limit passes, as a vendor call does.
      llm: { decide: hoisted.timer.time("judge", answeringNo) },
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
  await client.close();
});

describe("the send's own code on fakes (measured, for d4a's table)", () => {
  it("the fixture claims nothing done", () => {
    expect(claimsDoneInWords(reply)).toBe(false);
  });

  it("counts the round trips on its critical path, and times its code with none", async () => {
    // With a stand-in round trip, the wall time over it counts the round trips one after another.
    hoisted.rtt.ms = 10;
    const timedWall: number[] = [];
    const summed: number[] = [];
    let calls: readonly string[] = [];
    for (let run = 0; run < 12; run += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as a turn sends.
      const turn = await aTurn("are you free at 3?");
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as a turn sends.
      timedWall.push(await sendOne(turn));
      summed.push(hoisted.timer.summedMs([...reads, ...writes]));
      calls = hoisted.timer.calls().map((call) => call.name);
    }
    // With none, what the send's own code costs on this machine.
    hoisted.rtt.ms = 0;
    const codeOnly: number[] = [];
    for (let run = 0; run < 60; run += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as a turn sends.
      const turn = await aTurn("are you free at 3?");
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as a turn sends.
      codeOnly.push(await sendOne(turn));
    }
    const wall = spanSummary(timedWall);
    const reading = {
      what: "deliverText of a plain two-bubble chat reply, founders' arm, PGlite, fake channel answering at once",
      calls,
      roundTripMs: 10,
      wallWithRoundTripsMs: wall,
      // What the stand-in trips added to the wall, over one trip: those awaited one after another.
      roundTripsOnCriticalPath: Math.round(
        ((wall.p50 ?? 0) - (spanSummary(codeOnly).p50 ?? 0)) / 10
      ),
      roundTripsSummedMs: spanSummary(summed),
      codeOnlyMs: spanSummary(codeOnly),
    };
    // The measurement this case exists to print.
    console.info(`d4b-send-sub-spans ${JSON.stringify(reading)}`);
    const out = processEnvironment().LOCAL_STATE_DIR;
    if (out !== undefined && out !== "") {
      mkdirSync(out, { recursive: true });
      writeFileSync(
        join(out, "d4b-send-sub-spans.json"),
        `${JSON.stringify(reading, null, 2)}\n`
      );
    }
    expect(said.length).toBeGreaterThanOrEqual(72);
    expect(calls).toContain("say");
  });
});

describe("what C5 may never change (passes today)", () => {
  it("reserves the outbound row before the channel is asked, and asks it once", async () => {
    hoisted.rtt.ms = 2;
    const turn = await aTurn("are you free at 3?");
    const before = said.length;
    await sendOne(turn);
    expect(said.length - before).toBe(1);
    const order = hoisted.timer.order(writes);
    expect(order.indexOf("reserveOutboundMessage")).toBe(0);
    expect(order.indexOf("say")).toBeGreaterThan(0);
    // The row is finished only after the channel answered.
    const say = hoisted.timer.calls().find(({ name }) => name === "say");
    const finished = hoisted.timer
      .calls()
      .filter(({ name }) => name === "finishOutboundMessage");
    for (const call of finished) {
      expect(call.startedAt).toBeGreaterThanOrEqual(say?.endedAt ?? 0);
    }
  });

  it("drops a stale reply, keeps it as unseen, and never asks the channel or attaches an offer", async () => {
    hoisted.rtt.ms = 2;
    const turn = await aTurn("are you free at 3?");
    await storeInboundMessage(database, {
      conversationId: turn.conversationId,
      channel: "telegram",
      providerEventId: `event-newer-${turn.turnKey}`,
      providerMessageId: `message-newer-${turn.turnKey}`,
      body: "actually make it 4",
    });
    const before = said.length;
    await sendOne(turn);
    expect(said.length).toBe(before);
    expect(hoisted.timer.started("attachTurnOffer")).toBe(false);
    expect(hoisted.timer.started("say")).toBe(false);
    const kept = await database
      .select({ status: conversationMessages.status })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, turn.conversationId),
          eq(conversationMessages.direction, "out")
        )
      );
    expect(kept.map(({ status }) => status)).toEqual(["suppressed"]);
  });

  it("drops a reply whose incognito window ended, and never asks the channel", async () => {
    hoisted.rtt.ms = 2;
    // Incognito with no window open reads as ended (`incognitoEndedSinceTurn`).
    const turn = await aTurn("are you free at 3?", { incognito: true });
    const before = said.length;
    await sendOne(turn);
    expect(said.length).toBe(before);
    expect(hoisted.timer.started("incognitoEndedSinceTurn")).toBe(true);
    expect(hoisted.timer.started("reserveOutboundMessage")).toBe(false);
  });

  it("sends nothing of a reply the check holds, and reads nothing for the send", async () => {
    hoisted.rtt.ms = 2;
    hoisted.holds.reply = true;
    try {
      const turn = await aTurn("did you book it?");
      const before = said.length;
      await sendOne(turn);
      expect(said.length).toBe(before);
      expect(hoisted.timer.started("reserveOutboundMessage")).toBe(false);
      expect(hoisted.timer.started("offerOfTurn")).toBe(false);
    } finally {
      hoisted.holds.reply = false;
    }
  });
});

describe("what C5 would change (fails today)", () => {
  it.skipIf(!c5Built)(
    "fails today: the reads that depend on nothing written in this send run together",
    async () => {
      hoisted.rtt.ms = 10;
      const turn = await aTurn("are you free at 3?");
      await sendOne(turn);
      // The offer's read and the notice's read wait on no write of this send, and today each waits
      // for the reads before it.
      expect({
        offerBesideTheDropReads: hoisted.timer.overlapped(
          "offerOfTurn",
          "turnDeliveryState"
        ),
        noticeBesideTheDropReads: hoisted.timer.overlapped(
          "readNoticeState",
          "turnDeliveryState"
        ),
      }).toEqual({
        offerBesideTheDropReads: true,
        noticeBesideTheDropReads: true,
      });
    }
  );

  it.skipIf(!c5Built)(
    "fails today: a plain reply's send reads the turn's row once",
    async () => {
      hoisted.rtt.ms = 2;
      const turn = await aTurn("are you free at 3?");
      await sendOne(turn);
      const rowReads = hoisted.timer
        .calls()
        .filter(({ name }) => name === "readConversationTurn").length;
      expect(rowReads).toBe(1);
    }
  );
});

describe("what the founders' own send can be split by (fails today)", () => {
  it.skipIf(!sendStartedBuilt)(
    "fails today: the turn's row marks when the channel was asked, between the reply's completion and its first bubble",
    async () => {
      hoisted.rtt.ms = 2;
      // The channel's own send takes a while, as Telegram's does from a developer's machine.
      hoisted.channelMs.ms = 60;
      try {
        const turn = await aTurn("are you free at 3?");
        await sendOne(turn);
        // The marks are written without waiting; read once they are all there.
        const stages = await vi.waitFor(async () => {
          const [row] = await database
            .select({ stages: conversationTurns.stages })
            .from(conversationTurns)
            .where(eq(conversationTurns.turnKey, turn.turnKey));
          expect(row?.stages.first_delivered).toBeDefined();
          expect(row?.stages.reply_completed).toBeDefined();
          return row?.stages ?? {};
        });
        // Today the 700 ms the founders' send took at the median cannot be split into our code and
        // the channel's round trip: nothing is marked between these two.
        const asked = stages.send_started;
        expect(asked).toBeDefined();
        expect(asked ?? 0).toBeGreaterThanOrEqual(stages.reply_completed ?? 0);
        expect(
          (stages.first_delivered ?? 0) - (asked ?? 0)
        ).toBeGreaterThanOrEqual(50);
      } finally {
        hoisted.channelMs.ms = 0;
      }
    }
  );
});

describe("send_started keeps its first write, as first_delivered does (BOB7, M25)", () => {
  it.skipIf(!sendStartedBuilt)(
    "a turn that sends a second part (an early first bubble, then the rest) keeps the moment the first was asked",
    async () => {
      hoisted.rtt.ms = 2;
      const turn = await aTurn("are you free at 3?");
      await deliverText(turn, {
        partId: "p-first",
        phase: "reply",
        text: "Yes, 3pm works for the call with Sam.",
        early: true,
      });
      const first = await vi.waitFor(async () => {
        const [row] = await database
          .select({ stages: conversationTurns.stages })
          .from(conversationTurns)
          .where(eq(conversationTurns.turnKey, turn.turnKey));
        expect(row?.stages.send_started).toBeDefined();
        return row?.stages.send_started ?? 0;
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      await deliverText(turn, {
        partId: "p",
        phase: "reply",
        text: "The dentist is on Thursday morning. Want the afternoon kept clear?",
        spent: { bubbles: 1, words: 8 },
      });
      // The second send's mark is written without waiting: give it time to land, then read.
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      const [row] = await database
        .select({ stages: conversationTurns.stages })
        .from(conversationTurns)
        .where(eq(conversationTurns.turnKey, turn.turnKey));
      expect(row?.stages.send_started).toBe(first);
    }
  );
});

/**
 * Each case's person is one of the founders, on the founders' arm, so no periodic notice is folded
 * into the bubble whatever the hour (DN1, DN2), and its exact words are the bubble's own. Since
 * CBT2 a tester at `internal` is told, and one told an hour ago with nowhere said owes the daily
 * line whenever that hour crossed a midnight in a zone they could be in (V7): 05:30 to 06:30,
 * 13:30 to 14:30 and 21:30 to 22:30 IST, where these cases failed on a product doing as decided.
 */
describe("with a first bubble sent early, every later bubble still meets forget and incognito at its own send (C1 step 2)", () => {
  const bubble = "Yes, that works for the call with Sam.";
  const rest =
    "Sam's dentist is on Thursday morning. Want the afternoon kept clear?";

  it("a forget asked between the bubble and the rest takes its words out of the rest", async () => {
    hoisted.rtt.ms = 2;
    const turn = await aTurn("are you free at 3?", {}, "founder");
    await deliverText(turn, {
      partId: "p-first",
      phase: "reply",
      text: bubble,
      early: true,
    });
    expect(said.at(-1)).toBe(bubble);
    noteForgottenWords(turn.turnKey, ["Sam"]);
    try {
      await deliverText(turn, {
        partId: "p",
        phase: "reply",
        text: rest,
        spent: { bubbles: 1, words: 7 },
      });
      expect(said.at(-1)).toBeDefined();
      expect(said.at(-1)).not.toMatch(/Sam/u);
    } finally {
      clearForgottenWords(turn.turnKey);
    }
  });

  it("an incognito window that ends between the bubble and the rest drops the rest, never sent", async () => {
    hoisted.rtt.ms = 2;
    const turn = await aTurn(
      "are you free at 3?",
      { incognito: true },
      "founder"
    );
    const [owner] = await database
      .select({ userId: conversations.userId })
      .from(conversations)
      .where(eq(conversations.id, turn.conversationId));
    await openIncognito(database, {
      conversationId: turn.conversationId,
      userId: owner?.userId ?? "",
      subjectHash: turn.subjectHash,
    });
    await deliverText(turn, {
      partId: "p-first",
      phase: "reply",
      text: bubble,
      early: true,
    });
    expect(said.at(-1)).toBe(bubble);
    const before = said.length;
    await database
      .update(incognitoWindows)
      .set({ endedAt: new Date() })
      .where(eq(incognitoWindows.conversationId, turn.conversationId));
    await deliverText(turn, {
      partId: "p",
      phase: "reply",
      text: rest,
      spent: { bubbles: 1, words: 7 },
    });
    expect(said.length).toBe(before);
  });
});

/**
 * The typed checks the send waits on, on the founders' arm (`internal`): Gate 10's send-time check
 * on a hard day's reply (`checkAtSend`, `sendTimeCheck.waitMs` 1,500) and the narrow claims check,
 * asked of every plain reply with words since WGM1 (`holdsThisReply`, begun while writing by
 * `claimsWhileWriting` where the words read as a claim). On the held chat route the words reach the agent only once the reply is
 * whole, so a check begun "while writing" begins at `eve_first_text`, and its whole round trip
 * stands inside the founders' `send` span (`eve_first_text` to `first_delivered`, 700 ms p50).
 * Measured here with a stand-in round trip; neither check is changed, skipped or moved by anything
 * this file asks for (decision BOB8).
 */
describe("the typed checks the send waits on (measured, and what may never change)", () => {
  const judgeTripMs = 150;
  // The second sentence passes the always-on lists ("you doing okay after all that?" is Gate 10's
  // own example), and a reply's time or name is a detail the check never asks about.
  const hardDay =
    "That sounds like a lot this week. You doing okay after all that?";
  const claim = "Done, I've moved the 3pm call with Sam to Friday.";
  const hardDayClaim =
    "That sounds like a lot this week. Done, I've moved the 3pm call with Sam to Friday.";

  /** One reply sent as the channel sends it: the claims check begun at its first words, then the send. */
  async function sendChecked(text: string, more: Partial<TurnAttributes>) {
    const turn = await aTurn("can you move my 3pm?", more);
    hoisted.timer.reset();
    const before = said.length;
    const startedAt = performance.now();
    // channel.ts, "content.delta": the first words of the text part, here the whole reply in one
    // delta, the best case (WGM3: the held chat route replays the vendor's deltas one by one).
    claimsWhileWriting(turn, "p", text, true);
    await deliverText(turn, { partId: "p", phase: "reply", text });
    const judged = hoisted.timer.calls().filter(({ name }) => name === "judge");
    const say = hoisted.timer.calls().find(({ name }) => name === "say");
    return {
      wallMs: performance.now() - startedAt,
      judged,
      say,
      sent: said.slice(before).join("\n\n"),
    };
  }

  it("the fixtures: only the claims read as a claim, which begins their check early", () => {
    expect(claimsDoneInWords(hardDay)).toBe(false);
    expect(claimsDoneInWords(claim)).toBe(true);
    expect(claimsDoneInWords(hardDayClaim)).toBe(true);
  });

  it("counts the checks' round trips on the send's critical path, case by case", async () => {
    hoisted.rtt.ms = 0;
    hoisted.judgeMs.ms = judgeTripMs;
    const cases = [
      { name: "plain", text: reply, more: {} },
      { name: "hard_day", text: hardDay, more: { eqMode: "care" as const } },
      { name: "claim", text: claim, more: {} },
      {
        name: "hard_day_claim",
        text: hardDayClaim,
        more: { eqMode: "care" as const },
      },
    ];
    const walls = new Map<string, number[]>();
    const checks = new Map<string, number>();
    try {
      for (const one of cases) {
        for (let run = 0; run < 12; run += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as a turn sends.
          const sent = await sendChecked(one.text, one.more);
          walls.set(one.name, [...(walls.get(one.name) ?? []), sent.wallMs]);
          checks.set(one.name, sent.judged.length);
        }
      }
    } finally {
      hoisted.judgeMs.ms = 0;
    }
    const plainP50 = spanSummary(walls.get("plain") ?? []).p50 ?? 0;
    const reading = {
      what: "deliverText on the founders' arm, a typed check answering no after a stand-in trip, PGlite with no stand-in database trip, fake channel answering at once",
      judgeTripMs,
      cases: cases.map(({ name }) => {
        const wall = spanSummary(walls.get(name) ?? []);
        return {
          name,
          checksAsked: checks.get(name),
          wallMs: wall,
          // What the stand-in trips added over a plain reply, in trips one after another.
          checkTripsOnCriticalPath: Math.round(
            ((wall.p50 ?? 0) - plainP50) / judgeTripMs
          ),
        };
      }),
    };
    console.info(`d4b-send-checks ${JSON.stringify(reading)}`);
    const out = processEnvironment().LOCAL_STATE_DIR;
    if (out !== undefined && out !== "") {
      mkdirSync(out, { recursive: true });
      writeFileSync(
        join(out, "d4b-send-checks.json"),
        `${JSON.stringify(reading, null, 2)}\n`
      );
    }
    // Every plain reply asks the claims check (WGM1), and a hard day's reply the send-time check
    // beside it: one trip on a plain reply's critical path where there was none.
    expect(Object.fromEntries(checks)).toEqual({
      plain: 1,
      hard_day: 2,
      claim: 1,
      hard_day_claim: 2,
    });
  });

  it("guard: a hard day's reply reaches the channel only after the send-time check answered", async () => {
    hoisted.judgeMs.ms = 40;
    try {
      const sent = await sendChecked(hardDay, { eqMode: "care" });
      // The send-time check and, since WGM1, the claims check beside it.
      expect(sent.judged).toHaveLength(2);
      const lastCheck = Math.max(...sent.judged.map(({ endedAt }) => endedAt));
      expect(sent.say?.startedAt ?? 0).toBeGreaterThanOrEqual(lastCheck);
    } finally {
      hoisted.judgeMs.ms = 0;
    }
  });

  it("guard: a late send-time check takes the unprompted question out and keeps the rest (fail closed)", async () => {
    // Past `sendTimeCheck.waitMs`, so the check gives up.
    hoisted.judgeMs.ms = 1700;
    try {
      const sent = await sendChecked(hardDay, { eqMode: "care" });
      expect(sent.sent).toContain("That sounds like a lot this week.");
      expect(sent.sent).not.toContain("You doing okay");
    } finally {
      hoisted.judgeMs.ms = 0;
    }
  });

  it("a send-time check that was late once is asked again, and its clear no keeps the question (C9)", async () => {
    hoisted.lateOnce.on = true;
    try {
      const sent = await sendChecked(hardDay, { eqMode: "care" });
      // Failed before: the one late answer took the question out unasked again. The send-time
      // check twice, and the claims check once (WGM1).
      expect(sent.judged).toHaveLength(3);
      expect(sent.sent).toContain("You doing okay");
    } finally {
      hoisted.lateOnce.on = false;
    }
  });

  it("guard: a claiming reply reaches the channel only after the claims check answered, asked once", async () => {
    hoisted.judgeMs.ms = 40;
    try {
      const sent = await sendChecked(claim, {});
      expect(sent.judged).toHaveLength(1);
      expect(sent.say?.startedAt ?? 0).toBeGreaterThanOrEqual(
        sent.judged[0]?.endedAt ?? Number.POSITIVE_INFINITY
      );
    } finally {
      hoisted.judgeMs.ms = 0;
    }
  });

  it("guard: where both apply, the two checks run together and the channel waits for both", async () => {
    hoisted.judgeMs.ms = 60;
    try {
      const sent = await sendChecked(hardDayClaim, { eqMode: "care" });
      expect(sent.judged).toHaveLength(2);
      expect(hoisted.timer.overlapped("judge", "judge")).toBe(true);
      const lastCheck = Math.max(...sent.judged.map(({ endedAt }) => endedAt));
      expect(sent.say?.startedAt ?? 0).toBeGreaterThanOrEqual(lastCheck);
    } finally {
      hoisted.judgeMs.ms = 0;
    }
  });
});
