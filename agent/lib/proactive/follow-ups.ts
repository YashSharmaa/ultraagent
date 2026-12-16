/**
 * One line after something that mattered, in the help sweep (decisions EQ40 to EQ49; plan sections
 * 3.1 to 3.5 and 3.7). Every rule is pure,
 * in `core/proactive/moments.ts`; this reads what they need, asks the one quick request, and sends
 * through `reachPerson`, which decides again with everything fresh.
 *
 * - **Who.** Everyone with a moment open in their memory (D's tag), and everyone with a working
 *   Google connection, whose calendar is read back 20 hours in a read of its own.
 * - **In order.** Logistics first: a moment never takes the day's last help place from a clash or
 *   a bill found in the same sweep. Then one candidate at a time, oldest first, and at most one line.
 * - **Cheaply.** The person's rules, the window and the pacing are code and cost nothing. The quick
 *   request is asked only of a candidate that could go now. A verdict that withholds a line is kept
 *   in this process until the moment's window closes, so a calendar event nobody would wish anyone
 *   well about is asked about once and not every quarter hour. It holds a key and no words.
 * - **Counted.** What we did is an `eq.followup` point, once per moment and outcome; why a line was
 *   withheld for what someone said is a day count (EQ17).
 *
 * Nothing commercial reads any of this (EQ18): the offer is a free draft in chat, and the outcomes
 * go to the counts and nowhere else.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { createHmac } from "node:crypto";
import { productionComposition } from "@compose/production";
import { ageModeNow } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { prefersNoEmoji } from "@core/memory/moments";
import type { Moment } from "@core/memory/moments";
import type { Ctl } from "@core/ports/common";
import type { CalendarEvent } from "@core/ports/calendar";
import type { DecideAnswer } from "@core/ports/llm";
import { helpDailyCap } from "@core/proactive/decide";
import type { InitiateDecision } from "@core/proactive/decide";
import type { HelpCopy } from "@core/proactive/help";
import {
  askedVerdict,
  findCalendarMoments,
  findChatMoments,
  followUpBlocked,
  followUpCacheKeyOf,
  followUpHeart,
  followUpKey,
  followUpOfferFor,
  followUpPaced,
  followUpQuestions,
  followUpRules,
  followUpState,
  followUpText,
  followUpTiming,
  followUpClocks,
  occasionPhrase,
  unaskedVerdict,
  variantOfKey,
  warmEmojiPattern,
} from "@core/proactive/moments";
import type {
  FollowUpCandidate,
  FollowUpOffer,
  FollowUpVerdict,
} from "@core/proactive/moments";
import { memoryEntries } from "@core/rights/memory";
import { asUntrustedData } from "@core/safety/untrusted";
import type { EqFollowUpOutcome } from "@core/telemetry/eq";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import {
  countProactiveSent,
  identitiesOfPerson,
  lastSentUnder,
  lastWroteAt,
  momentKeyPrefix,
  readConversationForProactive,
  theirWordsSince,
  wroteMatchingSince,
} from "@db/services/proactive";
import type { KeptMoment } from "@db/services/moments";
import { warmthHeldFor } from "@db/services/warmth-hold";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { purposeKeyOf } from "@shared/identity/subject-hash";
import { countEqDay, eqPoint } from "../eq/counts";
import { onGoogleAccount } from "../google-workspace/client";
import { markMomentDone, momentsOf, momentsOnIn } from "../memory/moments";
import { mayFollowUp, reachPerson } from "../messaging/proactive";
import type { ReachOutcome } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { beforeMomentOne } from "./before-moments";
import { inMeetingNow } from "./busy";

/** What one person's follow-up came to in a sweep, counted with no content. */
export type FollowUpOutcome = "sent" | "held" | "withheld" | "waiting" | "none";

/** The quick request races this, and a late answer sends nothing unasked. */
const askLimitMs = 3000;
const readLimitMs = 10_000;
/** A sweep comes every quarter hour, so an asked check-in's last one is inside this of its close. */
const lastSweepMs = 20 * 60_000;
/** Someone who wrote this recently is still in an interaction, and a line of ours opens none. */
const interactionGapMs = 3 * 60 * 60_000;
/** The most moments this process remembers a verdict for, oldest first out. */
const rememberedMost = 2000;

/**
 * What this process already decided about a moment, until its window closes: that its line was
 * withheld, and the last outcome counted for it, so neither is repeated every quarter hour. A key
 * with no words, never shared, and lost with the process, which costs one more question at most.
 */
