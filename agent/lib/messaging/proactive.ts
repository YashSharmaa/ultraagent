/**
 * The one way we start a conversation. A reminder someone asked for and the result of a job
 * they set up both come through `reachPerson`, and nothing else in the agent may start one:
 * `tests/agent/messaging/outbound-paths.test.ts` holds that. What it decides is pure, in
 * `core/proactive`. What it adds here is what that decision reads, and what a person's words
 * about being messaged first change, which take effect at once and with no model.
 */
import { productionComposition } from "@compose/production";
import {
  bubbleCap,
  errandMail,
  oneReply,
  people,
  precallNudge,
  secondLook,
} from "@config/settings";
import { secondLookPrefix } from "@core/orchestration/second-look";
import { readsAsHealthFact } from "@core/safety/health";
import { countUsage } from "../usage/count";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import { filesStoreName } from "@core/work/providers";
import { computeNextRun, scheduleTimingSchema } from "@shared/schedules/timing";
import type {
  ButtonRows,
  ConversationRef,
  InboundMessage,
} from "@core/ports/channel";
import {
  dayStartOf,
  decideInitiate,
  heldByDailyCap,
  helpDailyCap,
  helpKindDailyCap,
  stopOutranks,
} from "@core/proactive/decide";
import type { HelpKind } from "@core/proactive/help";
import type {
  InitiateDecision,
  InitiateInput,
  ProactiveKind,
} from "@core/proactive/decide";
import {
  isProactiveResume,
  isProactiveStop,
  proactiveText,
  readsAsPromotion,
} from "@core/proactive/words";
import { isRelayKey } from "@core/circles/relay";
import { scanForCards } from "@core/safety/card-guard";
import { personZone } from "@core/turn/timezone/person";
import {
  decideReplyDelivery,
  hasSomethingToRead,
  withOverflowHint,
} from "@core/turn/delivery";
import { previewAddress } from "@core/turn/link-preview";
import { fillName, guardLinesFor } from "@core/turn/entry";
import { guardOutput } from "@core/turn/output-guard";
import { voiceTrims } from "@core/turn/eq/voice";
import { ageModeNow } from "@core/compliance/blocks";
import { saysReferral } from "@core/safety/crisis";
import {
  composeBubbles,
  composeFull,
  composeSettled,
  settleCase,
  withSentencesWhole,
} from "@core/turn/style-guard";
import { fittingWorkReaction } from "@core/turn/triage";
import {
  asOneMessage,
  oneReplyIn,
  sendsHeldTo,
  wordsHeldBy,
} from "./one-reply";
import type { OpenOffer } from "@core/turn/offer";
import { offerPickButtons } from "@core/living/keys";
import { resultLeaseMs } from "@core/orchestration/result-tries";
import type { OfferDraft } from "@core/errands/model";
import { errandOfSource, keepResultSet } from "@db/services/errands";
import {
  draftOfCard,
  keepOfferFor,
  keyboardOn,
  keyboardRows,
  offerButtonsOf,
  restartOfferOf,
  restartQuestionOf,
  withRestartAsk,
} from "../errands/offers";
import { db } from "@db";
import { pauseOver } from "@db/services/pauses";
import {
  failResultMessage,
  finishOutboundMessage,
  outboundFailed,
  readConversationActivity,
  reserveOutboundMessage,
  retakeResultMessage,
} from "@db/services/messaging";
import { hasWithdrawn } from "@db/services/onboarding";
import {
  countProactiveSent,
  crisisUntilOfPersonAt,
  helpKeyPrefix,
  identitiesOfPerson,
  momentKeyPrefix,
  pauseSchedulesOf,
  pausedSchedulesOf,
  precallKeyPrefix,
  proactiveKeyPrefix,
  readConversationForProactive,
  readLastInbound,
  readProactiveConsent,
  reserveProactivePlace,
  resumeSchedule,
} from "@db/services/proactive";
import { followUpRules } from "@core/proactive/moments";
import { precallCapsFor } from "@core/proactive/precall";
import { checkinsFor, stopCheckinsWithAll } from "../proactive/checkins";
import { crisisHeldHere } from "./crisis-hold";
import { bubblesFrom, cutFrom, cutOf, previewFrom } from "./result-cut";
import type { RideReason } from "@db/services/send-budget";
import { noteConsent } from "../rights/desk";
import { sendOwed } from "./delivery";
import type { OwedSend } from "./delivery";
import { watchIfUrgent } from "./urgent-watch";
import { subjectHash } from "./subject";
import {
  auditLater,
  closeTraceWithoutTurn,
  currentTrace,
  logFailure,
  newTraceId,
  noteStopHeld,
  traceMetric,
  withTrace,
} from "./trace";

export type ReachOutcome =
  | { readonly outcome: "sent" | "deferred" | "refused" }
  /**
   * A person's relayed line whose send threw with nothing to say it did not reach them (LAH1):
   * it may have, so it is never told as lost nor sent again.
   */
  | { readonly outcome: "unclear" }
  /** The watch this line is about is not active (`watch`, core-build, AE127): nothing went. */
  | { readonly outcome: "stopped" }
  /**
   * A watch's line is held for a provider's wait, or is being sent right now (AE133): not known
   * to have gone, so it is asked again at the next look, by the same key.
   */
  | { readonly outcome: "in_hand" }
  | Extract<InitiateDecision, { readonly action: "hold" | "drop" }>;

export interface ReachRequest {
  readonly kind: Exclude<ProactiveKind, "result">;
  /** For help, which kind, since each has its own place in the day. */
  readonly helpKind?: HelpKind | undefined;
  readonly conversationId: string;
  /** What makes this one send, wherever and however often it is tried. */
  readonly key: string;
  readonly text: string;
  /** They named this time themselves. */
  readonly askedForThisTime: boolean;
  /** A worker said this will not wait. */
  readonly urgent?: boolean | undefined;
  /** Epoch ms of when they said they wanted this, so a later stop outranks it, and not an earlier one. */
  readonly requestedAt?: number | undefined;
  /** Epoch ms of when this was meant to go, so one held back can say so. */
  readonly dueAt?: number | undefined;
  /**
   * An answer to a question they sent someone, which they asked us to watch for (ae-r1, critic
   * medium 7): weighed as the result of work they asked for, so our daily cap never holds it, and
   * their quiet hours still do unless `askedForThisTime` or `urgent` says otherwise.
   */
  readonly answerTheyAwait?: true | undefined;
  /**
   * What it offers to do next, kept on the message so a yes, a number or its button runs it in
   * code (CC1): a watch's hit, bound to the total it saw (decision WT4).
   */
  readonly offer?: OpenOffer | undefined;
  /** Its own buttons, such as a chaser's [Send] [Edit] [Later] (WT6). Left out, an offer's. */
  readonly buttons?: ButtonRows | undefined;
  /**
   * One message, whole, its lines kept: a brief, a chaser with its draft, a prep brief, the
   * founders' digest (WT6, WT9). Code settled its shape, so it is not cut into bubbles, and
   * nothing past a text's three is dropped.
   */
  readonly whole?: boolean | undefined;
  /**
   * Any offer, from any source, as the row a yes, a number, a tap or a reaction is read against
   * (decision ER6): help we thought of, a job's ending, a forward's action. Beside `offer`, which is
   * a card's picks, this wins.
   */
  readonly offerDraft?: OfferDraft | undefined;
  /**
   * What goes just before the words, once they are cleared to go and only then: a page watch's
   * before-and-after card (XH4), under a key of its own so a retry never sends it twice.
   */
  readonly beforeText?: (() => Promise<void>) | undefined;
  /**
   * For help of kind `moment`, a line after something that mattered (EQ40): what holds it beyond
   * help's rules, which `decideInitiate` reads afresh like everything else.
   */
  readonly moment?: MomentReach | undefined;
  /**
   * It starts an interaction, so it carries the notice where a state wants one at the start of
   * each (gate 1, B's `OwedSend.opensInteraction`; never at `internal`, DN1).
   */
  readonly opensInteraction?: boolean | undefined;
  /** It may break quiet hours, but waits for a pause in the chat until a latest time (FCV4). */
  readonly holdWhileTalking?: InitiateInput["holdWhileTalking"];
  /**
   * It arrives without a sound where the channel can (`sendOwed`'s `quiet`): a person's line from
   * someone they muted (people messaging, plan 3.3).
   */
  readonly quiet?: boolean | undefined;
  /** A person's request or group card: it waits out quiet hours, where a message goes quietly. */
  readonly holdQuiet?: boolean | undefined;
  /** For a person's line: epoch ms of its first try, so an open turn holds it at most `busyHoldMs`. */
  readonly firstTriedAt?: number | undefined;
  /**
   * A person's line with nothing to say beside what it carries (a GIF sent with no words, DPT3):
   * its row is kept as the line, and no text goes. It counts as sent when what it carries went,
   * which this says once `beforeText` has run.
   */
  readonly wordless?: (() => boolean) | undefined;
  /**
   * The words are someone else's, relayed whole: a reply to mail the assistant sent (C3A3, ruling
   * R5). No promotion screen, no health swap, no voice trims; card details still come out, and
   * quiet hours and the cap hold it as the report it is. Only `tellFiled` sets it.
   */
  readonly theirWords?: boolean | undefined;
  /**
   * The watch this line is about (core-build, AE127): reserved only while it is active, in the
   * step that reserves the line, and its key is the person's across every chat of theirs, so a
   * reply is told once whatever looks at it, and a stop that came first sends nothing.
   */
  readonly watch?: { readonly id: string } | undefined;
  /**
   * A second look's correction of something they act on soon, as code read it (SLK9): past the
   * day's cap and a meeting, never quiet hours.
   */
  readonly soon?: boolean | undefined;
  /**
   * The one listed address whose preview may show, as a result's (CBK12): an address our own code
   * read, on the words' own last line. Left out, none does.
   */
  readonly preview?:
    | { readonly listed: readonly string[]; readonly main?: string | undefined }
    | undefined;
  /** The message it answers, where the channel can thread to it: a second look's source ask. */
  readonly threadTo?: string | undefined;
  /**
   * It goes now or not at all (a second look's message, SLK27): where it would ride with an open
   * turn or wait for a shut window, nothing is written to outbound and it comes back as a hold; a
   * provider's wait refuses it, its row taken back (`OwedSend.nowOrNot`). Nothing of it is ever
   * kept to go later, so whatever its sender decides meanwhile (a stop, a forget) still holds.
   */
  readonly nowOrNot?: boolean | undefined;
}

