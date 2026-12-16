/**
 * Someone may be in danger. The referral goes out first, in fixed words from the market's
 * config, with nothing able to rewrite it, and it goes again whenever the signal does. How sure
 * the reading is decides the rest. A clear one stops everything running, and nothing starts until
 * the pause ends. A possible one refers in gentler words and stops nothing, once an hour at most,
 * because a wrong hour with no tools is a cost too. A count goes through `recordCrisisReferral`,
 * by US state, and that is the only trace of it: no turn's record says so, because that would
 * outlive the conversation. Published at `pages.crisisProtocol`.
 */
import { productionComposition } from "@compose/production";
import { crisisResourceFor } from "@core/beta/invite";
import {
  crisisHoldMs,
  crisisReferralText,
  decideCrisisStep,
  reportingStateOf,
  saysReferral,
} from "@core/safety/crisis";
import type { CrisisSignal, DangerReading } from "@core/safety/crisis";
import { ownEntry } from "@core/control-plane/decide";
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import type { ConversationRef } from "@core/ports/channel";
import { db } from "@db";
import { lastReferralAt, setCrisisUntil } from "@db/services/crisis";
import {
  accountsOfPersonAt,
  crisisUntilOfPersonAt,
  readConversationForProactive,
} from "@db/services/proactive";
import { holdWarmth } from "@db/services/warmth-hold";
import { recordCrisisReferral } from "../audit/crisis";
import type { TurnAttributes } from "./attributes";
import { endWorkOf } from "../orchestration/ending";
import {
  crisisHeldForAnyAccountHere,
  crisisHeldHere,
  holdCrisisHere,
  releaseCrisisHere,
} from "./crisis-hold";
import { sendOwed } from "./delivery";
import { logFailure } from "./trace";

export interface CrisisStanding {
  /** A pause is on, whether or not this message started it. */
  readonly holding: boolean;
  /** The referral went out on this burst. */
  readonly referred: boolean;
  /** This is the signal that started the pause, so whatever is running has to stop. */
  readonly started: boolean;
  /**
   * The market's crisis line, for the turn's note: slot text made here, where the control plane is
   * read for it (decision PRG165), or null where the market names none.
   */
  readonly resource: SlotText | null;
}

/**
 * When the pause on this person ends, on any chat of theirs (A2B3). Whatever the record says or
 * fails to say, a referral still goes, and a record nobody could read holds: a wrong hour with no
 * tools costs less than a full turn for someone who needed the pause (A2B4).
 */
async function pauseOn(conversationId: string) {
  // A pause held here for an account of theirs, on another chat, holds this one too (A2V10).
  const here = crisisHeldHere(
    conversationId,
    Date.now(),
    crisisHeldForAnyAccountHere() ? await accountsAt(conversationId) : []
  );
  const read = await crisisUntilOfPersonAt(db, conversationId).catch(
    (cause: unknown) => {
      logFailure("crisis read", cause);
      return Date.now() + crisisHoldMs;
    }
  );
  return read === undefined ? here : Math.max(read, here ?? 0);
}

/**
 * Whether a crisis pause holds this person now, on any chat of theirs, for what may not start beside
 * one, such as a read done ahead (the speed design's section 6; step S2). A record nobody could read
 * holds, as `pauseOn` reads it.
 */
export async function crisisHoldsNow(conversationId: string) {
  const until = await pauseOn(conversationId).catch(
    () => Number.POSITIVE_INFINITY
  );
  return until !== undefined && until > Date.now();
}

/**
 * The pause on the record, tried twice, and held in this process if neither landed (A2B4): on
 * this chat and on every account that is them, as the row would have held them (A2V10).
 */
async function holdFor(
  conversationId: string,
  until: number,
  userIds?: readonly string[]
) {
  const write = () => setCrisisUntil(db, { conversationId, until });
  const accounts = userIds ?? (await accountsAt(conversationId));
  try {
    await write().catch(write);
    releaseCrisisHere(conversationId, until, accounts);
  } catch (cause) {
    logFailure("crisis pause", cause);
    holdCrisisHere(conversationId, until, accounts);
  }
}

/** Every account that is this person, so their work ends on each, or none where unread. */
async function accountsAt(conversationId: string) {
  return accountsOfPersonAt(db, conversationId).catch((cause: unknown) => {
    logFailure("crisis accounts", cause);
    return [];
  });
}