const decided = new Map<
  string,
  { until: number; withheld?: true; counted?: string }
>();

function memoOf(key: string, now: number) {
  const memo = decided.get(key);
  if (memo && memo.until <= now) {
    decided.delete(key);
    return undefined;
  }
  return memo;
}

function remember(
  key: string,
  until: number,
  patch: { readonly withheld?: true; readonly counted?: string }
) {
  decided.set(key, { ...decided.get(key), until, ...patch });
  if (decided.size > rememberedMost) {
    const [oldest] = decided.keys();
    if (oldest !== undefined) decided.delete(oldest);
  }
}

/** Until a moment can matter no more: the next noon is the latest any line can go. */
function memoUntil(candidate: FollowUpCandidate) {
  return candidate.endsAt + 40 * 60 * 60_000;
}

/** One point per moment and outcome, however many sweeps find it so (EQ17). */
function countOnce(
  candidate: FollowUpCandidate,
  market: string,
  outcome: EqFollowUpOutcome,
  now: number
) {
  if (memoOf(candidate.key, now)?.counted === outcome) return;
  remember(candidate.key, memoUntil(candidate), { counted: outcome });
  eqPoint({ name: "eq.followup", kind: candidate.source, outcome, market });
}

/**
 * A chat moment's key: an HMAC with a secret kept in the cell, never a plain digest of its day and
 * kind, which a guess could rebuild (review-safety 5.4).
 */
function chatKeyOf(userId: string, moment: Moment) {
  const mac = createHmac("sha256", purposeKeyOf("moment-follow-up-key"))
    .update(
      `${userId}|${moment.day}|${moment.time ?? ""}|${moment.kind}|${moment.asked ? "asked" : ""}`
    )
    .digest("hex")
    .slice(0, 20);
  return `moment:${mac}`;
}

function backgroundCtl(market: string, subject: string, limitMs: number): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(limitMs),
    correlationHash: subject,
  };
}

/**
 * What ended on their calendar in the last 20 hours, in a read of its own (plan 3.1): the read
 * ahead asks for 50 events in start order, so one long read would put past events first and could
 * crowd out a clash (founder review 6.6). A read that fails reads as nothing.
 */
async function pastEventsOf(input: {
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly now: number;
}): Promise<readonly CalendarEvent[]> {
  const stack = productionComposition.stackFor(input.market);
  const ctl = () => backgroundCtl(input.market, input.subject, readLimitMs);
  try {
    if (!(await stack.available("calendar", ctl()))) return [];
    return await onGoogleAccount({
      userId: input.userId,
      stack,
      ability: "calendar.read",
      ctl,
      execute: (gated, access, callCtl) =>
        gated.calendar.listEvents(
          {
            access,
            calendarId: "primary",
            timeMin: new Date(
              input.now - followUpRules.calendarLookBackMs
            ).toISOString(),
            timeMax: new Date(input.now).toISOString(),
            maxResults: 50,
          },
          callCtl
        ),
    });
  } catch (cause) {
    logFailure("follow-up calendar read", cause);
    return [];
  }
}

/**
 * Whether a line nobody asked for could go to this person now, judged on what is ours to read and
 * nothing of theirs, before their calendar is read for one (PH4, EQ76). As for help: their
 * `checkins` yes, no stop, nothing that blocks them (a room, age, an unknown zone, a warmth hold),
 * no quiet hours on their own clocks, not in a conversation, room left in help's day, and that
 * place not the last one when a clash or a bill is waiting for it. The moment that could go
 * soonest is one that ended just long enough ago, so its timing stands for any event's; an event's
 * own zone only adds clocks that hold it, which each candidate is held to again once it is read.
 */