/** What a follow-up after a moment carries to the decision (`MomentFacts`, less what is read here). */
export interface MomentReach {
  /** They asked to be checked on: their ask is the consent, and only a stop of everything stops it. */
  readonly asked: boolean;
  /** The zones whose quiet hours hold it: their country's for an assumed zone, the event's too (S14). */
  readonly quietIn: readonly string[];
  /** The founders' evening trial lets it through quiet hours until then (EQ9). Epoch ms. */
  readonly eveningUntil?: number | undefined;
}

/** A reminder that went more than this late says so. A minute or two is only a clock. */
const lateAfterMs = 15 * 60 * 1000;

/**
 * Words of ours that go with no turn behind them (a reminder, a report, a job's result), through
 * what a reply's words go through that needs no turn (A2B12): the guard with the persona off
 * where the market has dropped it (`no_personal_memory_no_persona`), and the voice layer's lists
 * that are always on (an unprompted feelings question, a dependency line, a planning note), never
 * its stock ones. What the lists would empty goes as the guard left it, so no empty line goes.
 */
function guardedUnasked(
  plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"],
  market: string,
  words: string
) {
  const entry = ownEntry(plane.markets, market);
  const personaOff =
    entry !== undefined && ageModeNow(entry, Date.now()) !== "full";
  const lines = guardLinesFor(plane, market);
  const { text: guarded } = guardOutput(words, lines, { personaOff });
  const resource = entry?.safety.crisisResource ?? null;
  return voiceTrims(guarded, {
    stock: false,
    opens: true,
    closes: true,
    referral: (sentence) => saysReferral(sentence, resource),
    fixed: [
      lines.honest,
      lines.noFeelings,
      lines.noRelationship,
      lines.noBackstory,
      lines.noLicence,
    ],
    keepSomething: true,
  }).text;
}

/** It is the first thing they read on a lock screen, and nobody asked for an ad. */
function asItMayBeSent(
  plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"],
  market: string,
  request: ReachRequest
) {
  const { scrubbed } = scanForCards(request.text);
  const guarded = guardedUnasked(plane, market, scrubbed);
  // A second look's words were read for health before it was sent, and one that reads as a health
  // fact parked (SLK21): the report's stand-in line would be untrue for a look, so it is never used.
  const { text, healthRemoved } =
    request.kind === "second_look"
      ? { text: guarded, healthRemoved: false }
      : proactiveText({
          text: guarded,
          withoutHealth: fillName(
            plane,
            request.kind === "reminder"
              ? plane.copy.proactive.reminderWithoutHealth
              : plane.copy.proactive.reportWithoutHealth
          ),
        });
  const late =
    request.dueAt !== undefined && Date.now() - request.dueAt > lateAfterMs;
  return {
    text: late ? `${fillName(plane, plane.copy.proactive.late)} ${text}` : text,
    healthRemoved,
  };
}

/**
 * Whether this may go, and what that took to work out. Everything it reads it reads fresh,
 * because a stop can have come in an hour after this was scheduled, on another channel. A failure
 * to read fails closed: nobody is messaged on the strength of a record nobody could read, with
 * one exception. A channel's own policy that cannot be read says nothing either way, and the
 * send itself will find out, because a channel with a hiccup must not cost someone their reminder.
 */
async function decideReach(
  request: Omit<ReachRequest, "key" | "text" | "kind"> & {
    readonly kind: ProactiveKind;
  }
) {
  const helpLike =
    request.kind === "help" ||
    request.kind === "nudge" ||
    request.kind === "precall";
  const row = await readConversationForProactive(db, request.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, row.market);
  if (!market) return undefined;
  const now = Date.now();
  const subject = subjectHash(channel.data, row.externalId);
  const person = await identitiesOfPerson(db, {
    userId: row.userId,
    phoneE164: row.phoneE164,
  });
  const subjects = person.map((identity) =>
    subjectHash(
      channelIdSchema.catch(channel.data).parse(identity.channel),
      identity.externalId
    )
  );
  const [withdrawn, consent, helpConsent, lastInbound, activity, paused] =
    await Promise.all([
      Promise.all(
        person.map((identity, index) =>
          hasWithdrawn(db, identity.channel, subjects[index] ?? subject)
        )
      ),
      readProactiveConsent(db, subjects),
      helpLike
        ? readProactiveConsent(db, subjects, "proactive_help")
        : Promise.resolve(undefined),
      readLastInbound(db, request.conversationId),
      readConversationActivity(db, {
        channel: row.channel,
        providerConversationId: row.providerConversationId,
        now,
      }),
      // Their account paused from a chat of theirs (F51): nothing reaches them and no work runs.
      // Read here, not through rights/pause, which reaches the job runner (no import cycle). A
      // read that fails rejects like the reads beside it, so nobody is reached on a pause nobody
      // could read (A2B4). The door's own read fails open instead: see `pausedSender`.
      pauseOver(db, [
        ...new Set([row.userId, ...person.map((identity) => identity.userId)]),
      ]).then((pause) => pause !== undefined),
    ]);
  // A crisis pause on any chat of theirs holds this one (A2B3), and one this process could not
  // write down holds until it ends (A2B4).
  const crisisUntil = Math.max(
    row.crisisUntil?.getTime() ?? 0,
    (await crisisUntilOfPersonAt(db, request.conversationId)) ?? 0,
    crisisHeldHere(request.conversationId, Date.now(), [
      row.userId,
      ...person.map((identity) => identity.userId),
    ]) ?? 0
  );
  const zone = {
    timezone: personZone(row, now).zone,
    country: row.country ?? undefined,
    now,
  };
  const userIds = [...new Set(person.map((identity) => identity.userId))];
  // A follow-up nobody asked for goes only on a `checkins` yes, never help's (EQ7), and a stop of
  // everything said before that yes does not outrank it ("check in again" after "stop check-ins").
  const checkins =
    request.moment && !request.moment.asked
      ? await checkinsFor({
          userId: row.userId,
          phoneE164: row.phoneE164,
          market: row.market,
        })
      : undefined;
  const dayStart = new Date(dayStartOf(zone));
  const sentToday = await countProactiveSent(db, { userIds, since: dayStart });
  const helpToday =
    request.kind === "help"
      ? {
          all: await countProactiveSent(db, {
            userIds,
            since: dayStart,
            prefix: helpKeyPrefix,
          }),
          // Asked before a kind is known, only the day's whole cap applies.
          sameKind: request.helpKind
            ? await countProactiveSent(db, {
                userIds,
                since: dayStart,
                prefix: `${helpKeyPrefix}${request.helpKind}:`,
              })
            : 0,
        }
      : undefined;
  // A nudge before a call has its own cap a day, apart from help's (PCN6).
  const precallToday =
    request.kind === "precall"
      ? {
          sent: await countProactiveSent(db, {
            userIds,
            since: dayStart,
            prefix: precallKeyPrefix,
          }),
          cap: precallNudge.dailyMost,
        }
      : undefined;
  const conversation = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const policy = await productionComposition
    .stackFor(row.market)
    .channel.policy(conversation, {
      market: row.market,
      signal: AbortSignal.timeout(5000),
      // Who this is for, because an invited or internal market only serves those it lists.
      correlationHash: subject,
    })
    .catch(() => undefined);
  // A stop they said after asking outranks what they asked. What they ask after it is theirs.
  const stoppedAt =
    consent?.action === "withdrawn" ? consent.at.getTime() : undefined;
  const facts: InitiateInput = {
    ...zone,
    kind: request.kind,
    askedForThisTime: request.askedForThisTime,
    urgent: request.urgent,
    quietHours: market.proactive.quietHours,
    withdrawn: withdrawn.some(Boolean) || paused,
    proactiveStopped: stopOutranks(
      stoppedAt,
      request.requestedAt ?? checkins?.since
    ),
    helpConsented: helpConsent?.action === "given",
    helpDeclined: helpConsent?.action === "withdrawn",
    helpToday,
    precallToday,
    promotionalOptIn: false,
    promotional: market.proactive.promotional,
    // Under age on any chat of theirs is under age here (one person, one age; A2B1).
    ageStatus: person.some((identity) => identity.ageStatus === "minor")
      ? "minor"
      : row.ageStatus,
    sentToday,
    dailyCap: market.proactive.dailyCap,
    crisisUntil: crisisUntil > 0 ? crisisUntil : undefined,
    lastInboundAt: lastInbound?.getTime(),
    turnOpen: activity?.turnOpen,
    requestedAt: request.requestedAt,
    channel: policy && {
      // Whether a thread can be opened cold is another question: someone wrote to us here.
      canSendFreeform: policy.canSendFreeform,
      // Shut only until their next message, on a channel that can still be reached with a
      // template (WhatsApp's 24 hours): held for then, and never dropped (RBC6).
      windowShut:
        !policy.canSendFreeform && policy.canInitiate === "template_only",
      consecutiveOutboundLeft: policy.budget.consecutiveOutboundLeft,
      lineHealth: policy.lineHealth,
    },
    moment: request.moment && {
      asked: request.moment.asked,
      checkinsAllowed: checkins?.allowed === true,
      quietIn: request.moment.quietIn,
      eveningUntil: request.moment.eveningUntil,
    },
    holdWhileTalking: request.holdWhileTalking,
    soon: request.soon,
    person:
      request.kind === "person"
        ? {
            holdQuiet: request.holdQuiet === true,
            firstTriedAt: request.firstTriedAt ?? now,
            busyHoldMs: people.busyHoldMs,
          }
        : undefined,
  };
  const decision = decideInitiate(facts);
  return {
    decision,
    facts,
    userIds,
    dayStart,
    row,
    plane,
    subject,
    conversation,
    // Where the channel holds a turn to its sends, a line that goes while a turn is open rides
    // with that turn's answer, and one held for the window with their next message (RBC3, RBC6).
    ride:
      decision.action === "send" && decision.ride !== undefined
        ? decision.ride
        : sendsHeldTo(row.market, policy?.budget.mostSendsPerTurn) !==
              undefined && activity?.turnOpen === true
          ? ("turn" as const)
          : undefined,
  };
}

