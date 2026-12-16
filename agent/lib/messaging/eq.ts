/**
 * The EQ round's conversation read on the path a message takes (plan section 2): the shape a reply
 * takes, what holds after it, and what is counted. Every decision is `core/turn/eq/modes.ts`; this
 * only gathers what it reads, when the turn's note is built, and acts on what it says.
 *
 * Nothing commercial reads any of this (EQ18). The mode is counted only as a day count per market
 * (EQ17), and never written to memory, a turn's tags, a cost row or a telemetry point (EQ3).
 */
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import {
  eqCountOf,
  eqModeOf,
  gravelyHit,
  keepsAsk,
  objectsToFollowUp,
} from "@core/turn/eq/modes";
import type { EqRead, NeedsReading } from "@core/turn/eq/modes";
import { quickFeatures } from "@core/turn/questions";
import { db } from "@db";
import type { ConversationRef } from "@core/ports/channel";
import { sentFirstKindOf, sentFirstSince } from "@db/services/proactive";
import { holdWarmth, warmthHeldFor } from "@db/services/warmth-hold";
import { countEqDay } from "../eq/counts";
import { objectionStop, objectionWindowMs } from "../proactive/checkins";
import { sendOwed } from "./delivery";
import type { NeedsState } from "./reacting";
import { logFailure } from "./trace";

/** Whether a market asks the EQ read and gives a reply its mode (`features.eqModes`). */
export function eqModesOn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features[quickFeatures.eq] === true;
}

/**
 * Whether grave news on a turn holds unasked warmth here: where the read is on, or where follow-ups
 * after moments are, which is what the hold holds back (EQ19).
 */
export function warmthHoldsHere(plane: ControlPlane, market: string) {
  const features = ownEntry(plane.markets, market)?.features;
  return (
    features?.[quickFeatures.eq] === true || features?.momentFollowUps === true
  );
}

/** What one turn's read came to, for its note, its attributes and its counts. */
export interface TurnEq {
  readonly read: EqRead;
  /** Unasked warmth waits (EQ19). */
  readonly warmthHeld: boolean;
  /** They asked something, or nobody read whether they did (section 2.4). */
  readonly asks: boolean;
  /** What the later half read, where it was in when the note was built. */
  readonly needs?: NeedsReading | undefined;
}

/**
 * The read for a turn, at the moment its note is built (section 2.2). A crisis turn is `held`
 * wherever this runs, the EQ read on or off, so the send-time layer leaves its words alone. With
 * the read off, nothing else is said. Something passed on from someone else says nothing about
 * what they want from the reply, so it reads as plain.
 */
export async function readTurnEq(input: {
  readonly on: boolean;
  readonly market: string;
  readonly userId: string;
  readonly crisis: boolean;
  readonly personaOff: boolean;
  readonly inGroup: boolean;
  readonly carriesForward: boolean;
  /** Undefined where no handler triaged this burst, such as one a sweep recovered. */
  readonly needs: NeedsState | undefined;
  readonly dangerClear: boolean;
  readonly now: number;
}): Promise<TurnEq> {
  if (input.crisis) {
    return { read: { mode: "held" }, warmthHeld: false, asks: true };
  }
  if (!input.on) return { read: {}, warmthHeld: false, asks: true };
  // A hold nobody could read is a hold: nobody misses warmth they never expected (EQ19).
  const warmth = await warmthHeldFor(db, {
    userId: input.userId,
    now: input.now,
  });
  const state = input.needs ?? { outcome: "not_asked" };
  const needs: NeedsReading | undefined = input.carriesForward
    ? {}
    : state.outcome === "answered"
      ? (state.needs ?? {})
      : state.outcome === "not_asked"
        ? {}
        : undefined;
  const read = eqModeOf({
    crisis: false,
    personaOff: input.personaOff,
    inGroup: input.inGroup,
    needs,
    dangerClear: input.dangerClear,
    warmthHeld: warmth.held,
  });
  // A turn nothing read is not a reading of anyone, and is not counted as one.
  if (state.outcome !== "not_asked") countRead(read, input.market);
  return { read, warmthHeld: warmth.held, asks: keepsAsk(needs), needs };
}

/**
 * The day counts, and nothing else: no subject, no trace, no time of day (EQ17). Never awaited by
 * anyone waiting on the reply, and never thrown.
 */
function countRead(read: EqRead, market: string) {
  const code = eqCountOf(read);
  if (code !== undefined) void countEqDay({ name: "eq.mode", code, market });
  if (read.ties) void countEqDay({ name: "eq.ties", code: "added", market });
}

/**
 * Grave news in their own life holds unasked warmth for 7 days (EQ19), read once the later half
 * lands, which can be after the reply has gone. A later half that fails outright holds too, since
 * nobody misses a line they never expected; a late one does not, since it still lands. Nothing is
 * held from a group, a market without the persona, or words passed on from someone else.
 */