async function unaskedCouldGo(input: {
  readonly conversationId: string;
  readonly row: NonNullable<
    Awaited<ReturnType<typeof readConversationForProactive>>
  >;
  readonly zone: ReturnType<typeof personZone>;
  readonly quietHours: Parameters<typeof followUpTiming>[0]["quietHours"];
  readonly unverified: boolean;
  readonly warmthHeld: boolean;
  readonly eveningTrial: boolean;
  readonly logisticsPending: boolean;
  readonly now: number;
}) {
  const { row, now } = input;
  const clocks = followUpClocks({
    zone: input.zone.zone,
    basis: input.zone.basis,
    country: row.country ?? undefined,
    eventZone: undefined,
    asked: false,
  });
  const blocked = followUpBlocked({
    asked: false,
    group: row.group,
    unverified: input.unverified,
    ageStatus: row.ageStatus,
    ageAskedAgain: row.ageAskedAgainAt !== null,
    clockKnown: clocks !== undefined,
    warmthHeld: input.warmthHeld,
  });
  if (blocked !== undefined || clocks === undefined) return false;
  const soonest = followUpTiming({
    endsAt: now - followUpRules.earliestAfterMs,
    now,
    own: clocks.own,
    quietIn: clocks.quietIn,
    quietHours: input.quietHours,
    eveningTrial: input.eveningTrial,
  });
  if (soonest.action !== "send") return false;
  const may = await mayFollowUp({
    conversationId: input.conversationId,
    moment: {
      asked: false,
      quietIn: clocks.quietIn,
      eveningUntil: soonest.eveningUntil,
    },
  });
  if (may?.decision.action !== "send") return false;
  return !(
    input.logisticsPending && helpDailyCap - (may.helpToday?.all ?? 0) <= 1
  );
}

/** The one quick request for a candidate (`moment-follow-up-v1`, family `message`). */
async function askAbout(input: {
  readonly candidate: FollowUpCandidate;
  readonly market: string;
  readonly subject: string;
  readonly now: number;
  readonly zone: string;
  readonly messagesSince: readonly string[];
  readonly recentMessages: readonly string[];
}): Promise<readonly DecideAnswer[] | undefined> {
  // A registry this process cannot read is a question that failed: nothing goes (fail closed).
  const prompts = await turnPrompts({ market: input.market }).catch(
    (cause: unknown) => {
      logFailure("follow-up question", cause);
      return undefined;
    }
  );
  if (prompts === undefined) return undefined;
  const questions = followUpQuestions({
    prompts,
    candidate: input.candidate,
    hasMessagesSince: input.messagesSince.length > 0,
    hasRecentMessages: input.recentMessages.length > 0,
  });
  if (questions.length === 0) return [];
  const result = await productionComposition
    .stackFor(input.market)
    .llm.decide(
      {
        route: "triage",
        // An event's title and their words, on the message family's chain: Jev first, Decisions
        // behind it; above `internal` a vendor with no limit on what it keeps may not have them
        // (PH5), so there Decisions answers.
        family: "message",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify(
                    followUpState({
                      candidate: input.candidate,
                      now: input.now,
                      zone: input.zone,
                      messagesSince: input.messagesSince,
                      recentMessages: input.recentMessages,
                    })
                  )
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: followUpCacheKeyOf(prompts),
      },
      backgroundCtl(input.market, input.subject, askLimitMs)
    )
    .catch((cause: unknown) => {
      logFailure("follow-up question", cause);
      return undefined;
    });
  return result?.answers;
}

/** What `reachPerson` came to, as a follow-up's outcome. A pause is not a point (EQ17). */
function outcomeOf(
  decision: Exclude<InitiateDecision, { readonly action: "send" }>
): EqFollowUpOutcome | "crisis" | "minor" {
  if (decision.action === "drop") {
    return decision.reason === "minor" ? "minor" : "stopped";
  }
  switch (decision.reason) {
    case "quiet_hours": {
      return "held_quiet";
    }
    case "busy": {
      return "held_busy";
    }
    case "crisis": {
      return "crisis";
    }
    default: {
      return "held_cap";
    }
  }
}

/** Counts a decision that held or dropped a line: a point, or a day count for what came from words. */
function countDecision(
  candidate: FollowUpCandidate,
  market: string,
  decision: Exclude<InitiateDecision, { readonly action: "send" }>,
  now: number
) {
  const outcome = outcomeOf(decision);
  if (outcome === "crisis" || outcome === "minor") {
    if (memoOf(candidate.key, now)?.counted === outcome) return;
    remember(candidate.key, memoUntil(candidate), { counted: outcome });
    void countEqDay({
      name: "eq.followup",
      code: outcome === "crisis" ? "warmth_hold" : "age",
      market,
    });
    return;
  }
  countOnce(candidate, market, outcome, now);
}