/**
 * Whether a job may spend anything on a model for this person at all. Only what stops a message
 * for good, and a crisis pause, stop it here: what it finds can wait for the morning or for
 * tomorrow's cap on its way out, in `reachPerson`, and work that could not be sent is not done.
 */
export async function mayWorkFor(
  request: Pick<ReachRequest, "conversationId" | "requestedAt">
): Promise<InitiateDecision> {
  const reach = await decideReach({
    ...request,
    kind: "report",
    askedForThisTime: true,
  });
  if (!reach) return { action: "drop", reason: "channel_refuses" };
  const { decision } = reach;
  return decision.action === "drop" ||
    (decision.action === "hold" && decision.reason === "crisis")
    ? decision
    : { action: "send" };
}

/**
 * Whether a look we paced ourselves may run for this person now (field round 2's verify, F2Y3): a
 * followed order's parcel or refund look, which nobody named a time for. Their quiet hours and a
 * crisis pause hold it, with when to look again, and what stops a message for good drops it; the
 * day's cap and their talking do not, since what it finds goes as a report they asked for.
 */
export async function mayLookFor(
  conversationId: string
): Promise<InitiateDecision> {
  const reach = await decideReach({
    kind: "report",
    conversationId,
    askedForThisTime: false,
  });
  if (!reach) return { action: "drop", reason: "channel_refuses" };
  const { decision } = reach;
  if (decision.action === "drop") return decision;
  return decision.action === "hold" &&
    (decision.reason === "quiet_hours" || decision.reason === "crisis")
    ? decision
    : { action: "send" };
}

/**
 * Whether help may go to this person at all now, before anything of theirs is read: their yes,
 * no stop, not quiet, not mid-conversation, and room left today. With it, which kinds have had
 * their place today and where they are, so a candidate of a kind already said costs nothing.
 */
export async function mayOfferHelp(conversationId: string) {
  const reach = await decideReach({
    kind: "help",
    conversationId,
    askedForThisTime: false,
  });
  if (!reach) return undefined;
  const kinds = ["clash", "bill", "prep"] as const;
  const counts = await Promise.all(
    kinds.map((kind) =>
      countProactiveSent(db, {
        userIds: reach.userIds,
        since: reach.dayStart,
        prefix: `${helpKeyPrefix}${kind}:`,
      })
    )
  );
  return {
    decision: reach.decision,
    market: reach.row.market,
    zone: reach.facts.timezone ?? "UTC",
    saidToday: new Set<HelpKind>(
      kinds.filter((_, index) => (counts[index] ?? 0) >= helpKindDailyCap)
    ),
    subject: reach.subject,
    plane: reach.plane,
  };
}

/**
 * Whether a follow-up after a moment may go to this person now (EQ5, EQ7, EQ9), before anything
 * is asked about it: their `checkins` yes or their own ask, no stop, no quiet on any clock that
 * holds it, not mid-conversation, and room left in help's day for a moment. With it, the day's
 * help so far, for logistics coming first (section 3.5).
 */
export async function mayFollowUp(input: {
  readonly conversationId: string;
  readonly moment: MomentReach;
}) {
  const reach = await decideReach({
    kind: "help",
    helpKind: "moment",
    conversationId: input.conversationId,
    askedForThisTime: false,
    moment: input.moment,
  });
  if (!reach) return undefined;
  return {
    decision: reach.decision,
    helpToday: reach.facts.helpToday,
    userIds: reach.userIds,
    subject: reach.subject,
  };
}

/** Start a conversation, or say why not. */
/** Where a reach went, for its trace's root span: its market and channel, once read. */
interface ReachedWhere {
  market?: string;
  channel?: string;
}

