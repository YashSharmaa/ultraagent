/**
 * A good-luck line before an event, in the help sweep (field round 1, B8; decisions BMO1 to BMO8):
 * "Good luck at Sam's game today ❤️". Every rule is pure, in `core/proactive/moments.ts`; this
 * reads what they need, asks the one quick request, and sends through `reachPerson`, which
 * decides again with everything fresh. It runs only when the line after an event sent nothing this
 * sweep, so at most one moment line a sweep goes, and it shares that line's pacing: three a week
 * across both, one a day as help's cap for the kind, and only to someone who wrote since the last.
 *
 * Nothing of their calendar is read for one until a line nobody asked for could go to them now
 * (PH4, EQ76). A verdict that withholds a line is kept in this process until the event starts, a
 * key with no words. What we did is an `eq.followup` point under `before`, once per event and
 * outcome; why one was withheld for what someone said is a day count (EQ17).
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { beforeMoments } from "@config/settings";
import { productionComposition } from "@compose/production";
import { ageModeNow } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { familyNamedIn, prefersNoEmoji } from "@core/memory/moments";
import type { CalendarEvent } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import type { DecideAnswer } from "@core/ports/llm";
import { helpDailyCap } from "@core/proactive/decide";
import { statusSwitchOn } from "@core/proactive/help";
import type { HelpCopy } from "@core/proactive/help";
import {
  beforeCacheKeyOf,
  beforeKeyPrefix,
  beforeMomentRulesSchema,
  beforePaced,
  beforeQuestions,
  beforeState,
  beforeText,
  beforeTiming,
  beforeVerdict,
  findBeforeMoments,
  followUpBlocked,
  followUpClocks,
  followUpHeart,
  followUpKey,
  followUpRules,
  variantOfKey,
  warmEmojiPattern,
} from "@core/proactive/moments";
import type { BeforeCandidate } from "@core/proactive/moments";
import { memoryEntries } from "@core/rights/memory";
import { asUntrustedData } from "@core/safety/untrusted";
import type { EqFollowUpOutcome } from "@core/telemetry/eq";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import {
  countProactiveSent,
  helpKeyPrefix,
  identitiesOfPerson,
  lastSentUnder,
  lastWroteAt,
  momentKeyPrefix,
  readConversationForProactive,
  theirWordsSince,
  wroteMatchingSince,
} from "@db/services/proactive";
import { warmthHeldFor } from "@db/services/warmth-hold";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { countEqDay, eqPoint } from "../eq/counts";
import { onGoogleAccount } from "../google-workspace/client";
import { momentsOnIn } from "../memory/moments";
import { mayFollowUp, reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { inMeetingNow } from "./busy";

/** The rules, from the one settings file, checked once. */
const rules = beforeMomentRulesSchema.parse(beforeMoments);

const askLimitMs = 3000;
const readLimitMs = 10_000;
/** Someone who wrote this recently is still in an interaction, and a line of ours opens none. */
const interactionGapMs = 3 * 60 * 60_000;
const rememberedMost = 2000;

/** What this process decided about an event before it, until it starts. A key with no words. */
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
  candidate: BeforeCandidate,
  patch: { readonly withheld?: true; readonly counted?: string }
) {
  decided.set(candidate.key, {
    ...decided.get(candidate.key),
    until: candidate.startsAt,
    ...patch,
  });
  if (decided.size > rememberedMost) {
    const [oldest] = decided.keys();
    if (oldest !== undefined) decided.delete(oldest);
  }
}

function countOnce(
  candidate: BeforeCandidate,
  market: string,
  outcome: EqFollowUpOutcome,
  now: number
) {
  if (memoOf(candidate.key, now)?.counted === outcome) return;
  remember(candidate, { counted: outcome });
  eqPoint({ name: "eq.followup", kind: "before", outcome, market });
}

function backgroundCtl(market: string, subject: string, limitMs: number): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(limitMs),
    correlationHash: subject,
  };
}

/** What starts on their calendar in the look-ahead, in a read of its own. A failure reads as nothing. */
async function eventsAheadOf(input: {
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
            timeMin: new Date(input.now).toISOString(),
            timeMax: new Date(
              input.now + rules.lookAheadHours * 60 * 60_000
            ).toISOString(),
            maxResults: 50,
          },
          callCtl
        ),
    });
  } catch (cause) {
    logFailure("before-moment calendar read", cause);
    return [];
  }
}