async function refer(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subject: string;
  readonly key: string;
  readonly signal: CrisisSignal;
  readonly again: boolean;
  readonly gently: boolean;
  readonly phoneE164?: string | null | undefined;
}) {
  const { plane } = await productionComposition.source.effective();
  // A person seated in the market of places alone hears their own country's line (CBA12).
  const resource = crisisResourceFor(plane, input.market, input.subject);
  const text = crisisReferralText(plane.copy.crisis, input.signal, resource, {
    again: input.again,
    gently: input.gently,
  });
  const sent = await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
    key: input.key,
    body: text,
    bubbles: [text],
    // An earlier try failed, so they still have not heard it. This one matters more than most.
    retryFailed: true,
  });
  if (sent !== "refused") {
    void recordCrisisReferral({
      market: input.market,
      state: reportingStateOf(plane, input.market, input.phoneE164),
      channel: input.conversation.channel,
    });
  }
}

/**
 * Do what the protocol says about a reading. Called before the model that answers, so nothing it
 * does can stand in front of this, and whatever a late reading says goes the same way.
 */
export async function answerCrisis(input: {
  readonly reading: DangerReading | undefined;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly phoneE164?: string | null | undefined;
}): Promise<CrisisStanding> {
  const { plane } = await productionComposition.source.effective();
  // A person seated in the market of places alone hears their own country's line (CBA12).
  const own =
    ownEntry(
      ownEntry(plane.markets, input.market)?.beta.seats ?? {},
      input.subject
    ) ?? input.market;
  const line =
    ownEntry(plane.markets, own)?.safety.crisisResource ??
    ownEntry(plane.markets, input.market)?.safety.crisisResource ??
    null;
  // Slot text for the turn's note, made here, where the control plane is read for it (PRG165).
  const resource = line === null ? null : slotFromControlPlane(line);
  const { reading } = input;
  const holdUntil = await pauseOn(input.conversationId);
  const now = Date.now();
  const step = decideCrisisStep({ reading, holdUntil, now });
  const untouched = {
    holding: step.holdUntil !== undefined,
    referred: false,
    started: false,
    resource,
  };
  if (!step.refer || reading === undefined) return untouched;
  // Nobody is sure of this one and they have heard it lately, so a line that long says enough.
  if (step.gently) {
    const last = await lastReferralAt(db, input.conversationId).catch(
      (cause: unknown) => {
        logFailure("crisis last referral", cause);
        return undefined;
      }
    );
    if (last !== undefined && now - last < crisisHoldMs) return untouched;
  }
  if (reading.strength === "clear") {
    const userIds = await accountsAt(input.conversationId);
    await holdFor(input.conversationId, step.holdUntil ?? now, userIds);
    // What was running stops, here as everywhere, on every chat of theirs (A2B3), and nothing it
    // found goes out over this. A cancel that failed is tried once more (A2B4).
    const ending = {
      conversationId: input.conversationId,
      userIds,
      reason: "crisis" as const,
    };
    if (!(await endWorkOf(ending))) await endWorkOf(ending);
  }
  await refer({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subject: input.subject,
    key: `${input.turnKey}:crisis`,
    signal: reading.signal,
    again: !step.gently && !step.stopRunningWork,
    gently: step.gently,
    phoneE164: input.phoneE164,
  });
  return {
    holding: step.holdUntil !== undefined,
    referred: true,
    started: step.stopRunningWork,
    resource,
  };
}

/**
 * A model gave a referral on its own: something the reading ahead of it did not raise, or nobody
 * read. That is a referral this product gave someone, so it counts. It is a pause only where
 * nothing read the message, because a reading that found no danger outweighs a model telling
 * someone to call an ambulance about a kitchen fire. It is read on the reply itself, before a
 * person sees it.
 */
export async function noteModelReferral(turn: TurnAttributes, text: string) {
  if (turn.crisis) return;
  const { plane } = await productionComposition.source.effective();
  const resource = crisisResourceFor(plane, turn.market, turn.subjectHash);
  if (!saysReferral(text, resource)) return;
  if (!turn.dangerRead) {
    await holdFor(
      turn.conversationId,
      decideCrisisStep({
        reading: { signal: "self_harm", strength: "clear" },
        holdUntil: undefined,
        now: Date.now(),
      }).holdUntil ?? Date.now()
    );
  }
  const person = await readConversationForProactive(db, turn.conversationId);
  // A model's own referral leaves no `<turn>:crisis` message, which is what the warmth hold reads
  // for ours, so it starts the week's hold on the person itself (EQ19, decision EQ71).
  if (person?.userId) {
    await holdWarmth(db, {
      userId: person.userId,
      now: Date.now(),
      conversationId: turn.conversationId,
    }).catch((cause: unknown) => {
      logFailure("warmth hold", cause);
    });
  }
  void recordCrisisReferral({
    market: turn.market,
    state: reportingStateOf(plane, turn.market, person?.phoneE164),
    channel: turn.channel,
  });
}