async function reachNow(
  request: ReachRequest,
  seen?: ReachedWhere
): Promise<ReachOutcome> {
  const reach = await decideReach(
    request.answerTheyAwait === true ? { ...request, kind: "result" } : request
  );
  if (!reach) return { action: "drop", reason: "channel_refuses" };
  const { decision, facts, row, plane, subject, conversation } = reach;
  if (seen) {
    seen.market = row.market;
    seen.channel = row.channel;
  }
  const heldBack = (held: InitiateDecision) => {
    if (held.action !== "send") {
      traceMetric("channel.outcome", 1, {
        market: row.market,
        channel: row.channel,
        kind: "proactive",
        outcome: held.action,
        id: held.reason,
      });
    }
    return held;
  };
  if (decision.action !== "send") {
    const held = heldBack(decision);
    return held.action === "send" ? { outcome: "refused" } : held;
  }
  // Now or not at all (SLK27): it never rides with a turn or waits for the window in outbound. It
  // is held before anything is written, and its sender asks again on its own schedule.
  if (request.nowOrNot === true && reach.ride !== undefined) {
    const held = {
      action: "hold",
      until: Date.now(),
      reason: reach.ride === "turn" ? "busy" : "channel_budget",
    } as const;
    heldBack(held);
    return held;
  }
  if (request.kind === "person") {
    return reachWithPersonLine(request, {
      ...reach,
      quiet: decision.quiet === true || request.quiet === true,
    });
  }
  // Someone else's words they invited by having us write to them (ruling R5): only card details
  // come out, as for a person's relayed line. Our own lines get every screen.
  const { text: screened, healthRemoved } =
    request.theirWords === true
      ? { text: scanForCards(request.text).scrubbed, healthRemoved: false }
      : asItMayBeSent(plane, row.market, request);
  // A restart offer's [Yes] [No] go under the words they answer, its question added to the words
  // as screened, never its own line in their place (LQC5).
  const text =
    request.offerDraft?.source === "failure"
      ? withRestartAsk(screened)
      : screened;
  // A second look's words are never rewritten, and never go reading as a health fact (SLK21): its
  // caller parks such words before they get here, and this refuses any the guard's cuts left so.
  if (request.kind === "second_look" && readsAsHealthFact(text)) {
    return { outcome: "refused" };
  }
  // Nobody asked for this, whoever wrote it, so it does not go out.
  if (
    request.kind !== "promotional" &&
    request.theirWords !== true &&
    readsAsPromotion(
      text,
      request.kind === "nudge" || request.kind === "precall"
        ? "help"
        : request.kind === "second_look"
          ? "report"
          : request.kind
    )
  ) {
    auditLater({
      type: "send.blocked",
      actor: { kind: "system" },
      subject,
      market: row.market,
      channel: row.channel,
      reasonCode: "promotional",
    });
    return { action: "drop", reason: "promotional_off" };
  }
  const key = `${proactiveKeyPrefix}${request.key}`;
  // A watch's line never rides with a turn's answer or waits for a window as a held row (AE140): it
  // is held with no row, so its reading stays owed, and the next look tells it on its own.
  if (request.watch !== undefined && reach.ride !== undefined) {
    const held = heldBack({
      action: "hold",
      // A turn's answer is seconds off; a shut window waits on their next message.
      until:
        Date.now() +
        (reach.ride === "turn"
          ? errandMail.rideHoldMs
          : errandMail.windowHoldMs),
      reason: "busy",
    });
    return held.action === "send" ? { outcome: "refused" } : held;
  }
  // The cap and the row it counts are one step. What read as room above may not be any more.
  // A time they named is not held by it (N12), so its place is kept whatever the count says.
  const place = await reserveProactivePlace(db, {
    userIds: reach.userIds,
    since: reach.dayStart,
    cap: heldByDailyCap(facts) ? facts.dailyCap : Number.MAX_SAFE_INTEGER,
    conversationId: request.conversationId,
    channel: row.channel,
    idempotencyKey: key,
    body: text,
    // What it offers is kept as an offer row below (ER6), never again on the message (XA11).
    alsoCapped:
      request.kind === "help" && request.helpKind
        ? [
            { prefix: helpKeyPrefix, cap: helpDailyCap },
            {
              prefix: `${helpKeyPrefix}${request.helpKind}:`,
              cap: helpKindDailyCap,
            },
            // Three a week for what nobody asked for (EQ5), in the same step as the day's.
            ...(request.moment && !request.moment.asked
              ? [
                  {
                    prefix: momentKeyPrefix,
                    cap: followUpRules.perWeek,
                    since: new Date(Date.now() - followUpRules.weekMs),
                  },
                ]
              : []),
          ]
        : request.kind === "precall"
          ? // The day's own cap, and once a call whichever words went (FDY4).
            precallCapsFor({
              key: request.key,
              ledgerPrefix: proactiveKeyPrefix,
              precallPrefix: precallKeyPrefix,
              dailyMost: precallNudge.dailyMost,
              now: Date.now(),
            })
          : request.kind === "second_look"
            ? // Its own few a day beside the market's cap (SLK10).
              [
                {
                  prefix: `${proactiveKeyPrefix}${secondLookPrefix}`,
                  cap: secondLook.messagesPerDay,
                },
              ]
            : undefined,
    watch:
      request.watch === undefined
        ? undefined
        : { id: request.watch.id, leaseMs: errandMail.lineLeaseMs },
  });
  // Their stop, pause or forget of the watch came first: nothing goes (AE127).
  if (place.outcome === "stopped") return { outcome: "stopped" };
  if (place.outcome === "in_hand") return { outcome: "in_hand" };
  // A line left sending by a process that died is said again: it may have gone (AE133).
  if (place.outcome === "reserved" && place.retaken === true) {
    traceMetric("errand.retold_uncertain", 1, { market: row.market });
  }
  if (place.outcome === "full") {
    const held = heldBack(
      decideInitiate({
        ...facts,
        sentToday: place.sent,
        // Another replica took the last place for help since this was read.
        helpToday:
          request.kind === "help"
            ? { all: helpDailyCap, sameKind: helpKindDailyCap }
            : undefined,
        precallToday:
          request.kind === "precall"
            ? { sent: precallNudge.dailyMost, cap: precallNudge.dailyMost }
            : undefined,
      })
    );
    return held.action === "send" ? { outcome: "refused" } : held;
  }
  // This one has gone already, or someone has it in hand.
  if (place.outcome !== "reserved") return { outcome: "sent" };
  // We started this, so it goes on the record ahead of it, and with no row it does not go.
  try {
    await productionComposition.ledger.require({
      type: "send.proactive",
      actor: { kind: "agent" },
      subject,
      market: row.market,
      channel: row.channel,
      effectClass: "irreversible",
      traceId: currentTrace()?.traceId,
      reasonCode: healthRemoved ? `${request.kind}_no_health` : request.kind,
      dedupeKey: `send.proactive:${request.key}`,
    });
  } catch (cause) {
    await finishOutboundMessage(db, place.id, "failed");
    throw cause;
  }
  // Past a text's three bubbles nothing is dropped: the message goes whole, its lines kept, as a
  // brief does (wave 7 leftover 11). Only what fits in three is cut into bubbles.
  // Someone else's words go as they wrote them, in one bubble, as a person's line does (R5):
  // `composeSettled` would put their dashes, markdown and case in our voice.
  const composed =
    request.whole === true || request.theirWords === true
      ? undefined
      : composeBubbles(text);
  const composedReach =
    request.theirWords === true
      ? [text]
      : composed === undefined || composed.overflow !== undefined
        ? composeSettled([text])
        : composed.bubbles;
  // Its offer's buttons answer the question its words end on, a restart offer's own (LQC11).
  const hints = [plane.copy.overflowHint];
  const keyboard = keyboardOn({
    bubbles: composedReach.length > 0 ? composedReach : [text],
    question:
      request.offerDraft?.source === "failure"
        ? restartQuestionOf(text, hints)
        : undefined,
    hints,
    hintSaid: plane.copy.overflowSaid,
  });
  const { bubbles } = keyboard;
  // What it offers is a row, from whatever sent it, so a yes or a tap later still finds it (ER6).
  const kept = await keepOfferOfReach(request, key, text);
  // The one listed link of ours may show its preview (CBK12): an address our code read, never one
  // a model wrote.
  const listedHere = new Set(request.preview?.listed ?? []);
  const linkPreview =
    request.preview === undefined
      ? undefined
      : previewAddress({
          bubbles,
          written: text,
          listed: (url) => listedHere.has(url),
          main: request.preview.main,
        });
  // Into a shut window a picture is refused and lost: none goes while the words wait (RBV4).
  if (request.beforeText && reach.ride !== "window") {
    await request.beforeText().catch((cause: unknown) => {
      logFailure("result pictures", cause);
    });
  }
  const sent = await sendOwed({
    conversationId: request.conversationId,
    conversation,
    market: row.market,
    subjectHash: subject,
    key,
    body: text,
    bubbles,
    buttons: keyboardRows(
      request.buttons ??
        (kept
          ? offerButtonsOf(kept, {
              buttonPick: plane.copy.tasks.buttonPick,
              buttonYes: plane.copy.errands.buttonYes,
              buttonNo: plane.copy.errands.buttonNo,
            })
          : request.offer === undefined
            ? undefined
            : offerPickButtons({
                picks: request.offer.picks.map(({ number }) => number),
                pick: request.offer.pick,
                label: plane.copy.tasks.buttonPick,
              })),
      keyboard.rides
    ),
    retryFailed: true,
    reserved: place.id,
    // A watch's line asks once more that its row was not dropped by a stop (AE143).
    whileSending: request.watch !== undefined ? true : undefined,
    opensInteraction: request.opensInteraction,
    ride: reach.ride,
    // It rides because it read a turn open, and looks again once held (SXR37).
    turnSeenOpen: reach.ride === "turn",
    nowOrNot: request.nowOrNot,
    linkPreview,
    threadTo: request.threadTo,
  });
  // Something that will not wait climbs to their other chat if nothing says they saw it (ID7).
  if (sent === "landed") {
    // A line we started, on their own counts (OV8): by kind of event, never what it said.
    countUsage(subject, row.market, {
      type: "proactive",
      at: Date.now(),
      phase: "received",
    });
    await watchIfUrgent({
      urgent: request.urgent,
      kind: request.kind,
      userId: row.userId,
      conversationId: request.conversationId,
      channel: row.channel,
      market: row.market,
      key,
    });
  }
  return { outcome: sent === "landed" ? "sent" : sent };
}

/**
 * A person's own line, cleared by their gate (people messaging, PX5, A13, D7): the words go as they
 * were written, in one bubble, with no buttons, no link preview, no health rewrite, no promotion
 * check (it is not our idea) and no place in the day's cap. People messaging's own cards go this
 * way too, with their buttons (PXI18): a relayed line (`px:`) never has any. A card number is still scrubbed, as a
 * last stop: the relay refuses one before any of this. The notice, where one is due, goes as a
 * bubble of its own and never inside the line. What it carries goes just before the words.
 */
async function reachWithPersonLine(
  request: ReachRequest,
  reach: NonNullable<Awaited<ReturnType<typeof decideReach>>> & {
    readonly quiet: boolean;
  }
): Promise<ReachOutcome> {
  const { row, subject, conversation } = reach;
  const text = scanForCards(request.text).scrubbed;
  const key = `${proactiveKeyPrefix}${request.key}`;
  const place = await reserveProactivePlace(db, {
    userIds: reach.userIds,
    since: reach.dayStart,
    // Never capped and, by its key, never counted toward the cap (PX5).
    cap: Number.MAX_SAFE_INTEGER,
    conversationId: request.conversationId,
    channel: row.channel,
    idempotencyKey: key,
    body: text,
  });
  if (place.outcome === "already") return { outcome: "sent" };
  if (place.outcome !== "reserved") return { outcome: "refused" };
  try {
    await productionComposition.ledger.require({
      type: "send.proactive",
      actor: { kind: "agent" },
      subject,
      market: row.market,
      channel: row.channel,
      effectClass: "irreversible",
      traceId: currentTrace()?.traceId,
      reasonCode: "person",
      dedupeKey: `send.proactive:${request.key}`,
    });
  } catch (cause) {
    await finishOutboundMessage(db, place.id, "failed");
    throw cause;
  }
  if (request.beforeText) {
    // What it carries says for itself what of it went (the relay counts each thing it kept).
    await request.beforeText().catch((cause: unknown) => {
      logFailure("people relay", cause);
    });
  }
  if (request.wordless) {
    // Nothing to say as text: the row stands for the line, as sent where what it carries went.
    const went = request.wordless();
    await finishOutboundMessage(db, place.id, went ? "sent" : "failed");
    if (!went) return { outcome: "refused" };
    countUsage(subject, row.market, {
      type: "proactive",
      at: Date.now(),
      phase: "received",
    });
    return { outcome: "sent" };
  }
  const sent = await sendOwed({
    conversationId: request.conversationId,
    conversation,
    market: row.market,
    subjectHash: subject,
    key,
    body: text,
    bubbles: [text],
    retryFailed: true,
    reserved: place.id,
    quiet: reach.quiet,
    noticeApart: true,
    buttons: isRelayKey(request.key) ? undefined : request.buttons,
    ride: reach.ride,
    turnSeenOpen: reach.ride === "turn",
    // A person's line says a send that may have reached them as such (LAH1).
    saysUnclear: isRelayKey(request.key) ? true : undefined,
  });
  if (sent === "landed") {
    countUsage(subject, row.market, {
      type: "proactive",
      at: Date.now(),
      phase: "received",
    });
  }
  return { outcome: sent === "landed" ? "sent" : sent };
}