/** The one quick request for an event before it (`moment-before-v1`, family `message`). */
async function askAbout(input: {
  readonly candidate: BeforeCandidate;
  readonly market: string;
  readonly subject: string;
  readonly now: number;
  readonly zone: string;
  readonly recentMessages: readonly string[];
}): Promise<readonly DecideAnswer[] | undefined> {
  // A registry this process cannot read is a question that failed: nothing goes (fail closed).
  const prompts = await turnPrompts({ market: input.market }).catch(
    (cause: unknown) => {
      logFailure("before-moment question", cause);
      return undefined;
    }
  );
  if (prompts === undefined) return undefined;
  const questions = beforeQuestions({
    prompts,
    candidate: input.candidate,
    hasRecentMessages: input.recentMessages.length > 0,
  });
  const result = await productionComposition
    .stackFor(input.market)
    .llm.decide(
      {
        route: "triage",
        // An event's title, a family member's name and their words, on the message family's
        // chain: Jev first wherever policy lets it read them, Decisions behind it, as for the line
        // after (PH5).
        family: "message",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify(
                    beforeState({
                      candidate: input.candidate,
                      now: input.now,
                      zone: input.zone,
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
        promptCacheKey: beforeCacheKeyOf(prompts),
      },
      backgroundCtl(input.market, input.subject, askLimitMs)
    )
    .catch((cause: unknown) => {
      logFailure("before-moment question", cause);
      return undefined;
    });
  return result?.answers;
}

/** What a line before came to for one person in a sweep, counted with no content. */
export type BeforeOutcome = "sent" | "held" | "withheld" | "waiting" | "none";

/**
 * One person's line before an event, when nothing after one went this sweep. At most one goes.
 */
export async function beforeMomentOne(input: {
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
  readonly plane: ControlPlane;
  readonly copy: HelpCopy;
  readonly connected: boolean;
  readonly logisticsPending: boolean;
}): Promise<BeforeOutcome> {
  if (
    // The founders' switch, at this market's status (FON1, cold audit control-plane-2).
    !statusSwitchOn(
      rules.enabled,
      ownEntry(input.plane.markets, input.market)?.status
    ) ||
    !input.connected ||
    !momentsOnIn(input.plane, input.market)
  ) {
    return "none";
  }
  const market = ownEntry(input.plane.markets, input.market);
  if (!market) return "none";
  const now = Date.now();
  const row = await readConversationForProactive(db, input.conversationId);
  if (!row) return "none";
  const zone = personZone(row, now);
  const unverified = ageModeNow(market, now) !== "full";
  const ownClocks = followUpClocks({
    zone: zone.zone,
    basis: zone.basis,
    country: row.country ?? undefined,
    eventZone: undefined,
    asked: false,
  });
  const warmth = await warmthHeldFor(db, { userId: input.userId, now });
  if (
    ownClocks === undefined ||
    followUpBlocked({
      asked: false,
      group: row.group,
      unverified,
      ageStatus: row.ageStatus,
      ageAskedAgain: row.ageAskedAgainAt !== null,
      clockKnown: true,
      warmthHeld: warmth.held,
    }) !== undefined
  ) {
    return "none";
  }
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
  const [wrote, lastFollowUp, sentThisWeek] = await Promise.all([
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
  const pacing = {
    now,
    lastWroteAt: wrote?.getTime(),
    lastFollowUpAt: lastFollowUp?.at.getTime(),
    sentThisWeek,
    perWeek: market.proactive.followUpsPerWeek,
  };
  // Nothing of their calendar is read until a line nobody asked for could go now (PH4, EQ76).
  if (beforePaced({ ...pacing, lastInSeriesAt: undefined, rules })) {
    return "none";
  }
  const may = await mayFollowUp({
    conversationId: input.conversationId,
    moment: { asked: false, quietIn: ownClocks.quietIn },
  });
  if (may?.decision.action !== "send") return "none";
  if (input.logisticsPending && helpDailyCap - (may.helpToday?.all ?? 0) <= 1) {
    return "held";
  }
  const workspaceId = accessScopeForUser(
    `better-auth:${input.userId}`
  ).workspaceId;
  const subject = subjectHash(row.channel, row.externalId);
  const [documents, events] = await Promise.all([
    memoryOfWorkspace(db, workspaceId),
    eventsAheadOf({ userId: input.userId, market: input.market, subject, now }),
  ]);
  const entries = documents.flatMap((document) => memoryEntries(document));
  const candidates = findBeforeMoments({
    events,
    now,
    family: familyNamedIn(entries),
    rules,
  })
    .toSorted((one, other) => one.startsAt - other.startsAt)
    .filter((candidate) => memoOf(candidate.key, now)?.withheld !== true);
  for (const candidate of candidates) {
    const clocks = followUpClocks({
      zone: zone.zone,
      basis: zone.basis,
      country: row.country ?? undefined,
      eventZone: candidate.eventZone,
      asked: false,
    });
    if (clocks === undefined) continue;
    const timing = beforeTiming({
      startsAt: candidate.startsAt,
      now,
      own: clocks.own,
      quietIn: clocks.quietIn,
      quietHours: market.proactive.quietHours,
      rules,
    });
    if (timing.action === "stale") {
      countOnce(candidate, input.market, "stale", now);
      continue;
    }
    if (timing.action === "wait") continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- One candidate at a time, and at most one line.
    const [inSeries, already] = await Promise.all([
      lastSentUnder(db, {
        userIds,
        prefix: `${helpKeyPrefix}${candidate.seriesPrefix}`,
        since: new Date(now - rules.seriesOncePerDays * 24 * 60 * 60_000),
      }),
      lastSentUnder(db, {
        userIds,
        prefix: `${helpKeyPrefix}${candidate.key}:`,
        since: new Date(now - 2 * 24 * 60 * 60_000),
      }),
    ]);
    if (already !== undefined) continue;
    if (
      beforePaced({ ...pacing, lastInSeriesAt: inSeries?.at.getTime(), rules })
    ) {
      countOnce(candidate, input.market, "paced", now);
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const recentMessages = await theirWordsSince(db, {
      userIds,
      since: new Date(now - 24 * 60 * 60_000),
      limit: 5,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const answers = await askAbout({
      candidate,
      market: input.market,
      subject: may.subject,
      now,
      zone: clocks.own,
      recentMessages,
    });
    const verdict = beforeVerdict(candidate, answers, rules);
    // One request a person a sweep: an answer that never came is asked again at the next.
    if ("unread" in verdict) return "waiting";
    if ("withheld" in verdict) {
      remember(candidate, { withheld: true, counted: verdict.withheld });
      void countEqDay({
        name: "eq.followup",
        code: verdict.withheld,
        market: input.market,
      });
      return "withheld";
    }
    const internal = market.status === "internal";
    // oxlint-disable-next-line eslint/no-await-in-loop -- The one that may go.
    const [last, usedWarmEmoji] = await Promise.all([
      lastSentUnder(db, {
        userIds,
        prefix: `${helpKeyPrefix}${beforeKeyPrefix}`,
        since: new Date(0),
      }),
      internal
        ? Promise.resolve(false)
        : wroteMatchingSince(db, {
            userIds,
            since: new Date(now - followUpRules.warmEmojiWithinMs),
            pattern: warmEmojiPattern,
          }).catch(() => false),
    ]);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const everMoment = await lastSentUnder(db, {
      userIds,
      prefix: momentKeyPrefix,
      since: new Date(0),
    });
    const words = beforeText({
      copy: input.copy,
      verdict,
      heart: followUpHeart({
        line: "warm",
        internal,
        usedWarmEmoji,
        prefersNoEmoji: prefersNoEmoji(entries),
        warmthHeld: warmth.held,
      }),
      firstEver: everMoment === undefined,
      lastVariant: variantOfKey(last?.key),
      theirWords: recentMessages.join("\n"),
    });
    // In a meeting with someone, it waits for the next sweep after it ends (WT13).
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const busy = await inMeetingNow({
      userId: input.userId,
      market: input.market,
      subject: may.subject,
      now,
    });
    if (busy !== undefined) {
      countOnce(candidate, input.market, "held_busy", now);
      return "held";
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- At most one goes in a sweep.
    const reached = await reachPerson({
      kind: "help",
      helpKind: "moment",
      conversationId: input.conversationId,
      key: `help:${followUpKey(candidate, words.variant)}`,
      text: words.text,
      askedForThisTime: false,
      moment: { asked: false, quietIn: clocks.quietIn },
      opensInteraction:
        wrote === undefined || now - wrote.getTime() > interactionGapMs,
    });
    if ("outcome" in reached) {
      if (reached.outcome !== "sent") return "held";
      countOnce(candidate, input.market, "sent", now);
      return "sent";
    }
    countOnce(
      candidate,
      input.market,
      reached.action === "hold" ? "held_cap" : "stopped",
      now
    );
    if (reached.action === "hold") return "held";
  }
  return candidates.length === 0 ? "none" : "waiting";
}