/** The offer as the row a yes is read against (CC1, ER6): a draft in their own mail, which sends nothing. */
function offerDraftOf(input: {
  readonly offer: FollowUpOffer;
  readonly line: string;
  readonly occasion: string;
}) {
  return {
    source: "help" as const,
    action: "tool" as const,
    tool: "gmail-draft",
    label: input.offer === "thank_you" ? "thank-you note" : "follow-up",
    line: input.line,
    // No name: whoever made an invite wrote its names, so they come up only after the yes.
    slots: {
      draft: input.offer === "thank_you" ? "a thank-you note" : "a follow-up",
      after: input.occasion,
    },
  };
}

/** The words a candidate gets, from fixed copy, and the help record's key for them. */
async function wordsFor(input: {
  readonly candidate: FollowUpCandidate;
  readonly verdict: Extract<FollowUpVerdict, { readonly line: unknown }>;
  readonly slot: "same_day" | "next_morning";
  readonly lastNight: boolean;
  readonly plane: ControlPlane;
  readonly copy: HelpCopy;
  readonly userIds: readonly string[];
  readonly internal: boolean;
  readonly noEmoji: boolean;
  readonly warmthHeld: boolean;
  readonly connected: boolean;
  readonly theirWords: string;
  readonly now: number;
}) {
  const { candidate, verdict } = input;
  const [last, usedWarmEmoji] = await Promise.all([
    lastSentUnder(db, {
      userIds: input.userIds,
      prefix: momentKeyPrefix,
      since: new Date(0),
    }),
    input.internal
      ? Promise.resolve(false)
      : wroteMatchingSince(db, {
          userIds: input.userIds,
          since: new Date(input.now - followUpRules.warmEmojiWithinMs),
          pattern: warmEmojiPattern,
        }).catch(() => false),
  ]);
  const offer = followUpOfferFor({
    line: verdict.line,
    kind: verdict.kind,
    source: candidate.source,
    outsidePeople: candidate.outsidePeople,
    canDraft: input.connected,
  });
  const words = followUpText({
    copy: input.copy,
    line: verdict.line,
    kind: verdict.kind,
    source: candidate.source,
    slot: input.slot,
    lastNight: input.lastNight,
    heart: followUpHeart({
      line: verdict.line,
      internal: input.internal,
      usedWarmEmoji,
      prefersNoEmoji: input.noEmoji,
      warmthHeld: input.warmthHeld,
    }),
    offer,
    firstEver: last === undefined,
    lastVariant: variantOfKey(last?.key),
    theirWords: input.theirWords,
    said: candidate.source === "chat" ? candidate.said : undefined,
  });
  return {
    ...words,
    key: `help:${followUpKey(candidate, words.variant)}`,
    offerDraft:
      offer === undefined
        ? undefined
        : offerDraftOf({
            offer,
            line: words.text,
            occasion: occasionPhrase(input.plane, verdict.kind),
          }),
  };
}

/** What one person's moment line needs from the help sweep. */
interface FollowUpInput {
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
  readonly plane: ControlPlane;
  readonly copy: HelpCopy;
  /** They have a working Google connection, so their calendar is read and a draft has a home. */
  readonly connected: boolean;
  /** A clash or a bill was found this sweep and has not gone: it keeps help's last place (3.5). */
  readonly logisticsPending: boolean;
}

/**
 * One person's moment line, after their logistics in the same sweep: one after an event first,
 * and only when that sent, held and withheld nothing, one before an event (BMO7). At most one
 * line goes. What it came to, counted with no content.
 */
export async function followUpOne(
  input: FollowUpInput
): Promise<FollowUpOutcome> {
  const after = await afterFollowUpOne(input);
  if (after !== "none" && after !== "waiting") return after;
  const before = await beforeMomentOne(input).catch((cause: unknown) => {
    logFailure("before-moment sweep", cause);
    return "none" as const;
  });
  return before === "none" ? after : before;
}