/** A reach's offer, as a row keyed to its message: a watch's hit, help, any draft a sender gives. */
async function keepOfferOfReach(
  request: ReachRequest,
  key: string,
  text: string
) {
  const draft =
    request.offerDraft ??
    (request.offer === undefined
      ? undefined
      : draftOfCard(request.offer, {
          source: request.kind === "help" ? "help" : "watch",
          line: text,
        }));
  if (!draft) return undefined;
  return keepOfferFor({
    conversationId: request.conversationId,
    draft: { ...draft, line: draft.line || text },
    messageKey: key,
  });
}

/**
 * Nobody wrote in, so this is its own trace, unless a job has one already. A row on the ledger
 * and what the send did can be walked back together, as for anything a person started.
 */
/**
 * Whether a reach under this key was tried and its send failed, so nothing of it landed and the
 * next try sends it again (`retryFailed`): a routine's report cut off while it waited for its
 * chat's turn, as twenty at once to one chat were in `e2e-async` (KX7). Never throws.
 */
export async function reachFailed(input: {
  readonly conversationId: string;
  readonly key: string;
}) {
  return outboundFailed(db, {
    conversationId: input.conversationId,
    idempotencyKey: `${proactiveKeyPrefix}${input.key}`,
  }).catch((cause: unknown) => {
    logFailure("reach failed read", cause);
    return false;
  });
}

export async function reachPerson(
  request: ReachRequest
): Promise<ReachOutcome> {
  const running = currentTrace();
  if (running) return reachNow(request);
  const startedAt = Date.now();
  return withTrace({ traceId: newTraceId() }, async () => {
    const seen: ReachedWhere = {};
    try {
      return await reachNow(request, seen);
    } finally {
      // Its market and channel, as every turn's root carries them: without, AL11 and every view
      // by market left 1,068 of these out from 11-20 to 11-30 (2026-11-30).
      closeTraceWithoutTurn({
        startedAt,
        attributes: {
          trigger: "proactive",
          market: seen.market,
          channel: seen.channel,
        },
      });
    }
  });
}

/**
 * A result's bubbles from its words (RW1): code's settled shape, by how many of the words' lines
 * each bubble holds, or composed from the words as any reply is. A first try works them out once
 * and writes how they were cut on its row (`cutOf`, decision OWN39); a retake cuts the row's own
 * body by that, so it says the same bubbles and a forget since the last try reaches what goes now,
 * and comes here only where the body no longer fits the cuts, with the first try's own depth. A full
 * answer (`full`, decisions OWN5 and QCN25) is said as `fullAnswer` sized it: whole, in one message,
 * and only past a channel's own limit (`oneReply.channelChars`) on in another, at a paragraph.
 */
function resultBubbles(
  plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"],
  market: string,
  text: string,
  lines: readonly number[] | undefined,
  depth = false,
  full = false
): readonly string[] {
  if (full && (lines === undefined || lines.length === 0)) {
    const bubbles = composeFull(text, oneReply.channelChars).filter(
      hasSomethingToRead
    );
    // No second cut by the depth page and no "Want the rest?" (QCN25): one message, going on in
    // another only between paragraphs, past what the channel itself takes.
    return bubbles.length === 0
      ? [text]
      : asOneMessage(bubbles, oneReply.channelChars);
  }
  const composed = composedResult(plane, text, lines, depth);
  // A hand-back is one message where one reply holds (ONR5), the same on every try (RW1).
  return oneReplyIn(market) ? asOneMessage(composed) : composed;
}

function composedResult(
  plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"],
  text: string,
  lines: readonly number[] | undefined,
  depth: boolean
): readonly string[] {
  const all = text.split("\n");
  // Lines after the bubbles' are what the shape left out (FRS1): kept on the row, never sent.
  if (
    lines !== undefined &&
    lines.length > 0 &&
    lines.reduce((sum, count) => sum + count, 0) <= all.length
  ) {
    let at = 0;
    return lines.map((count) => {
      const bubble = all.slice(at, at + count).join("\n");
      at += count;
      return bubble;
    });
  }
  const composed = decideReplyDelivery({
    phase: "reply",
    text,
    newestInboundId: 0n,
    turnInboundId: 0n,
    narrationSent: false,
    // Depth only where they asked for it; any other result is held to the shape (FRS1).
    depth,
    cap: depth ? undefined : bubbleCap,
  });
  return composed.action === "deliver"
    ? withOverflowHint(composed, plane.copy.overflowHint, !depth)
    : [text];
}

/**
 * The first `lines` lines of a result's body, which tell them of a health need they let us keep
 * (decision SXR3I-94), or undefined where it has none.
 */
function pinnedOf(body: string, lines: number | undefined) {
  if (lines === undefined || lines <= 0) return undefined;
  const pinned = body.split("\n").slice(0, lines).join("\n").trim();
  return pinned === "" ? undefined : pinned;
}

/**
 * A result's bubbles holding every pinned line (SXR3I-94): where the shape at sending left any of
 * them out, they go first, whole, ahead of the rest, so no cut takes them. Fail closed.
 */
function withPinned(
  market: string,
  bubbles: readonly string[],
  pinned: string | undefined
) {
  if (pinned === undefined || wordsHeldBy(bubbles.join("\n"), pinned)) {
    return bubbles;
  }
  const kept = [pinned, ...bubbles];
  return oneReplyIn(market) ? asOneMessage(kept) : kept;
}

/**
 * What they asked us to go and find out. It answers them, so what they said about being messaged
 * first and the day's cap do not hold it, and neither do quiet hours, since they asked for it just
 * now. What would stop any word to them still does, a crisis pause holds it, and it goes on the
 * ledger first, threaded to what asked for it where the channel can do that.
 *
 * A job's result (`retakes`) is tried again until it lands (OR-RESULTS-ONCE, decision RW1): each try
 * reads everything above afresh, and a `retake` sends only what an earlier try still owes, from the
 * words already on its row, with no new words, in the shape the first try wrote on that row: what
 * a retake's caller passes for `depth`, `bubbles`, `preview` or a carrier the first try had none of
 * decides nothing (decision OWN39).
 */