export function holdAfterGraveNews(input: {
  readonly on: boolean;
  readonly userId: string;
  /**
   * Our id for the chat it was read in, so forgetting that chat takes the hold (finding 270).
   * Required: a hold that named none would outlive a forget of its chat (S3, B2V8).
   */
  readonly conversationId: string;
  readonly personaOff: boolean;
  readonly inGroup: boolean;
  readonly carriesForward: boolean;
  readonly landed: Promise<NeedsState> | undefined;
}) {
  if (
    !input.on ||
    !input.landed ||
    input.personaOff ||
    input.inGroup ||
    input.carriesForward
  ) {
    return;
  }
  const { landed, userId, conversationId } = input;
  void (async () => {
    const state = await landed;
    const holds =
      state.outcome === "failed" ||
      (state.outcome === "answered" &&
        state.needs !== undefined &&
        gravelyHit(state.needs));
    if (holds) {
      await holdWarmth(db, { userId, now: Date.now(), conversationId });
    }
  })().catch((cause: unknown) => {
    logFailure("warmth hold", cause);
  });
}

/**
 * Whether what they just said objects to a follow-up we sent them first within a day (section
 * 3.6): the read says so, and a follow-up after a moment is the last thing that went.
 */
async function objectsToLastFollowUp(input: {
  readonly conversationId: string;
  readonly needs: NeedsReading | undefined;
  readonly now: number;
}) {
  if (!objectsToFollowUp(input.needs)) return false;
  const sent = await sentFirstSince(db, {
    conversationId: input.conversationId,
    limit: 3,
    notBefore: new Date(input.now - objectionWindowMs),
  });
  return sent.at(-1)?.kind === "moment";
}

/**
 * A cold reply to a follow-up is a stop (review-safety S16; EQ7). Read when the turn's note is
 * built, it takes check-ins back through F's `objectionStop`, and the turn still answers what they
 * said and ends with the fixed line this gives back. Undefined when nothing was stopped.
 */
export async function objectionOnTurn(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly needs: NeedsReading | undefined;
  readonly now: number;
}) {
  if (!(await objectsToLastFollowUp(input))) return undefined;
  const stopped = await objectionStop(db, {
    userId: input.userId,
    conversationId: input.conversationId,
    via: "reply",
    now: input.now,
  });
  return stopped.stopped ? stopped.line : undefined;
}

/**
 * The same, for an objection read only once the later half landed, after the turn's note went:
 * the reply cannot end with the line any more, so it goes after it, once, on its own.
 */
export function objectionWhenLanded(input: {
  readonly on: boolean;
  readonly userId: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly turnKey: string;
  /** What the note was built with: an objection read then was already acted on. */
  readonly readAtNote: NeedsState | undefined;
  readonly landed: Promise<NeedsState> | undefined;
}) {
  if (!input.on || !input.landed || input.readAtNote?.outcome === "answered") {
    return;
  }
  const { landed } = input;
  void (async () => {
    const state = await landed;
    if (state.outcome !== "answered") return;
    const line = await objectionOnTurn({
      userId: input.userId,
      conversationId: input.conversationId,
      needs: state.needs,
      now: Date.now(),
    });
    if (line === undefined) return;
    await sendOwed({
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subjectHash,
      key: `${input.turnKey}:checkins-objection`,
      body: line,
      bubbles: [line],
    });
  })().catch((cause: unknown) => {
    logFailure("check-ins objection", cause);
  });
}

/**
 * A 👎 on a follow-up after a moment, within a day of it, takes check-ins back (section 3.6). It
 * has no turn, so F's `objectionStop` sends the fixed line itself. Any reaction on one within that
 * day is E12's "share with a reaction", a day count (`eq.followup` / `reacted`, EQ17, EQ63). A
 * reaction on anything else, or one a day late, is only the signal it always was.
 */
export async function stopOnDislikedFollowUp(input: {
  readonly tag: string;
  readonly target: {
    readonly idempotencyKey: string | null;
    readonly createdAt: Date;
    readonly userId: string;
    readonly conversationId: string;
    readonly market: string;
  };
  readonly now: number;
}) {
  const key = input.target.idempotencyKey;
  if (key === null || sentFirstKindOf(key) !== "moment") return;
  if (input.now - input.target.createdAt.getTime() > objectionWindowMs) return;
  void countEqDay({
    name: "eq.followup",
    code: "reacted",
    market: input.target.market,
  });
  if (input.tag !== "dislike") return;
  await objectionStop(db, {
    userId: input.target.userId,
    conversationId: input.target.conversationId,
    via: "reaction",
    now: input.now,
  });
}