/** A line after an event (EQ40 to EQ49), as it was before the lines before one. */
async function afterFollowUpOne(
  input: FollowUpInput
): Promise<FollowUpOutcome> {
  const { plane } = input;
  if (!momentsOnIn(plane, input.market)) return "none";
  const market = ownEntry(plane.markets, input.market);
  if (!market) return "none";
  const now = Date.now();
  const row = await readConversationForProactive(db, input.conversationId);
  if (!row) return "none";
  const zone = personZone(row, now);
  const workspaceId = accessScopeForUser(
    `better-auth:${input.userId}`
  ).workspaceId;
  const [kept, documents] = await Promise.all([
    momentsOf(input.userId),
    memoryOfWorkspace(db, workspaceId),
  ]);
  // Which document each chat moment is in, since its number is only one within it.
  const documentOf = new Map<string, KeptMoment>();
  const chatMoments = findChatMoments({
    moments: kept,
    now,
    zone: zone.zone,
    keyOf: (moment) => {
      const key = chatKeyOf(input.userId, moment);
      const found = kept.find(
        (each) => each.index === moment.index && each.day === moment.day
      );
      if (found) documentOf.set(key, found);
      return key;
    },
  });
  if (chatMoments.length === 0 && !input.connected) return "none";
  // Every account that is this person, as one stop holds across all of them.
  const userIds = [
    ...new Set(
      (
        await identitiesOfPerson(db, {
          userId: input.userId,
          phoneE164: row.phoneE164,
        })
      ).map((identity) => identity.userId)
    ),
  ];
  const [warmth, wrote, lastFollowUp, sentThisWeek] = await Promise.all([
    warmthHeldFor(db, { userId: input.userId, now }),
    lastWroteAt(db, { userIds }),
    lastSentUnder(db, {
      userIds,
      prefix: momentKeyPrefix,
      since: new Date(now - followUpRules.engagedWithinMs),
    }),
    countProactiveSent(db, {
      userIds,
      since: new Date(now - followUpRules.weekMs),
      prefix: momentKeyPrefix,
    }),
  ]);
  const unverified = ageModeNow(market, now) !== "full";
  const internal = market.status === "internal";
  const entries = documents.flatMap((document) => memoryEntries(document));
  const noEmoji = prefersNoEmoji(entries);
  const paced = followUpPaced({
    now,
    lastWroteAt: wrote?.getTime(),
    lastFollowUpAt: lastFollowUp?.at.getTime(),
    sentThisWeek,
    perWeek: market.proactive.followUpsPerWeek,
  });
  // The founders' evening trial: at `internal`, switched on, with a stated zone and a word from
  // them today (EQ9). Its other condition, an end within three hours, is the timing's.
  const wroteToday =
    wrote !== undefined &&
    zone.zone !== undefined &&
    new Intl.DateTimeFormat("en-CA", { timeZone: zone.zone }).format(wrote) ===
      new Intl.DateTimeFormat("en-CA", { timeZone: zone.zone }).format(now);
  const eveningTrial =
    internal &&
    market.features.momentEveningTrial === true &&
    zone.basis === "stated" &&
    wroteToday;
  // A calendar moment is never one they asked for, so nothing of their calendar is read for one
  // until a line nobody asked for could go now (PH4; plan sections 3.6 and 3.8; EQ76): someone
  // who said no, or never said yes, has nothing of theirs read, however often the sweep comes.
  const readCalendar =
    input.connected &&
    !paced &&
    (await unaskedCouldGo({
      conversationId: input.conversationId,
      row,
      zone,
      quietHours: market.proactive.quietHours,
      unverified,
      warmthHeld: warmth.held,
      eveningTrial,
      logisticsPending: input.logisticsPending,
      now,
    }));
  const subject = subjectHash(row.channel, row.externalId);
  const pastEvents = readCalendar
    ? await pastEventsOf({
        userId: input.userId,
        market: input.market,
        subject,
        now,
      })
    : [];
  const candidates = [
    ...chatMoments,
    ...findCalendarMoments({ events: pastEvents, now }),
  ]
    // A check-in they asked for first, then the oldest, which goes stale soonest.
    .toSorted(
      (one, other) =>
        Number(other.asked) - Number(one.asked) || one.endsAt - other.endsAt
    )
    .filter((candidate) => memoOf(candidate.key, now)?.withheld !== true);
  if (candidates.length === 0) return "none";
  for (const candidate of candidates) {
    const clocks = followUpClocks({
      zone: zone.zone,
      basis: zone.basis,
      country: row.country ?? undefined,
      eventZone: candidate.eventZone,
      asked: candidate.asked,
    });
    const blocked = followUpBlocked({
      asked: candidate.asked,
      group: row.group,
      unverified,
      ageStatus: row.ageStatus,
      ageAskedAgain: row.ageAskedAgainAt !== null,
      clockKnown: clocks !== undefined,
      warmthHeld: warmth.held,
    });
    if (blocked === "zone") {
      countOnce(candidate, input.market, "held_zone", now);
      continue;
    }
    if (blocked === "age" || blocked === "warmth_hold") {
      if (memoOf(candidate.key, now)?.counted !== blocked) {
        remember(candidate.key, memoUntil(candidate), { counted: blocked });
        void countEqDay({
          name: "eq.followup",
          code: blocked,
          market: input.market,
        });
      }
      continue;
    }
    if (blocked !== undefined || clocks === undefined) continue;
    const timing = followUpTiming({
      endsAt: candidate.endsAt,
      now,
      own: clocks.own,
      quietIn: clocks.quietIn,
      quietHours: market.proactive.quietHours,
      eveningTrial,
    });
    if (timing.action === "stale") {
      countOnce(candidate, input.market, "stale", now);
      continue;
    }
    if (timing.action === "wait") continue;
    if (!candidate.asked && paced) {
      countOnce(candidate, input.market, "paced", now);
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One candidate at a time, and at most one line.
    const may = await mayFollowUp({
      conversationId: input.conversationId,
      moment: {
        asked: candidate.asked,
        quietIn: clocks.quietIn,
        eveningUntil: timing.eveningUntil,
      },
    });
    if (!may) return "none";
    if (may.decision.action === "drop") {
      countDecision(candidate, input.market, may.decision, now);
      continue;
    }
    if (may.decision.action === "hold") {
      countDecision(candidate, input.market, may.decision, now);
      return "held";
    }
    // Logistics first: never the day's last help place when a clash or a bill is waiting for it.
    if (
      input.logisticsPending &&
      helpDailyCap - (may.helpToday?.all ?? 0) <= 1
    ) {
      countOnce(candidate, input.market, "held_cap", now);
      return "held";
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const [messagesSince, recentMessages] = await Promise.all([
      theirWordsSince(db, {
        userIds,
        since: new Date(candidate.endsAt),
        limit: 5,
      }),
      theirWordsSince(db, {
        userIds,
        since: new Date(now - 24 * 60 * 60_000),
        limit: 5,
      }),
    ]);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const answers = await askAbout({
      candidate,
      market: input.market,
      subject: may.subject,
      now,
      zone: clocks.own,
      messagesSince,
      recentMessages,
    });
    const verdict = candidate.asked
      ? askedVerdict(candidate, answers, timing.closesAt - now <= lastSweepMs)
      : unaskedVerdict(candidate, answers);
    // One request a person a sweep: an answer that never came is asked again at the next.
    if ("unread" in verdict) return "waiting";
    if ("withheld" in verdict) {
      remember(candidate.key, memoUntil(candidate), {
        withheld: true,
        counted: verdict.withheld,
      });
      void countEqDay({
        name: "eq.followup",
        code: verdict.withheld,
        market: input.market,
      });
      return "withheld";
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const words = await wordsFor({
      candidate,
      verdict,
      slot: timing.slot,
      lastNight: timing.lastNight,
      plane,
      copy: input.copy,
      userIds: may.userIds,
      internal,
      noEmoji,
      warmthHeld: warmth.held,
      connected: input.connected,
      theirWords: recentMessages.join("\n"),
      now,
    });
    // In a meeting with someone, it waits for the next sweep after it ends (WT13).
    const busy = input.connected
      ? // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await inMeetingNow({
          userId: input.userId,
          market: input.market,
          subject: may.subject,
          now,
        })
      : undefined;
    if (busy !== undefined) {
      countOnce(candidate, input.market, "held_busy", now);
      return "held";
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- At most one goes in a sweep.
    const reached: ReachOutcome = await reachPerson({
      kind: "help",
      helpKind: "moment",
      conversationId: input.conversationId,
      key: words.key,
      text: words.text,
      askedForThisTime: false,
      moment: {
        asked: candidate.asked,
        quietIn: clocks.quietIn,
        eveningUntil: timing.eveningUntil,
      },
      offerDraft: words.offerDraft,
      // It starts an interaction unless they wrote in the last three hours (gate 1).
      opensInteraction:
        wrote === undefined || now - wrote.getTime() > interactionGapMs,
    });
    if ("outcome" in reached) {
      if (reached.outcome !== "sent") return "held";
      countOnce(candidate, input.market, "sent", now);
      if (candidate.index !== undefined) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- The one that went.
        await markMomentDone({
          userId: input.userId,
          index: candidate.index,
          documentKey: documentOf.get(candidate.key)?.documentKey,
          market: input.market,
        }).catch((cause: unknown) => {
          logFailure("follow-up done", cause);
        });
      }
      return "sent";
    }
    countDecision(candidate, input.market, reached, now);
    if (reached.action === "hold") return "held";
  }
  return "waiting";
}