export async function deliverWorkResult(input: {
  readonly conversationId: string;
  readonly key: string;
  readonly text: string;
  readonly requestedAt: number;
  readonly replyToMessageId?: string | undefined;
  /**
   * The job did what it was asked, and what they asked in its words, for the tick that goes on
   * their request once the result has landed (decision WV6). Never on grave words.
   */
  readonly done?: { readonly request: string } | undefined;
  /**
   * What goes just before the words, once they are cleared to go and only then: a shopping job's
   * card and the stores' photos, so pictures lead (decision SC4).
   */
  readonly beforeText?: (() => Promise<void>) | undefined;
  /**
   * The bubbles, when code has settled their shape: a shopping answer's why and its offer
   * (decision SH1). `text` is then what they hold together, for the record.
   */
  readonly bubbles?: readonly string[] | undefined;
  /** What its last bubble offers to do next, kept on the message so a yes runs it (decision CC1). */
  readonly offer?: OpenOffer | undefined;
  /**
   * A held document's offer to make it again without the page it rested on (SCP3): its question
   * goes last in the words and its row is kept as a job's ending's restart offer is, where no card's
   * offer or restart offer rides.
   */
  readonly remake?:
    | { readonly draft: OfferDraft; readonly question: string }
    | undefined;
  /**
   * A worker pressed something that commits them, confirmed or not (VC1, NL2): nothing offers to
   * start the job again, as a row a yes or "keep going" takes or as its buttons, as the words offer
   * nothing (decisions TF2, TF12, TF17).
   */
  readonly afterPress?: true | undefined;
  /**
   * What the shape left out of `bubbles` (FRS1): it goes on the row after them, for "the rest" and
   * the record, and is never sent with them.
   */
  readonly overflow?: string | undefined;
  /** They plainly asked for depth, so words with no settled shape get the depth page (FRS1). */
  readonly depth?: boolean | undefined;
  /**
   * A full answer (decision OWN5), which `fullAnswer` sized to one message already: it goes whole,
   * with no second cut by the depth page and no "Want the rest?" added here (QCN25), on at a
   * paragraph only past the channel's own limit. Every try keeps to what the first wrote (OWN39).
   */
  readonly full?: true | undefined;
  /** A job's result, tried again until it lands (RW1). Left out, one try as before (a recipe's). */
  readonly retakes?: true | undefined;
  /** The row an earlier try left, to take back and send what it still owes (RW1). */
  readonly retake?:
    | { readonly id: bigint; readonly resend: boolean }
    | undefined;
  /** The one file it made, which carries the words as its caption where they fit (OF1). */
  readonly carrier?: OwedSend["carrier"];
  /**
   * A link of ours that rides on the words (MW3), such as a code job's "How I got this" page: a
   * button under them where the channel draws one, else its address as their last line. One
   * message either way.
   */
  readonly link?: { readonly label: string; readonly url: string } | undefined;
  /**
   * The job's documents filed in their own store, each one's link riding on the words beside
   * `link` (RLN2), so no message of its own follows them: a button where the channel draws one,
   * else its address as a last line. Never marked ours: their store's page is not one of ours.
   */
  readonly fileLinks?:
    | readonly {
        readonly label: string;
        readonly url: string;
        /** Their store it was filed in ("google"), where code knows it: its button names it. */
        readonly provider?: string | undefined;
      }[]
    | undefined;
  /**
   * The link of a pick the words name, its site's own page as code read it (a flight's fare, W20;
   * SXS2-P3-3): a button under them where the channel draws one, else its address on a line after
   * them, before `link`'s. Never one of ours (decision SXS2-P3-7): no `ownLink` on its button, so
   * no channel draws a preview card of a vendor's page (WV5, A2V1), and no "the rest is on the
   * page" over it, since none of the answer is there (CBK8).
   */
  readonly pickLink?:
    | { readonly label: string; readonly url: string }
    | undefined;
  /**
   * The addresses the job's own searches listed and its readers read, exactly, and its lead's or
   * pick's own source: the one link of the words whose preview may show (WV5, CBK12). Left out,
   * none does. None either where a card or a photo carries the words.
   */
  readonly preview?:
    | { readonly listed: readonly string[]; readonly main?: string | undefined }
    | undefined;
  /**
   * How many of `text`'s first lines tell them of a health need they let us keep (decision
   * SXR3I-94): every try sends them whole, on a card's, a photo's or a page's caption only where it
   * still holds them once cut to fit, else as plain text with the rest.
   */
  readonly pinnedLines?: number | undefined;
  /** Told the words of each message that landed, as they went, for the job's second look. */
  readonly onWordsLanded?: ((words: readonly string[]) => void) | undefined;
}): Promise<ReachOutcome> {
  const reach = await decideReach({
    kind: "result",
    conversationId: input.conversationId,
    askedForThisTime: true,
    requestedAt: input.requestedAt,
  });
  if (!reach) return { action: "drop", reason: "channel_refuses" };
  const { decision, row, plane, subject, conversation, ride } = reach;
  if (decision.action !== "send") return decision;
  if (input.retake) {
    return retakeResult(input, input.retake, {
      market: row.market,
      channel: row.channel,
      plane,
      subject,
      ride,
      conversation,
    });
  }
  const guarded = (words: string) =>
    guardedUnasked(plane, row.market, settleCase(scanForCards(words).scrubbed));
  // A job that stopped short offers to keep going, under [Yes] [No]: the question they answer goes
  // in these words, never on the offer's row alone (LQC5), and is what the message ends on, after
  // any cut, never "Want the rest?" (LQC11).
  const stoppedShort = await restartOfResult(input);
  // A held document's remake offer, where nothing else is offered (SCP3).
  const remake =
    stoppedShort === undefined &&
    input.offer === undefined &&
    input.afterPress !== true
      ? input.remake
      : undefined;
  const restart = stoppedShort ?? remake?.draft;
  const hints = [plane.copy.overflowHint];
  // Where its bubbles go as one message (ONR4), a sentence the shape cut at its words is whole on
  // its line again before each bubble's case is settled, so its later words are never a sentence
  // of their own with a capital (JDG16).
  const settledBubbles =
    input.bubbles === undefined
      ? undefined
      : composeSettled(
          (oneReplyIn(row.market)
            ? withSentencesWhole(input.bubbles)
            : input.bubbles
          ).map(guarded)
        );
  const question =
    restart === undefined
      ? undefined
      : remake !== undefined
        ? remake.question
        : restartQuestionOf(
            settledBubbles === undefined
              ? guarded(input.text)
              : settledBubbles.join("\n"),
            hints
          );
  /** The words as they end, the offer's own question last where one rides (`keyboardOn`). */
  const endingOn = (bubbles: readonly string[]) =>
    question === undefined
      ? bubbles
      : keyboardOn({
          bubbles,
          question,
          hints,
          hintSaid: plane.copy.overflowSaid,
        }).bubbles;
  const rest =
    settledBubbles === undefined || input.overflow === undefined
      ? ""
      : composeSettled([guarded(input.overflow)]).join(" ");
  // A link of ours on the words, and a pick's own page: a button where the channel draws one, else
  // their last lines, the page of ours last (MW3, SXS2-P3-7).
  const links = [input.pickLink, input.link, ...(input.fileLinks ?? [])].filter(
    (link) => link !== undefined
  );
  const linkAsButton =
    links.length === 0
      ? false
      : await productionComposition
          .stackFor(row.market)
          .channel.capabilities(conversation, {
            market: row.market,
            signal: AbortSignal.timeout(5000),
            correlationHash: subject,
          })
          .then((capabilities) => capabilities.buttons.url === "native")
          .catch(() => false);
  const linkLine =
    links.length > 0 && !linkAsButton
      ? links.map((link) => link.url).join("\n")
      : undefined;
  // On the last bubble of the settled shape, so every try sends it with the words (RW1).
  const linked =
    settledBubbles === undefined || linkLine === undefined
      ? settledBubbles
      : [
          ...settledBubbles.slice(0, -1),
          `${settledBubbles.at(-1) ?? ""}\n${linkLine}`.trim(),
        ];
  const settled = linked === undefined ? undefined : endingOn(linked);
  const text =
    settled === undefined
      ? endingOn([
          `${guarded(input.text)}${linkLine === undefined ? "" : `\n${linkLine}`}`,
        ]).join("\n")
      : [...settled, ...(rest === "" ? [] : [rest])].join("\n");
  const key = `${proactiveKeyPrefix}${input.key}`;
  // The shape code settled, by lines, so a later try cuts the same bubbles from the body (RW1).
  const lines =
    settled !== undefined && settled.length > 0
      ? settled.map((bubble) => bubble.split("\n").length)
      : undefined;
  // What tells them of a health need they let us keep is the body's first lines, sent whole on every
  // try, whatever the shape at sending or a caption's cut would leave (SXR3I-94).
  const pinned = pinnedOf(text, input.pinnedLines);
  // Where the cut held the question back, it goes last again, after "Want the rest?" said as a
  // statement; and no keyboard rides on a message that ends on that hint (LQC11).
  const keyboard = keyboardOn({
    bubbles: withPinned(
      row.market,
      resultBubbles(
        plane,
        row.market,
        text,
        lines,
        input.depth === true,
        input.full === true
      ),
      pinned
    ),
    question,
    hints,
    hintSaid: plane.copy.overflowSaid,
  });
  const { bubbles } = keyboard;
  // The main topic's one listed link may show its preview, where no card or photo carries (CBK12).
  const listed = new Set(input.preview?.listed ?? []);
  const linkPreview =
    input.preview === undefined || input.carrier !== undefined
      ? undefined
      : previewAddress({
          bubbles,
          written: [input.text, ...(input.bubbles ?? [])].join("\n"),
          listed: (url) => listed.has(url),
          main: input.preview.main,
        });
  const reserved = await reserveOutboundMessage(db, {
    conversationId: input.conversationId,
    channel: row.channel,
    idempotencyKey: key,
    body: text,
    attempt: input.retakes
      ? {
          tries: 1,
          resends: 0,
          lines,
          pinned: input.pinnedLines,
          // How this try cuts the body, written before anything goes: every later try keeps to
          // it, whatever its caller passes then (OWN39).
          cut: cutOf({
            body: text,
            bubbles,
            depth: input.depth === true,
            full: input.full === true,
            carried: input.carrier !== undefined,
            ours: [
              plane.copy.overflowHint,
              plane.copy.overflowSaid,
              ...(question === undefined ? [] : [question]),
            ],
            preview: linkPreview,
          }),
        }
      : undefined,
  });
  // It has gone already, or someone has it in hand.
  if (reserved === undefined) return { outcome: "sent" };
  // Its offer is a row keyed to it, its picks are kept as a result set for days, and a job that
  // stopped short offers to keep going (decisions ER6, ER8, ER9).
  const kept = await keepWhatTheResultOffers({
    conversationId: input.conversationId,
    key,
    resultKey: input.key,
    text,
    offer: input.offer,
    // Its line is the words that went, the question last in them (LQC5, LQC11): never what the
    // cut held back.
    restart:
      restart === undefined
        ? undefined
        : { ...restart, line: bubbles.join("\n") },
    market: row.market,
    userId: row.userId,
    plane,
  });
  try {
    await productionComposition.ledger.require({
      type: "send.proactive",
      actor: { kind: "agent" },
      subject,
      market: row.market,
      channel: row.channel,
      effectClass: "irreversible",
      traceId: currentTrace()?.traceId,
      reasonCode: "result",
      dedupeKey: `send.proactive:${input.key}`,
    });
  } catch (cause) {
    if (input.retakes) {
      // Nothing was said, and the ledger may answer next time: a try like any other (RW1).
      await failResultMessage(db, reserved, ledgerFailed());
      throw cause;
    }
    await finishOutboundMessage(db, reserved, "failed");
    throw cause;
  }
  // Into a shut window a picture is refused and lost: none goes while the words wait (RBV4).
  if (input.beforeText && ride !== "window") {
    // Each picture has its own key, so a retry of the words never sends one twice.
    await input.beforeText().catch((cause: unknown) => {
      logFailure("result pictures", cause);
    });
  }
  // A page of ours is our own address, whose card may show (PR6); a pick's page is its site's, and
  // never marked ours (WV5, SXS2-P3-7).
  const labels = besideLabels(plane, input.link, input.fileLinks);
  const linkRow = linkAsButton
    ? [
        ...(input.link === undefined
          ? []
          : [
              [
                {
                  kind: "url" as const,
                  label: labels.page ?? input.link.label,
                  value: input.link.url,
                  ownLink: true as const,
                },
              ],
            ]),
        // Each document filed in their store, beside the page (RLN2).
        ...(input.fileLinks ?? []).map((file) => [
          {
            kind: "url" as const,
            label: labels.file?.(file.provider) ?? file.label,
            value: file.url,
          },
        ]),
        ...(input.pickLink === undefined
          ? []
          : [
              [
                {
                  kind: "url" as const,
                  label: input.pickLink.label,
                  value: input.pickLink.url,
                },
              ],
            ]),
      ]
    : [];
  const offerButtons = !keyboard.rides
    ? undefined
    : kept === undefined
      ? input.offer === undefined
        ? undefined
        : offerPickButtons({
            picks: input.offer.picks.map(({ number }) => number),
            pick: input.offer.pick,
            label: plane.copy.tasks.buttonPick,
          })
      : offerButtonsOf(kept, {
          buttonPick: plane.copy.tasks.buttonPick,
          buttonYes: plane.copy.errands.buttonYes,
          buttonNo: plane.copy.errands.buttonNo,
        });
  const sent = await sendOwed({
    conversationId: input.conversationId,
    conversation,
    market: row.market,
    subjectHash: subject,
    key,
    body: text,
    bubbles,
    linkPreview,
    // An offer carries its buttons, and a tap on one runs it in code as the words would (LM10);
    // a link of ours goes under them (MW3).
    buttons:
      linkRow.length === 0
        ? offerButtons
        : [...(offerButtons ?? []), ...linkRow],
    retryFailed: true,
    reserved,
    threadTo: input.replyToMessageId,
    retakes: input.retakes
      ? { landedAt: [], landedIds: [], tries: 1, resends: 0 }
      : undefined,
    ride,
    // It rides because it read a turn open, and looks again once held (SXR37).
    turnSeenOpen: ride === "turn",
    // A cut lead says the rest is on the page, where our page is a button under it (CBK8): a pick's
    // own page holds none of the answer, so its button says nothing of the rest (SXS2-P3-7).
    carrier:
      input.carrier === undefined
        ? undefined
        : {
            ...input.carrier,
            restLine:
              input.link !== undefined && linkAsButton
                ? plane.copy.tasks.restOnPage
                : undefined,
          },
    // Their last line, past a notice due now too (MW3, JC9).
    keptLast: linkLine,
    pinned,
    onWordsLanded: input.onWordsLanded,
  });
  if (sent === "landed" && input.done && input.replyToMessageId) {
    markDone({
      market: row.market,
      subject,
      conversation,
      messageId: input.replyToMessageId,
      request: input.done.request,
    });
  }
  return { outcome: sent === "landed" ? "sent" : sent };
}

/** The ledger would not take the send's row: nothing went, and a later try may (RW1). */
function ledgerFailed() {
  return {
    failure: {
      class: "other" as const,
      landing: "not_sent" as const,
      resendable: true,
      transient: true,
      at: new Date().toISOString(),
    },
    landedAt: [],
    landedIds: [],
  };
}

/**
 * One more try at a result an earlier one left owing (RW1), its reach decided afresh by the caller:
 * the row taken back, the bubbles cut from its own body again as the first try cut them (its
 * `cut`, decision OWN39), with every one that landed left empty in its place, and its buttons as
 * the first try kept them. A resend of one that may have landed opens with one fixed line of ours
 * saying so (decision OWN40). A row someone else has, or one that went, is left alone: the row says
 * which, and the caller reads it.
 */
async function retakeResult(
  input: Parameters<typeof deliverWorkResult>[0],
  retake: { readonly id: bigint; readonly resend: boolean },
  reached: {
    readonly market: string;
    readonly channel: string;
    readonly plane: Awaited<
      ReturnType<typeof productionComposition.source.effective>
    >["plane"];
    readonly subject: string;
    readonly conversation: ConversationRef;
    /** Where the decision rides, as the first try's does: a shut window holds it (RBC6). */
    readonly ride?: RideReason | undefined;
  }
): Promise<ReachOutcome> {
  const taken = await retakeResultMessage(db, {
    id: retake.id,
    staleBefore: new Date(Date.now() - resultLeaseMs),
    resend: retake.resend,
  });
  if (!taken) return { outcome: "refused" };
  const attempt = taken.attempt ?? {};
  const landedAt = new Set(attempt.landedAt ?? []);
  // The lines that tell them of a health need they let us keep, as the first try kept them, go
  // whole again: where nothing landed before, ahead of the rest if the shape at sending left any
  // out (SXR3I-94). A bubble that landed before has them already.
  const pinned = pinnedOf(taken.body, attempt.pinned);
  // The first try's own cut of the body, so this try says the same bubbles byte for byte and
  // composes nothing (OWN39). The live miss of 2026-11-30: a whole answer's resend was composed
  // again from what its caller passed the second time, and came as a cut ending "Want the rest?".
  const firstCut = cutFrom(attempt.cut);
  const kept = bubblesFrom(taken.body, firstCut);
  // Only where the body is no longer the one those cuts were made on (a forget since), or the row
  // is from before shapes were written: cut again from the body, whole or capped as the first try
  // was, and by its caller's word only where the row has none.
  const cutAgain = () => {
    const fromBody = resultBubbles(
      reached.plane,
      reached.market,
      taken.body,
      attempt.lines,
      (firstCut?.depth ?? input.depth) === true,
      (firstCut === undefined ? input.full : firstCut.full) === true
    );
    return landedAt.size === 0
      ? withPinned(reached.market, fromBody, pinned)
      : fromBody;
  };
  const whole = kept ?? cutAgain();
  // Its keyboard rides again only on words that still end on the question it answers: a cut made
  // again from the body (a forget since) may end on "Want the rest?" instead (LQC11).
  const rides = keyboardOn({
    bubbles: whole,
    hints: [reached.plane.copy.overflowHint],
  }).rides;
  const bubbles = whole.map((bubble, index) =>
    landedAt.has(index) ? "" : bubble
  );
  // A card or a file carries this try only where one was given to the first (OWN39): words that
  // went as words go as words again.
  const carrier =
    firstCut === undefined || firstCut.carried ? input.carrier : undefined;
  // The one address whose preview card showed, where the body still holds it there.
  const shown = previewFrom(taken.body, firstCut);
  const linkPreview =
    carrier === undefined &&
    shown !== undefined &&
    /^https:\/\/\S+$/u.test(shown)
      ? shown
      : undefined;
  const key = `${proactiveKeyPrefix}${input.key}`;
  if (bubbles.every((bubble) => bubble === "")) {
    // Every bubble landed on the try before, and only its record was left behind.
    await finishOutboundMessage(db, taken.id, "sent", attempt.landedIds ?? []);
    return { outcome: "sent" };
  }
  try {
    // The same row on the ledger as the first try's, whichever try writes it.
    await productionComposition.ledger.require({
      type: "send.proactive",
      actor: { kind: "agent" },
      subject: reached.subject,
      market: reached.market,
      channel: reached.channel,
      effectClass: "irreversible",
      traceId: currentTrace()?.traceId,
      reasonCode: "result",
      dedupeKey: `send.proactive:${input.key}`,
    });
  } catch (cause) {
    await failResultMessage(db, taken.id, {
      ...ledgerFailed(),
      landedAt: [...landedAt],
      landedIds: attempt.landedIds ?? [],
    });
    throw cause;
  }
  // Into a shut window a picture is refused and lost: none goes while the words wait (RBV4, r36).
  if (input.beforeText && reached.ride !== "window") {
    // A picture that went already has its key, and only what is still owed goes now.
    await input.beforeText().catch((cause: unknown) => {
      logFailure("result pictures", cause);
    });
  }
  // Our page is a button under the words, so a cut lead may say the rest is there (CBK8); a pick's
  // own page, never marked ours, says nothing of the rest (SXS2-P3-7).
  const pageButton = (attempt.buttons ?? []).some((buttons) =>
    buttons.some((button) => button.kind === "url" && button.ownLink === true)
  );
  // A link no button of the first try holds went as the words' last lines, and stays so.
  const unbuttoned = [input.pickLink, input.link, ...(input.fileLinks ?? [])]
    .filter((link) => link !== undefined)
    .filter(
      (link) =>
        !(attempt.buttons ?? []).some((buttons) =>
          buttons.some(
            (button) => button.kind === "url" && button.value === link.url
          )
        )
    );
  const sent = await sendOwed({
    conversationId: input.conversationId,
    conversation: reached.conversation,
    market: reached.market,
    subjectHash: reached.subject,
    key,
    body: taken.body,
    bubbles,
    linkPreview,
    buttons: keyboardRows(attempt.buttons, rides),
    reserved: taken.id,
    threadTo: input.replyToMessageId,
    retakes: {
      landedAt: [...landedAt],
      landedIds: attempt.landedIds ?? [],
      tries: attempt.tries ?? 2,
      resends: attempt.resends ?? (retake.resend ? 1 : 0),
    },
    // Nobody could tell whether the try before reached them, so this one says why it may be here
    // twice, in one fixed line of ours ahead of the same words (RW2, OWN40).
    opens: retake.resend ? reached.plane.copy.tasks.sentAgain : undefined,
    ride: reached.ride,
    turnSeenOpen: reached.ride === "turn",
    // Nothing of it landed before, so its card or photo carries it as on a first try (CBK13).
    carrier:
      landedAt.size === 0 && carrier !== undefined
        ? {
            ...carrier,
            restLine: pageButton
              ? reached.plane.copy.tasks.restOnPage
              : undefined,
          }
        : undefined,
    // The links as the words' last lines, where no button holds them, stay last and whole under a
    // cut, as on a first try (MW3, JC9, CBK16).
    keptLast:
      landedAt.size === 0 && carrier !== undefined && unbuttoned.length > 0
        ? unbuttoned.map((link) => link.url).join("\n")
        : undefined,
    pinned: landedAt.size === 0 ? pinned : undefined,
    onWordsLanded: input.onWordsLanded,
  });
  if (sent === "landed" && input.done && input.replyToMessageId) {
    markDone({
      market: reached.market,
      subject: reached.subject,
      conversation: reached.conversation,
      messageId: input.replyToMessageId,
      request: input.done.request,
    });
  }
  return { outcome: sent === "landed" ? "sent" : sent };
}

/**
 * The labels of the page's button and of each file's filed in their drive, where both ride on one
 * answer (PBU12): each says what it opens. Both read the job's title before, "Asana vs Trello
 * one-page PDF" twice on v0.33.41, so nobody could tell the page from the PDF. The drive is named
 * as far as code knows which it went to. Where only one of them rides, none: each keeps its title.
 * Where two documents or more ride beside the page, each keeps its own title, since "Open in your
 * Google Drive" twice would not tell the PDF from the spreadsheet; the page's still says it is one.
 */
function besideLabels(
  plane: ControlPlane,
  page: { readonly label: string } | undefined,
  files: readonly unknown[] | undefined
) {
  if (page === undefined || files === undefined || files.length === 0) {
    return { page: undefined, file: undefined };
  }
  const words = plane.copy.files;
  return {
    page: words.pageButton,
    file: (provider: string | undefined) => {
      if (files.length > 1) return undefined;
      const store =
        provider === undefined ? undefined : filesStoreName(provider);
      return store === undefined
        ? words.storeButtonUnnamed
        : words.storeButton.replaceAll("{{store}}", store);
    },
  };
}

/** The root a result's key names (`result:<root id>`). */
const resultKeyPattern = /^result:([0-9a-f-]{36})$/u;

/**
 * What a job's result keeps beside its message: the card's offer as a row, its picks as a result
 * set for as long as the market keeps messages, and, for a job that stopped short, an offer to
 * keep going, unless a press was said (TF12, TF17). Never throws: a result goes whatever this could keep.
 */
/**
 * The offer to keep going a job's result makes where it stopped short (ER8), made before its words
 * are settled so its question can go in them (LQC5). None beside a card's own offer, for a key that
 * is not a job's result, or where it cannot be read.
 */
async function restartOfResult(input: {
  readonly key: string;
  readonly text: string;
  readonly offer?: OpenOffer | undefined;
  readonly afterPress?: true | undefined;
}) {
  if (input.offer !== undefined) return undefined;
  const rootId = resultKeyPattern.exec(input.key)?.[1];
  if (rootId === undefined) return undefined;
  return restartOfferOf({
    rootId,
    line: input.text,
    afterPress: input.afterPress,
  }).catch((cause: unknown) => {
    logFailure("result offers", cause);
    return undefined;
  });
}

async function keepWhatTheResultOffers(input: {
  readonly conversationId: string;
  readonly key: string;
  readonly resultKey: string;
  readonly text: string;
  readonly offer: OpenOffer | undefined;
  /** The offer to keep going a job that stopped short makes, its line the words that went. */
  readonly restart: OfferDraft | undefined;
  readonly market: string;
  readonly userId: string;
  readonly plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"];
}) {
  const rootId = resultKeyPattern.exec(input.resultKey)?.[1];
  try {
    const errand = rootId
      ? await errandOfSource(db, { kind: "job", sourceId: rootId })
      : undefined;
    if (input.offer) {
      const days =
        ownEntry(input.plane.markets, input.market)?.retention.messagesDays ??
        30;
      await keepResultSet(db, {
        conversationId: input.conversationId,
        errandId: errand?.id,
        userId: input.userId,
        market: input.market,
        action: input.offer.kind,
        label: input.offer.label,
        picks: input.offer.picks,
        pick: input.offer.pick,
        messageKey: input.key,
        keepForMs: days * 24 * 60 * 60_000,
        now: Date.now(),
      });
      return await keepOfferFor({
        conversationId: input.conversationId,
        draft: draftOfCard(input.offer, {
          source: "card",
          line: input.text,
          errandId: errand?.id,
        }),
        messageKey: input.key,
      });
    }
    return input.restart
      ? await keepOfferFor({
          conversationId: input.conversationId,
          draft: input.restart,
          messageKey: input.key,
        })
      : undefined;
  } catch (cause) {
    logFailure("result offers", cause);
    return undefined;
  }
}

/**
 * The tick on what they asked for, in place of the eyes that said it landed: a ✅ on a task done
 * (decision WV6). One reaction per message, so it replaces what was there. A courtesy:
 * it waits on nothing and fails quietly.
 */
function markDone(input: {
  readonly market: string;
  readonly subject: string;
  readonly conversation: ConversationRef;
  readonly messageId: string;
  readonly request: string;
}) {
  if (fittingWorkReaction("done", input.request) === undefined) return;
  void productionComposition
    .stackFor(input.market)
    .channel.acknowledge(
      input.conversation,
      { conversation: input.conversation, messageId: input.messageId },
      "done",
      {
        market: input.market,
        signal: AbortSignal.timeout(5000),
        correlationHash: input.subject,
      }
    )
    .catch((cause: unknown) => {
      logFailure("done reaction", cause);
    });
}

/** Every paused schedule of this person's works out when it would go next. */
async function resumeAll(userIds: readonly string[]) {
  const paused = await pausedSchedulesOf(db, userIds);
  const now = new Date();
  await Promise.all(
    paused.map(({ id, timing }) => {
      const parsed = scheduleTimingSchema.safeParse(timing);
      return resumeSchedule(db, {
        id,
        nextRunAt: parsed.success ? computeNextRun(parsed.data, now) : null,
      });
    })
  );
}

/**
 * Stopping holds for every account that is this person, and coming back starts what it paused.
 * The same whichever way they said it.
 */
export async function applyProactiveChoice(input: {
  readonly stopping: boolean;
  readonly userId: string;
  readonly phoneE164?: string | null | undefined;
}) {
  const person = await identitiesOfPerson(db, {
    userId: input.userId,
    phoneE164: input.phoneE164,
  });
  const userIds = [...new Set(person.map((identity) => identity.userId))];
  if (input.stopping) {
    await pauseSchedulesOf(db, userIds);
    return;
  }
  await resumeAll(userIds).catch((cause: unknown) => {
    logFailure("schedule resume", cause);
  });
}

/**
 * They asked this to stop, in words a list does not read, and a typed question did. What we
 * start stops, it goes on the consent record, and they hear one plain line. They can still ask
 * for things, so it takes a whole-thread stop to end that. Its key makes a late reading say it once.
 */
export async function stopBeingMessagedFirst(input: {
  readonly subject: string;
  readonly channel: ConversationRef["channel"];
  readonly userId: string;
  readonly phoneE164?: string | null | undefined;
  readonly market: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly key: string;
  readonly occurredAt: string;
}) {
  const { subject, channel, market } = input;
  await noteConsent({
    subject,
    channel,
    market,
    scope: "proactive",
    action: "withdrawn",
    source: "natural_language",
  });
  // A stop of everything takes check-ins with it, so "resume reminders" gives back only the rest (EQ7).
  await stopCheckinsWithAll({
    subject,
    channel,
    market,
    source: "natural_language",
  });
  traceMetric("channel.opt_out_received", 1, { channel, kind: "proactive" });
  noteStopHeld(channel, input.occurredAt, "proactive");
  await applyProactiveChoice({
    stopping: true,
    userId: input.userId,
    phoneE164: input.phoneE164,
  });
  const { plane } = await productionComposition.source.effective();
  const text = fillName(plane, plane.copy.proactive.stopped);
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market,
    subjectHash: subject,
    key: input.key,
    body: text,
    bubbles: [text],
  });
}

/**
 * What someone said about being messaged first. It takes effect here, at once and with no model:
 * what they asked for stops and they can still ask for things. Whole messages in English, as a
 * stop is (decision T2), so anything worded another way reaches a model, which can pause a
 * schedule with its tools. Nothing they say here is kept. Their word is, as a consent row.
 */
export async function passProactiveWords(input: {
  readonly message: InboundMessage;
  readonly subject: string;
  readonly userId: string;
  readonly phoneE164?: string | null | undefined;
  readonly market: string;
  readonly conversationId: string;
}) {
  const { message, subject, userId, phoneE164, market, conversationId } = input;
  if (message.forwarded === true) return undefined;
  const stopping = isProactiveStop(message.text);
  if (!stopping && !isProactiveResume(message.text)) return undefined;
  const channel = message.conversation.channel;
  await noteConsent({
    subject,
    channel,
    market,
    scope: "proactive",
    action: stopping ? "withdrawn" : "given",
    source: "natural_language",
  });
  // A stop of everything takes check-ins with it (EQ7), and one that named them ("stop
  // check-ins") is told how to keep the rest.
  const namedCheckins = stopping
    ? await stopCheckinsWithAll({
        subject,
        channel,
        market,
        source: "natural_language",
        text: message.text,
      })
    : undefined;
  if (stopping) {
    traceMetric("channel.opt_out_received", 1, { channel, kind: "proactive" });
    noteStopHeld(channel, message.occurredAt, "proactive");
  }
  await applyProactiveChoice({ stopping, userId, phoneE164 });
  const { plane } = await productionComposition.source.effective();
  const text =
    namedCheckins ??
    fillName(
      plane,
      stopping ? plane.copy.proactive.stopped : plane.copy.proactive.resumed
    );
  return async () => {
    await sendOwed({
      conversationId,
      conversation: message.conversation,
      market,
      subjectHash: subject,
      key: `proactive-word:${message.eventId}`,
      body: text,
      bubbles: [text],
    });
  };
}
