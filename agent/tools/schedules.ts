import { defineDynamic, type ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { promptsFor } from "@agent/lib/registry/call";
import { resolveModeValue } from "@agent/lib/mode";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import {
  memoryPrompt,
  noteClockSentBack,
  notesOn,
  changeUnproved,
  ourLastReplyKeys,
  ownSentenceGate,
  ownWordsInSession,
  ownWordsSinceOurReply,
  saysEndingVerb,
  sessionHasRead,
  shownAround,
  slotApproval,
  takenAsLooking,
  zoneOfConversation,
  type EndingVerb,
} from "@agent/lib/messaging/taint";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { oneReplyIn } from "@agent/lib/messaging/one-reply";
import { productionComposition } from "@compose/production";
import type { SlotHold } from "@core/safety/provenance";
import {
  asUntrustedData,
  newWordsInOwnWords,
  writtenInOwnWords,
} from "@core/safety/untrusted";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { scanForCards } from "@core/safety/card-guard";
import {
  bareHourIsTheirs,
  clockIsTheirs,
  clockShownIn,
  clockTimeIsTheirs,
  mayNameAClock,
  onTheirStretchOfDays,
  readWhen,
  rightClock,
  whenIsTheirs,
  whenOnTheirClock,
  whenShownIn,
} from "@core/safety/when-said";
import {
  askedToGoOn,
  endAsked,
  ownWordsChars,
} from "@agent/lib/errands/control";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { turnHoldsOneMessage } from "@agent/lib/orchestration/start";
import {
  runReportKeyPrefix,
  scheduledReportIdentity,
} from "@agent/lib/schedules/identity";
import { postScheduledRunRoute } from "@agent/lib/schedules/request";
import {
  jobWords,
  mostRemindersRead,
  namesReminderCacheKey,
  namesReminderQuestions,
  reminderNamedFrom,
  remindersToldOf,
  runsFiredIn,
  sameAskAlreadySet,
  sameReminder,
  scheduleListSummary,
  scheduleOwner,
  scheduleSummary,
  storedUpdateReach,
  toldKey,
  whenSaid,
  whichReminder,
} from "@agent/lib/schedules/tools";
import { scheduleTimingSchema } from "@shared/schedules/timing";
import type { ScheduleTiming } from "@shared/schedules/timing";
import {
  createScheduledAgentJob,
  DuplicateReminderError,
  getScheduledAgentRunInput,
  getScheduledAgentRunInputForReport,
  jobOfRun,
  listScheduledAgentJobs,
  RoutineLimitError,
  scheduledJobReach,
  scheduledJobStatus,
  updateScheduledAgentJob,
  waitingRunOfConversation,
} from "@db/services/scheduled-agent-jobs";
import { armReminder } from "@agent/lib/schedules/exact";
import { lineInTheirLanguage } from "@agent/lib/schedules/their-language";
import { withoutWordsForgottenSince } from "@agent/lib/messaging/forgotten-words";
import { db } from "@db";
import {
  reserveOutboundMessage,
  wordsAnsweringQuestion,
} from "@db/services/messaging";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { registeredTool, toolWords } from "@agent/lib/registry/define";
import { armsCounted } from "@config/settings";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { countedReading } from "@core/control-plane/arms-counted";
import { settledAt } from "@core/turn/chance";
import { quickThresholds } from "@core/turn/questions";
import { ownEntry } from "@core/control-plane/decide";
import { dayBeginsAt, quietHoursEnd } from "@core/proactive/decide";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";

const schedulesCreateWords = toolWords("tool/schedules-create");
const schedulesUpdateWords = toolWords("tool/schedules-update");

const scheduleWords = (input: {
  readonly prompt?: string | undefined;
  readonly say?: string | undefined;
}) => [input.prompt, input.say].filter(Boolean).join("\n");

/**
 * When it would go, as they can check it, where that is what is being asked about: on their own
 * clock with their zone named, never the instant a model wrote (RH7, W7).
 */
function whenItGoes(
  timing: ScheduleTiming | undefined,
  zone: string | undefined
) {
  const when = timing && readWhen(timing);
  return when ? whenShownIn(when, zone) : undefined;
}

/**
 * When it goes, as the question says it (RV-3): "on weekdays at 09:00" and "every day at 09:00"
 * read as they are, and a day takes "for" ("for Fri 20 Nov, 17:45").
 */
function whenAsked(when: string | undefined) {
  if (when === undefined) return "";
  return /^(?:on|every)\b/u.test(when) ? ` ${when}` : ` for ${when}`;
}

/**
 * What they are asked about a reminder, in its own words. A word in it that nothing can place is
 * put as a note always was, because a reminder is a note that comes back to them later. Where it
 * has words of its own to send, those are shown, since they are what goes; a job is shown cut to
 * what a chat can read, saying how much more there is (RV-3). A new routine, and a change of a
 * routine's instructions, says it is a routine's (`doing`, RTW2, RTW7).
 */
function reminderAsked(
  input: {
    readonly prompt?: string | undefined;
    readonly say?: string | undefined;
    readonly timing?: ScheduleTiming | undefined;
  },
  holds: readonly SlotHold[],
  zone: string | undefined,
  doing = "set this reminder"
) {
  const finding = holds.find((hold) => hold.finding)?.finding;
  const words = scheduleWords(input);
  const when = whenItGoes(input.timing, zone);
  const others = holds.filter((hold) => !hold.finding);
  const asked = `Okay to ${doing}${whenAsked(when)}?`;
  if (finding) {
    return [memoryPrompt(words, finding, asked), notesOn(others, words)]
      .filter((part) => part !== "")
      .join(" ");
  }
  const shown = input.say ?? shownAround(input.prompt ?? "", undefined);
  return [
    asked,
    // One full stop: none after words that already end with one (as `memoryPrompt`).
    shown === "" ? "" : `"${shown}"${/[.!?]$/u.test(shown) ? "" : "."}`,
    notesOn(others, `${words} ${when ?? ""}`),
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/**
 * A once-time a model wrote that is not a clock time they named since our last reply goes back to
 * the model with the one they did, as a refusal it reads, and is never asked of them (W7, ruling
 * R7). Only where their words tie to it for sure (`rightClock`); anything else, or a read that
 * fails, goes to the gate as before.
 */
async function clockSentBack(
  auth: ToolContext["session"]["auth"],
  timing: ScheduleTiming | undefined
) {
  if (timing?.kind !== "once") return undefined;
  const turn = turnAttributes(auth);
  const when = readWhen(timing);
  if (!turn || when?.kind !== "once") return undefined;
  try {
    const [zone, own] = await Promise.all([
      zoneOfConversation(turn.conversationId),
      ownWordsSinceOurReply(turn),
    ]);
    const right = rightClock(when, own, zone, Date.now());
    const [only] = right ?? [];
    if (right === undefined || only === undefined) return undefined;
    await noteClockSentBack(turn);
    const reason =
      right.length === 1
        ? `That is not the time they said. They said ${only.shown}, which is ${only.iso}; set it with that time.`
        : `That is not a time they said. They said ${right.map((item) => `${item.shown} (${item.iso})`).join(" or ")}; set it with the one they meant.`;
    return { type: "denied" as const, reason };
  } catch (cause) {
    logFailure("reminder clock", cause);
    return undefined;
  }
}

/** A reminder's gate, with a wrong clock time sent back to the model first (W7). */
function clockFirst<
  TInput extends { readonly timing?: ScheduleTiming | undefined },
>(policy: ReturnType<typeof slotApproval<TInput>>): typeof policy {
  return {
    ...policy,
    request: async (context) =>
      (await clockSentBack(context.session.auth, context.toolInput?.timing)) ??
      policy.request(context),
  };
}

/** How long the reading of whether they asked for this change may take. Past it, they are asked. */
const changeAskedMs = 1500;
const changeAskedId = "asks_change";
const changeAskedArtifact = "question/schedules.asks-change";
/** Stable per question, never per person. */
const changeAskedCacheKey = "schedules-asks-change-v1";

/**
 * Whether their own message since our last reply asks for this reminder's words, or this routine's
 * instructions, to be changed from `before` to `after` (RTW10): one typed question on the decision
 * layer, in the registry's words from the turn's own view, never a word list or a rule about where
 * their words sit. It reads only their own typed words, as `ownWordsSinceOurReply` leaves them,
 * never a forward's, a quote's, a transcript's, a page's or a tool's, cut once by the caller
 * (`ownWordsRead`, RDF5), beside the two texts. Only a
 * clear yes from an arm measured on it counts (`armsCounted`, as OA20), at the seed's own
 * line `asksFrom`, set above the quick line because a request NOT to change it read 0.75 there
 * (RTW12): a no, an unsure reading, the failover's yes, a late or failed call, all are no.
 */
async function changeAsked(
  turn: TurnAttributes,
  read: {
    readonly own: string;
    readonly before: string;
    readonly after: string;
  }
) {
  const signal = AbortSignal.timeout(changeAskedMs);
  // A question the view cannot word fails as the call does, which is no (PRG80's way).
  const settled = await Promise.resolve()
    .then(() => turnPrompts({ turnKey: turn.turnKey, market: turn.market }))
    .then(async (prompts) => {
      const question = asDecideQuestion(prompts.question(changeAskedArtifact), {
        id: changeAskedId,
      });
      const result = await productionComposition
        .stackFor(turn.market)
        .llm.decide(
          {
            route: "triage",
            family: "message",
            channel: turn.channel,
            input: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      message: read.own,
                      before: read.before,
                      after: read.after,
                    }),
                  },
                ],
              },
            ],
            questions: [question],
            oneJudgment: [question],
            promptCacheKey: changeAskedCacheKey,
          },
          { market: turn.market, signal, correlationHash: turn.subjectHash }
        );
      // Only an arm measured on it counts (ARM1); its yes line is the seed's own `asksFrom`, above
      // the quick line (RTW12).
      const counted = countedReading(
        armsCounted,
        prompts,
        changeAskedArtifact,
        result.answeredBy
      );
      return counted === undefined
        ? undefined
        : settledAt(
            result.answers.find(({ id }) => id === changeAskedId),
            { yesFrom: counted.line("asksFrom"), noBelow: quickThresholds.no }
          );
    })
    .catch((cause: unknown) => {
      logFailure("reminder change asked", cause);
      return undefined;
    });
  // An answer that came after the deadline is no reading, whatever the adapter did with the signal.
  return settled === "yes" && !signal.aborted;
}

/** Their own words since our last reply, cut once, so every check below reads the same (RDF5). */
async function ownWordsRead(turn: TurnAttributes) {
  return (await ownWordsSinceOurReply(turn)).slice(0, ownWordsChars);
}

/**
 * Whether new words for a saved reminder or routine are theirs to set (RTW10), in two steps and
 * nothing more:
 * 1. The pre-filter, in code (`newWordsInOwnWords`): every address, link and number whole, and every
 *    word, short words included and in every script, one it already says or one they typed since
 *    our last reply. So nothing a page, a forward or a model wrote can enter it, and a change that
 *    fails here asks without a call.
 * 2. The proof, on the decision layer (`changeAsked`): their own message, alone, read as asking for
 *    this text to now say the new words, given what it said before. A yes lets it go; anything
 *    else asks.
 * Both read the same cut of their words (RDF5).
 */
async function wordsAsked(
  turn: TurnAttributes,
  read: {
    readonly own: string;
    readonly before: string;
    readonly after: string;
  }
) {
  return (
    newWordsInOwnWords(read.after, read.before, read.own) &&
    (await changeAsked(turn, read))
  );
}

/** How long the reading of whether their message asks for this reminder alone may take (TTL1). */
const onlyThisMs = 1500;
const onlyThisId = "asks_only_this";
const onlyThisArtifact = "question/schedules.asks-only-this";
/** Stable per question, never per person. */
const onlyThisCacheKey = "schedules-asks-only-this-v1";
/** How much of a reminder's words the reading is given. */
const onlyThisWordsChars = 300;

/** What a reminder call does, as the reading of whether it is all they asked is told it (TTL1). */
type DoneToIt =
  | "set it"
  | "move it to a new time"
  | "change its words"
  | "move it and change its words"
  | "pause it"
  | "turn it back on"
  | "delete it";

/**
 * Whether their own message since our last reply asks for nothing but this one call does to one
 * reminder (TTL1): one typed question on the decision layer, in the registry's words from the turn's
 * own view, never a word list. Their words as `ownWordsRead` cuts them, what the call does, and the
 * reminder's words. Only a clear yes from an arm measured on it counts (`armsCounted`, ARM1), at the
 * seed's own line `onlyFrom`: a no, an unsure reading, the failover's yes, a late or failed call,
 * all are no, and the turn goes on to the model as before.
 */
async function onlyThisAsked(
  turn: TurnAttributes,
  read: {
    readonly own: string;
    readonly done: DoneToIt;
    readonly reminder: string;
  }
) {
  const signal = AbortSignal.timeout(onlyThisMs);
  // A question the view cannot word fails as the call does, which is no (PRG80's way).
  const settled = await Promise.resolve()
    .then(() => turnPrompts({ turnKey: turn.turnKey, market: turn.market }))
    .then(async (prompts) => {
      const question = asDecideQuestion(prompts.question(onlyThisArtifact), {
        id: onlyThisId,
      });
      const result = await productionComposition
        .stackFor(turn.market)
        .llm.decide(
          {
            route: "triage",
            family: "message",
            channel: turn.channel,
            input: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      message: read.own,
                      done: read.done,
                      reminder: read.reminder.slice(0, onlyThisWordsChars),
                    }),
                  },
                ],
              },
            ],
            questions: [question],
            oneJudgment: [question],
            promptCacheKey: onlyThisCacheKey,
          },
          { market: turn.market, signal, correlationHash: turn.subjectHash }
        );
      const counted = countedReading(
        armsCounted,
        prompts,
        onlyThisArtifact,
        result.answeredBy
      );
      return counted === undefined
        ? undefined
        : settledAt(
            result.answers.find(({ id }) => id === onlyThisId),
            { yesFrom: counted.line("onlyFrom"), noBelow: quickThresholds.no }
          );
    })
    .catch((cause: unknown) => {
      logFailure("reminder alone", cause);
      return undefined;
    });
  // An answer that came after the deadline is no reading, whatever the adapter did with the signal.
  return settled === "yes" && !signal.aborted;
}

/**
 * Whether this turn may end on the reminder's own line (TTL1), read beside the call's own write so
 * it adds as little as it can to the wait: the turn held one message of theirs (S10), and their own
 * words ask for nothing but what this call does to one reminder with words of its own to send
 * (`onlyThisAsked`). A routine, a turn with no chat, no words of theirs, or a read that fails is no.
 * Started as the call starts; the caller reads it only where the result holds nothing more for the
 * model to say, and nothing here can fail the call.
 */
async function asksOnlyThis(
  context: ToolContext,
  which: () => Promise<
    { readonly done: DoneToIt; readonly reminder: string } | undefined
  >
) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return false;
  try {
    const [one, own, asked] = await Promise.all([
      turnHoldsOneMessage(turn),
      ownWordsSinceOurReply(turn),
      which(),
    ]);
    // Words past the cut are words no reading saw, and they may ask more: it goes on.
    if (
      !one ||
      asked === undefined ||
      own.trim() === "" ||
      own.length > ownWordsChars
    ) {
      return false;
    }
    return await onlyThisAsked(turn, { own, ...asked });
  } catch (cause) {
    logFailure("reminder alone", cause);
    return false;
  }
}

/** What an update does to a reminder, as the reading of TTL1 is told it. */
function doneByUpdate(input: {
  readonly prompt?: string | undefined;
  readonly say?: string | undefined;
  readonly status?: "active" | "paused" | "deleted" | undefined;
  readonly timing?: ScheduleTiming | undefined;
}): DoneToIt {
  const words = input.prompt !== undefined || input.say !== undefined;
  if (input.timing !== undefined) {
    return words ? "move it and change its words" : "move it to a new time";
  }
  if (words) return "change its words";
  return input.status === "deleted"
    ? "delete it"
    : input.status === "paused"
      ? "pause it"
      : "turn it back on";
}

/**
 * The turn ends on a reminder's own line (TTL1) only where its result says `alone`, which code sets
 * only once that line landed, the result holds nothing more for the model to say, and the reading
 * above said yes. eve ends a step only where every call in it ends it.
 */
const endsWhenAlone = z.looseObject({ alone: z.literal(true) });

/** How far ahead an interval's first run may start and still be one they set going now (RDF3). */
const startsWithinRounds = 1;

/**
 * Whether a new time for something they saved is one their own words since our last reply show
 * (RDF3): `whenIsTheirs` on their clock, against those words alone, never a weekday or a time said
 * on an earlier turn. Where those words name its clock time ("make that 8 pm"), its day may come
 * from their own words the session still holds, as the slot gate reads it (KX16): a reminder for
 * Sunday at 7 pm moved to 8 pm keeps Sunday. A bare hour they typed for the change ("make that
 * 9", "move it to 7") shows a time at that hour in either half of the day, its day kept the same
 * way (`bareHourIsTheirs`, BHC1): the half is the model's reading, which the Done line says back.
 * An interval also starts within a round of now, since its `anchoredAt`, which no word of theirs
 * shows, could hold it off for years. A time written in words, or worked out by a model, is not
 * shown, and asks.
 */
function timeShown(
  timing: ScheduleTiming,
  own: { readonly recent: string; readonly session: string },
  zone: string | undefined,
  now: number
) {
  const when = readWhen(timing);
  if (when === undefined) return false;
  if (
    timing.kind === "interval" &&
    Date.parse(timing.anchoredAt) >
      now + startsWithinRounds * timing.everyMinutes * 60_000
  ) {
    return false;
  }
  const theirs = whenOnTheirClock(when, zone);
  return (
    whenIsTheirs(theirs, own.recent, now) ||
    ((clockIsTheirs(theirs, own.recent) ||
      bareHourIsTheirs(theirs, own.recent)) &&
      whenIsTheirs(theirs, own.session, now))
  );
}

/**
 * Whether a time is one they named, which goes through their quiet hours (EVA1): the model's word
 * for it, and positive proof in their own words since our last reply that they carry its clock
 * time (`clockTimeIsTheirs`), or in the session's where those name that clock time ("make that
 * 8 pm" for a reminder asked a turn ago). "In 3 days" names a day and no time, so a time on it is
 * ours and waits for daytime: one set from "in 4320 minutes" went at 5:11 am (BU-6). A bare hour
 * they typed since our last reply for a change ("make that 6") is theirs at that hour, as it proves
 * the change (`bareHourIsTheirs`, BHC1), so 6:00 am goes at 6, not when quiet hours end; one typed
 * on an earlier turn is not. A rhythm keeps the model's word, which nothing reads. A reading that
 * fails is no proof.
 */
async function timeTheirs(
  context: ToolContext,
  timing: ScheduleTiming,
  zone: string | undefined,
  said: boolean | undefined
) {
  if (said !== true || timing.kind === "interval") return said === true;
  const turn = turnAttributes(context.session.auth);
  const when = readWhen(timing);
  if (!turn || when === undefined) return false;
  const theirs = whenOnTheirClock(when, zone);
  try {
    const now = Date.now();
    const recent = await ownWordsRead(turn);
    return (
      clockTimeIsTheirs(theirs, recent, now) ||
      bareHourIsTheirs(theirs, recent) ||
      clockIsTheirs(theirs, await ownWordsInSession(context.session.auth))
    );
  } catch (cause) {
    logFailure("reminder time named", cause);
    return false;
  }
}

/** A turn of the five-minute steps `quietHoursEnd` walks in. */
const quietStepMs = 5 * 60_000;

/** A day, for a time whole days from now. */
const dayMs = 24 * 60 * 60_000;

/**
 * A once-time we chose, moved out of their quiet hours to when those end on their clock (EVA2), as
 * the daytime hold would send it (`reachPerson`): "in 4320 minutes" asked at 5:11 am goes at 8 am.
 * Their market's own quiet hours; a time outside them, a repeat, no zone or a plane that cannot be
 * read leave it as it is, and the hold still holds it. With `dayStart`, it goes when their quiet
 * hours end on its own day, earlier or later than it was set (BHC5).
 */
async function inTheirDaytime(
  timing: ScheduleTiming,
  zone: string | undefined,
  market: string,
  dayStart = false
): Promise<ScheduleTiming> {
  if (timing.kind !== "once" || zone === undefined) return timing;
  const asked = Date.parse(timing.at);
  const quietHours = await productionComposition.source
    .effective()
    .then(({ plane }) => ownEntry(plane.markets, market)?.proactive.quietHours)
    .catch(() => undefined);
  if (quietHours === undefined || Number.isNaN(asked)) return timing;
  // Whole days of theirs go as that day starts, at any hour asked (BHC5).
  const at = dayStart
    ? dayBeginsAt({ timezone: zone, quietHours, now: asked })
    : asked;
  const ends = quietHoursEnd({ timezone: zone, quietHours, now: at });
  const goes = ends - at > quietStepMs ? ends : at;
  return goes === asked
    ? timing
    : { ...timing, at: new Date(goes).toISOString() };
}

/**
 * Whether a once-time we chose sits on the day their own words since our last reply name as so
 * many whole days or weeks from now, with no clock time of theirs (`onTheirStretchOfDays`, BHC5):
 * "in 3 days" asked at 8:39 am goes that day as it starts, not at 8:39. Where the model says they
 * named a time, it moves only one that is whole days from now, the minute asked, since a clock of
 * the model's own may be one their words gave that our readers cannot read ("after work"). A
 * reading that fails is no such day, and the time is left to the quiet-hours move alone.
 */
async function daysTheyCounted(
  turn: TurnAttributes | undefined,
  timing: ScheduleTiming,
  zone: string | undefined,
  said: boolean | undefined
) {
  const when = readWhen(timing);
  if (
    !turn ||
    zone === undefined ||
    timing.kind !== "once" ||
    when?.kind !== "once"
  ) {
    return false;
  }
  const now = Date.now();
  const offDay = (((Date.parse(timing.at) - now) % dayMs) + dayMs) % dayMs;
  if (said === true && Math.min(offDay, dayMs - offDay) > quietStepMs) {
    return false;
  }
  try {
    return onTheirStretchOfDays(
      whenOnTheirClock(when, zone),
      await ownWordsRead(turn),
      now
    );
  } catch (cause) {
    logFailure("reminder whole days", cause);
    return false;
  }
}

/**
 * Whether their own words since our last reply ask for this status (RDF4, RDF8). The typed reading
 * decides: a pause or a delete goes on only where the reading of an end (`endAsked`,
 * `question/errand.asks-end`) says yes, and turning one back on only where the reading of a go on
 * (`askedToGoOn`, `question/schedules.asks-resume`) does. Words only ever add a question: the
 * reading is asked where their words hold this door's own (`statusWords`) or the stopping preset's
 * for that verb (`saysEndingVerb`), which errand_control's door reads after the same reading, so a
 * status that goes there goes here too, and "turn off" or "band kar do" still pause here as before
 * (the cold check of RDF8). Words in neither list ask, and save the call. "Don't cancel anything"
 * holds "cancel", and is no proof of anything.
 */
async function statusAsked(
  turn: TurnAttributes,
  status: "active" | "paused" | "deleted",
  job: { readonly say: string | null; readonly prompt: string },
  own: string
) {
  if (
    !statusWords[status].test(own) &&
    !saysEndingVerb(statusVerb[status], own)
  ) {
    return false;
  }
  if (status === "active") return askedToGoOn(turn, jobWords(job), own);
  const prompts = await turnPrompts({
    turnKey: turn.turnKey,
    market: turn.market,
  });
  return (await endAsked(turn, prompts, own)) === "yes";
}

type UpdateContext = Parameters<
  ReturnType<
    typeof slotApproval<z.infer<typeof updateScheduleInputSchema>>
  >["request"]
>[0];

type UpdateGate = ReturnType<
  typeof slotApproval<z.infer<typeof updateScheduleInputSchema>>
>["request"];
type UpdateVerdict = Awaited<ReturnType<UpdateGate>>;

/**
 * A change to something they saved (RDF1): a reminder's or a routine's words, its time or its
 * status. On a session that has read anything, it goes with no question only on positive proof
 * that they asked for each part of it, by their own words since our last reply: new words by
 * `wordsAsked`, a new time by `timeShown`, a new status by `statusAsked`. A part with no proof asks,
 * at every market status, and never falls through to a check that says nothing: the slot gate is
 * still asked first, so a refusal stays a refusal and its own reasons stay on the question, and
 * where it would let the call go, it asks anyway. With every part proved, a plain reminder and a
 * routine that only reads (`onlyReads`, whose runs hold reads alone, `routineReadsOnly`) go; a
 * routine that may act still takes every check of the gate. Turning back on a routine that may act
 * needs that proof on every session. A new `prompt` for a reminder that sends its own words changes
 * nothing they will read (its runs send `say`), so it goes back to the model, in the registry's
 * words (`note/schedules.words-in-say`), and nobody is asked about it.
 *
 * On a session that has read nothing, nothing but they and the model wrote anything on it, so it is
 * as before (RTW10): new words alone that are theirs go, and the rest goes to the gate.
 */
async function savedChangeSet(
  context: UpdateContext,
  gate: UpdateGate
): Promise<UpdateVerdict> {
  const input = context.toolInput;
  const { auth } = context.session;
  const turn = turnAttributes(auth);
  if (input === undefined || !turn) return await gate(context);
  let read;
  try {
    const owner = scheduleOwner(context);
    const [hasRead, job, own, zone] = await Promise.all([
      sessionHasRead(auth),
      scheduledJobReach(owner.scope, owner.conversation, input.id),
      ownWordsRead(turn),
      zoneOfConversation(turn.conversationId),
    ]);
    read = { hasRead: hasRead === true, job, own, zone };
  } catch (cause) {
    logFailure("reminder change", cause);
    return changeUnproved(auth, context.callId);
  }
  const { hasRead, job, own, zone } = read;
  // Not one of theirs here: the gate judges its id, and nothing is changed by it.
  if (job === undefined) return await gate(context);
  if (job.say !== null && input.prompt !== undefined) {
    // In the registry's words, from the turn's own view (PRG297's way).
    const prompts = await turnPrompts({
      turnKey: turn.turnKey,
      market: turn.market,
    });
    const reason = prompts.text("note/schedules.words-in-say", {
      id: input.id,
    }).text;
    return { type: "denied" as const, reason };
  }
  const mayAct = job.say === null && !job.onlyReads;
  const words = input.say ?? input.prompt;
  const before = input.say === undefined ? job.prompt : (job.say ?? job.prompt);
  if (!hasRead && !(input.status === "active" && mayAct)) {
    // As before (RTW10): new words alone, for a plain reminder or a routine that only reads.
    const wordsAlone =
      words !== undefined &&
      input.status === undefined &&
      input.timing === undefined &&
      (job.say === null
        ? job.onlyReads && input.say === undefined
        : input.say !== undefined);
    return wordsAlone && (await wordsAsked(turn, { own, before, after: words }))
      ? "not-applicable"
      : await gate(context);
  }
  const now = Date.now();
  // Where a new time is all it changes and that time is what lacks proof, its question says what
  // the time was read as, never that they did not ask (BHC2).
  let readAs: string | undefined;
  // A reading that fails is no proof (RDF1).
  const proved = await Promise.resolve()
    .then(async () => {
      const timeProved =
        input.timing === undefined ||
        timeShown(
          input.timing,
          { recent: own, session: await ownWordsInSession(auth) },
          zone,
          now
        );
      // Only where their own words could have led to a time: a time that only something read
      // could have led to keeps the line of what our check saw.
      if (
        !timeProved &&
        words === undefined &&
        input.status === undefined &&
        mayNameAClock(own)
      ) {
        const when = readWhen(input.timing);
        readAs = when === undefined ? undefined : clockShownIn(when, zone);
      }
      return (
        timeProved &&
        (words === undefined ||
          (await wordsAsked(turn, { own, before, after: words }))) &&
        (input.status === undefined ||
          (await statusAsked(turn, input.status, job, own)))
      );
    })
    .catch((cause: unknown) => {
      logFailure("reminder change proved", cause);
      return false;
    });
  if (proved) return mayAct ? await gate(context) : "not-applicable";
  const held = await gate(context);
  return held === "not-applicable"
    ? changeUnproved(auth, context.callId, readAs)
    : held;
}

/** A change's gate, with a change to something they saved proved or asked first (RDF1). */
function savedChangeFirst(
  policy: ReturnType<
    typeof slotApproval<z.infer<typeof updateScheduleInputSchema>>
  >
): typeof policy {
  const { probe } = policy;
  return {
    ...policy,
    request: (context) => savedChangeSet(context, policy.request),
    probe:
      probe === undefined
        ? undefined
        : (context) => savedChangeSet(context, probe),
  };
}

/** A change's gate, with the reminder our last reply spoke of put first (O5). */
function thatReminderFirst<TInput extends { readonly id: string }>(
  policy: ReturnType<typeof slotApproval<TInput>>
): typeof policy {
  return {
    ...policy,
    request: async (context) =>
      (await reminderSentBack(context)) ?? policy.request(context),
  };
}

/**
 * Says it is set, or changed, in one line built by code from the stored job (W7): what it says and
 * when it goes on their clock, so the time they read is the time it goes and no model restates it.
 * Whether that line landed; with no chat of theirs, or a send that fails, the model says it. A job
 * that no longer stands as the line says (a forget or a change in another chat of theirs while the
 * line was written) gets no line, and its status now, so nothing says it is set (OH17). A second
 * line for the same reminder in one turn is not sent under the first one's key and called said.
 */
async function toldBack(
  context: ToolContext,
  job: Parameters<typeof jobWords>[0] &
    Parameters<typeof whenSaid>[0] & {
      readonly id: string;
    },
  zone: string | undefined,
  how: "set" | "paused" | "deleted"
): Promise<{
  readonly told: boolean;
  readonly changed?: { readonly nowStands: string; readonly how: string };
}> {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return { told: false };
  const begun = Date.now();
  try {
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.tasks;
    // A job with no words of its own: its prompt is the model's instruction ("Tell the user the
    // rate only if..."), never a line they read. Set, it says when; paused or deleted, the model
    // says which (KX22).
    if (!job.say && how !== "set") return { told: false };
    const template =
      how === "paused"
        ? copy.reminderPaused
        : how === "deleted"
          ? copy.reminderDeleted
          : job.say
            ? copy.reminderSet
            : copy.reminderSetJob;
    const when = whenSaid(job, zone);
    const what = jobWords(job);
    // In the language they wrote in, with code's own time and words in it, or else in English (OH4).
    // A forget in another chat of theirs that landed while it was written takes its words (OH12).
    const line = withoutWordsForgottenSince(
      scheduleOwner(context).scope.workspaceId,
      begun,
      (await lineInTheirLanguage({
        turn,
        template,
        when,
        what,
        at: job.nextRunAt,
        zone,
      })) ?? template.replaceAll("{{when}}", when).replaceAll("{{what}}", what)
    );
    const stands = (await scheduledJobStatus(job.id)) ?? "gone";
    if (stands !== (how === "set" ? "active" : how)) {
      return { told: false, changed: { nowStands: stands, how } };
    }
    const key = toldKey(turn.turnKey, how, job.id);
    const reserved = await reserveOutboundMessage(db, {
      conversationId: turn.conversationId,
      channel: turn.conversation.channel,
      idempotencyKey: key,
      turnKey: turn.turnKey,
      body: line,
    });
    // A line under this key went already this turn (a second change to the same reminder, or a
    // replay), and it may say what no longer stands: the model says this one (OH29).
    if (reserved === undefined) return { told: false };
    const sent = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key,
      reserved,
      body: line,
      bubbles: [line],
      threadTo: turn.threadTo,
      // Where one reply holds, it rides in the turn's one answer, ahead of it, and goes alone as the
      // turn settles if the model adds nothing (RBC5); its key still names the reminder (S13, JM3).
      ride: oneReplyIn(turn.market) ? "turn" : undefined,
    });
    return { told: sent === "landed" || sent === "deferred" };
  } catch (cause) {
    logFailure("reminder told back", cause);
    return { told: false };
  }
}

/**
 * A change to a reminder other than the one our last reply spoke of goes back to the model with
 * that one, or to ask them which (O5, `whichReminder`): which one a bare "that" means is not the
 * model's guess. Our last line is a reply or question of ours, or a reminder that went off (OG9).
 * Undefined is the gate as before, also where a read fails.
 */
async function reminderSentBack(
  context: Parameters<
    ReturnType<typeof slotApproval<{ readonly id: string }>>["request"]
  >[0]
) {
  const target = context.toolInput?.id;
  const turn = turnAttributes(context.session.auth);
  if (target === undefined || !turn) return undefined;
  try {
    const keys = await ourLastReplyKeys(turn);
    const fired = await Promise.all(runsFiredIn(keys).map(jobOfRun));
    const spoken = [
      ...new Set([
        ...remindersToldOf(keys),
        ...fired.flatMap((job) => (job ? [job.id] : [])),
      ]),
    ];
    if (spoken.length === 0) return undefined;
    const owner = scheduleOwner(context);
    const [reminders, own, zone] = await Promise.all([
      listScheduledAgentJobs(owner.scope, owner.conversation),
      ownWordsSinceOurReply(turn),
      zoneOfConversation(turn.conversationId),
    ]);
    const named = await reminderNamed(turn, own, [
      ...reminders.filter(
        (job) => job.id === target || spoken.includes(job.id)
      ),
      ...reminders.filter(
        (job) => job.id !== target && !spoken.includes(job.id)
      ),
    ]);
    const which = whichReminder({ target, spoken, reminders, named });
    if (which.kind === "stands") return undefined;
    const said = (job: (typeof reminders)[number]) =>
      `${jobWords(job)}${whenSaid(job, zone)} (id ${job.id})`;
    const reason =
      which.kind === "back"
        ? `That is not the reminder they mean: change ${said(which.to)} instead.`
        : `Which reminder they mean cannot be told: ${which.among
            .map(said)
            .join(" or ")}. Ask them which, and change nothing until they say.`;
    return { type: "denied" as const, reason };
  } catch (cause) {
    logFailure("which reminder", cause);
    return undefined;
  }
}

/** How long the reading of which reminder they named may take. Past it, it is unsure. */
const reminderNamedMs = 1500;

/**
 * Which reminder their words since our last line name by what it is about (OG9): one typed question
 * per reminder, the ones in play first. No words of theirs names none; a late or failed reading is
 * unsure, which asks rather than letting a change stand on a guess.
 */
async function reminderNamed(
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  own: string,
  asked: readonly (Parameters<typeof jobWords>[0] & { readonly id: string })[]
) {
  if (own.trim() === "") return { kind: "none" as const };
  const read = asked.slice(0, mostRemindersRead);
  // The words are the turn's view of the registry: one this process cannot read fails as the call
  // does, which is unsure and asks (decision PRG80).
  const answers = await turnPrompts(turn)
    .then((prompts) => namesReminderQuestions(prompts, read.length))
    .then((questions) =>
      productionComposition.stackFor(turn.market).llm.decide(
        {
          route: "triage",
          family: "message",
          channel: turn.channel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify({
                      message: own.slice(0, 1000),
                      reminders: read.map((job, at) => ({
                        reminder: at + 1,
                        says: job.say ?? null,
                        about: job.prompt.slice(0, 300),
                      })),
                    })
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: namesReminderCacheKey,
        },
        {
          market: turn.market,
          signal: AbortSignal.timeout(reminderNamedMs),
          correlationHash: turn.subjectHash,
        }
      )
    )
    .then((result) => result.answers)
    .catch((cause: unknown) => {
      logFailure("which reminder", cause);
      return undefined;
    });
  return reminderNamedFrom(read, answers);
}

/**
 * What the model hears where the job changed while its line was written (OH17): elsewhere, or a
 * reminder due within those seconds went off, which is no change of theirs (OH24).
 */
const changedNote = (changed: {
  readonly nowStands: string;
  readonly how: string;
}) =>
  changed.nowStands === "completed"
    ? `It went off as this ran, so it is done: say that, and never that it is ${changed.how}.`
    : `It was changed from another chat of theirs as this ran and is now ${changed.nowStands}: say that, and never that it is ${changed.how}.`;

/** What the model hears once code has said it is set (W7). */
const toldNote =
  "A line built from the stored reminder, saying it is set and when it goes, is in the chat already: never restate it or its time. In your reply say only what that line does not: another thing they asked, or a condition they gave. Nothing else to say is fine.";

type StoredJob = Awaited<ReturnType<typeof listScheduledAgentJobs>>[number];

/**
 * The reminder a new one takes the place of (QM4), as its approval decided it on a session that
 * has read anything, by call, from the approval to the call that stores it (RDF2), with the line
 * its question adds. Null is none. A call with no entry there on such a session replaces nothing.
 * A few hundred at most; only a reminder left standing beside the new one comes of one going
 * missing.
 */
const replacing = new Map<
  string,
  { readonly job: StoredJob; readonly line: string } | null
>();
const replacingLimit = 500;

function noteReplacing(
  callId: string | undefined,
  decided: { readonly job: StoredJob; readonly line: string } | null
) {
  if (callId === undefined) return;
  replacing.set(callId, decided);
  const oldest = replacing.keys().next().value;
  if (replacing.size > replacingLimit && oldest !== undefined) {
    replacing.delete(oldest);
  }
}

type CreateInput = z.infer<typeof createScheduleInputSchema>;
type CreatePolicy = ReturnType<typeof slotApproval<CreateInput>>;
type CreateContext = Parameters<CreatePolicy["request"]>[0];

/**
 * Whether a new once-reminder, on a session that has read anything, would take the place of one of
 * theirs set a moment ago (`sameAskAlreadySet`, QM4), and whether their own words since our last
 * reply prove they asked for that (RDF2): a replacement is a change to what they saved, so it needs
 * the proof new words for it would (`wordsAsked`: every word theirs or the old one's, and their
 * message read as asking for it, the arm through `armsCounted`). Undefined where it replaces
 * nothing, or the session read nothing, which is as before.
 */
async function replacementRead(context: CreateContext) {
  const input = context.toolInput;
  const turn = turnAttributes(context.session.auth);
  if (input?.timing.kind !== "once" || !turn) return undefined;
  try {
    if ((await sessionHasRead(context.session.auth)) !== true) return undefined;
    const owner = scheduleOwner(context);
    const say = input.say && scanForCards(input.say).scrubbed;
    const prompt = scanForCards(input.prompt).scrubbed;
    const [stored, own, zone] = await Promise.all([
      listScheduledAgentJobs(owner.scope, owner.conversation),
      ownWordsRead(turn),
      zoneOfConversation(turn.conversationId),
    ]);
    const job = await sameAskAlreadySet({
      turn,
      stored,
      asked: { prompt, say: say ?? null },
      at: Date.parse(input.timing.at),
      now: Date.now(),
    });
    if (job === undefined) {
      noteReplacing(context.callId, null);
      return undefined;
    }
    noteReplacing(context.callId, {
      job,
      line: `It would take the place of ${jobWords(job)}${whenSaid(job, zone)}, set earlier.`,
    });
    return {
      proved: await wordsAsked(turn, {
        own,
        before: job.say ?? job.prompt,
        after: say ?? prompt,
      }),
    };
  } catch (cause) {
    logFailure("reminder replaced", cause);
    noteReplacing(context.callId, null);
    return undefined;
  }
}

/**
 * Create's gate, with a replacement nothing proved they asked for asked first (RDF2): the gate is
 * still asked, so a refusal stays one, and where it would let the call go, it asks, with the
 * reminder it takes the place of named on the question, so their yes is to both.
 */
function replacementFirst(policy: CreatePolicy): CreatePolicy {
  const asked = async (
    context: CreateContext,
    gate: CreatePolicy["request"]
  ) => {
    const read = await replacementRead(context);
    const held = await gate(context);
    return read === undefined || read.proved || held !== "not-applicable"
      ? held
      : changeUnproved(context.session.auth, context.callId);
  };
  const { probe } = policy;
  return {
    ...policy,
    request: (context) => asked(context, policy.request),
    probe: probe === undefined ? undefined : (context) => asked(context, probe),
    prompt: (call) => {
      const question = policy.prompt(call);
      const line = replacing.get(call.callId)?.line;
      return line === undefined ? question : `${question} ${line}`;
    },
  };
}

/**
 * What a new once-reminder takes the place of when it is stored (QM4, RDF2): on a session that has
 * read anything, only what its approval decided, and nothing where it decided nothing here; on one
 * that read nothing, the reading of the same ask, as before.
 */
async function replacedOnRun(
  context: ToolContext,
  read: () => Promise<StoredJob | undefined>
) {
  const decided = replacing.get(context.callId);
  replacing.delete(context.callId);
  if (decided !== undefined) return decided?.job;
  return (await sessionHasRead(context.session.auth)) === false
    ? read()
    : undefined;
}

const createScheduleInputSchema = z.object({
  missedRunPolicy: z.enum(["run_latest", "catch_up"]).default("run_latest"),
  prompt: z.string().trim().min(1).max(8_000),
  say: z.string().trim().min(1).max(500).optional(),
  // A job that only looks something up and tells them (RV-2): its runs hold reads alone. No
  // description, as `say` has none: every word here is on every route (the compaction line, EQ77).
  onlyLooksUp: z.boolean().optional(),
  theyNamedTheTime: z
    .boolean()
    .default(false)
    .describe(schedulesCreateWords.parameter("theyNamedTheTime")),
  timing: scheduleTimingSchema,
});

export const createSchedule = registeredTool("tool/schedules-create", {
  inputSchema: createScheduleInputSchema,
  endsTurn: (output) => endsWhenAlone.safeParse(output).success,
  // A job that runs later with tools is what a planted line would want most, so it is judged as
  // a note is. A plain reminder goes out in its own words with no model (`sendReminder`), only
  // to them, so it sets with no question unless it carries somewhere to go, a number to call or
  // an order that is not theirs (decision Y1). A routine that only looks something up and tells
  // them holds reads alone in its runs, enforced on every call (`routineReadsOnly`), so the step
  // check has nothing beyond them to read either (RV-2); what was read still judges its words.
  approval: clockFirst(
    replacementFirst(
      slotApproval<z.infer<typeof createScheduleInputSchema>>(
        "schedules-create",
        {
          // A job with no words of its own to send runs its instructions: a routine's, said so (RTW7).
          ask: (input, _notes, holds, zone) =>
            reminderAsked(
              input,
              holds,
              zone,
              input.say === undefined ? "set this routine" : undefined
            ),
          // A routine that only looks something up reaches only them too (W32, ruling R11): its runs
          // hold reads alone, so its words are held only for what a planted line would be after even
          // there (a link, an address, a long number, an order or something disguised not theirs).
          reach: (input) =>
            input.say !== undefined || input.onlyLooksUp === true
              ? "back_to_them"
              : "anywhere",
          stepReach: (input) =>
            input.say !== undefined || input.onlyLooksUp === true
              ? "back_to_them"
              : "anywhere",
          // Sent with no model, or run with reads alone (`routineReadsOnly`): its steps may be
          // their order in other words (QY3).
          ordersAsSteps: (input) =>
            input.say !== undefined || input.onlyLooksUp === true,
          // A routine nobody marked as one that only looks, held as words that go anywhere, may still
          // be one: typed readings of its steps decide, whether they only look and tell them and
          // whether they are their own ask, and two clear yeses set it to run with reads alone
          // (SXS2-C2-10, `takenAsLooking`). A routine that acts asks, and keeps its tools.
          routineSteps: (input) =>
            input.say === undefined && input.onlyLooksUp !== true
              ? input.prompt
              : undefined,
        }
      )
    )
  ),
  async execute(input, context) {
    const owner = scheduleOwner(context);
    const routing = await resolveTurnRouting(context.session.auth);
    const turn = turnAttributes(context.session.auth);
    const zone = turn
      ? await zoneOfConversation(turn.conversationId)
      : undefined;
    const say = input.say && scanForCards(input.say).scrubbed;
    const prompt = scanForCards(input.prompt).scrubbed;
    // Whether the turn may end on its own line, read beside the write: a plain reminder's (TTL1).
    const alone = asksOnlyThis(context, () =>
      Promise.resolve(
        say === undefined ? undefined : { done: "set it", reminder: say }
      )
    );
    const timeNamed = await timeTheirs(
      context,
      input.timing,
      zone,
      input.theyNamedTheTime
    );
    // A time we chose in their quiet hours is set as they end, when the hold would send it, so the
    // line they read says when it goes (EVA2); one on the day their whole days name, as it starts
    // (BHC5).
    const dayStart =
      !timeNamed &&
      (await daysTheyCounted(turn, input.timing, zone, input.theyNamedTheTime));
    const timing = timeNamed
      ? input.timing
      : await inTheirDaytime(input.timing, zone, routing.market, dayStart);
    // The same ask said again, in other words or more fully, takes the place of the one set a
    // moment ago, so one ask is one reminder (QM4).
    const onceAt = timing.kind === "once" ? Date.parse(timing.at) : undefined;
    // On a session that has read anything, only one its approval proved or asked about (RDF2).
    const replaces =
      turn && onceAt !== undefined
        ? await replacedOnRun(context, () =>
            listScheduledAgentJobs(owner.scope, owner.conversation).then(
              (stored) =>
                sameAskAlreadySet({
                  turn,
                  stored,
                  asked: { prompt, say: say ?? null },
                  at: onceAt,
                  now: Date.now(),
                })
            )
          ).catch((cause: unknown) => {
            logFailure("reminder same", cause);
            return undefined;
          })
        : undefined;
    // Its runs hold reads only (RV-2): what let it set with no question, whether a model marked it
    // or the readings of its steps took it as a check of theirs that only looks (SXS2-C2-10).
    const onlyReads =
      input.onlyLooksUp === true || takenAsLooking(context.callId);
    let job;
    try {
      job = await createScheduledAgentJob(owner.scope, {
        ...owner.conversation,
        market: routing.market,
        missedRunPolicy: input.missedRunPolicy,
        // Its task in the model's words, as its call sent them (registry batch 7b, PRG238).
        prompt: { framed: framedFromModel(prompt), read: "schedules-create" },
        prompts: await promptsFor({ market: routing.market }),
        say,
        timeNamed,
        onlyReads,
        timing,
        // The same once-reminder twice within the hour is one (W17, S09).
        notTwice: (existing) =>
          sameReminder(existing, { prompt, say: say ?? null }),
      });
    } catch (cause) {
      if (cause instanceof DuplicateReminderError) {
        return {
          notSet: true,
          already: { id: cause.job.id, goesShown: whenSaid(cause.job, zone) },
          message: `That reminder is already set${whenSaid(cause.job, zone)}: ${jobWords(cause.job)}. Set nothing more for it and change nothing of it; tell them it is already set.`,
        };
      }
      // As many routines as anyone may hold (decision NL11): said plainly, and nothing is set.
      if (cause instanceof RoutineLimitError) {
        return {
          notSet: true,
          message: `${cause.message} Ask which one to stop first (schedules-list), and set nothing until they say.`,
        };
      }
      throw cause;
    }
    if (replaces) {
      await updateScheduledAgentJob(
        owner.scope,
        owner.conversation,
        replaces.id,
        {
          status: "deleted",
        }
      );
    }
    // A reminder due within the minute goes at its own moment, not on the next tick (NL12).
    armReminder(job);
    // Asked for more often than a routine may run, it runs every 15 minutes, and they hear that.
    const slower =
      input.timing.kind === "interval" &&
      job.timing.kind === "interval" &&
      job.timing.everyMinutes > input.timing.everyMinutes
        ? `It checks every ${String(job.timing.everyMinutes)} minutes, the most often a routine runs: tell them so.`
        : undefined;
    // Their own instruction is the consent for it, kept with what it says.
    auditLater({
      type: "consent.recorded",
      actor: { kind: "user" },
      subject: routing.correlationHash,
      market: routing.market,
      channel: routing.channel,
      target: { kind: "schedule", id: job.id },
      traceId: routing.traceId,
      reasonCode: "proactive_requested",
    });
    // What they hear back: each thing set, with when it goes, as a person checks it, in a line
    // code builds from the stored job (W7). A one-word "set." left a second thing asked in the same
    // message unsaid in 4 of 5 runs (decision WQ2), so where that line could not go, the model says it.
    const { told, changed } = await toldBack(context, job, zone, "set");
    // Where code moved the time it worked out, why, so the reply never calls it a failure (RLN1).
    const timeNote = await timeNoteOf(
      timing === input.timing ? undefined : dayStart,
      { turnKey: turn?.turnKey, market: routing.market },
      () => timeTheirs(context, input.timing, zone, true)
    );
    const goes = {
      ...scheduleSummary(job, zone),
      goes: whenItGoes(timing, zone) ?? null,
    };
    const said = {
      ...(timeNote === undefined ? goes : { ...goes, timeNote }),
      sayBack: changed
        ? changedNote(changed)
        : told
          ? toldNote
          : 'In your reply, say back every reminder and schedule you set in this turn, each in a few words with when it goes (its goes) and any condition they gave, in one line. Never just "set".',
    };
    const shown = replaces
      ? {
          ...said,
          replaced: `It takes the place of ${jobWords(replaces)}${whenSaid(replaces, zone)}, set a moment ago for the same thing, which is gone now: say so in a few words, never that there are two.`,
        }
      : said;
    // A routine stored to run with reads alone is said back as one, so the reply never promises
    // an email or a text its runs would refuse (SXS2-C2-10's cold check).
    const readsOnly =
      onlyReads && say === undefined
        ? await readsOnlyNote({
            turnKey: turn?.turnKey,
            market: routing.market,
          })
        : undefined;
    const withReads = readsOnly === undefined ? shown : { ...shown, readsOnly };
    const result = slower === undefined ? withReads : { ...withReads, slower };
    // Its own line said it all, nothing here is left for the model to say (no time code moved, with
    // its note or without one, no change elsewhere, nothing replaced, no routine's note, no stored
    // error), and their message asked for nothing more: the turn ends on that line, with no model
    // call to say nothing (TTL1).
    const saidItAll =
      told &&
      changed === undefined &&
      timing === input.timing &&
      timeNote === undefined &&
      !replaces &&
      readsOnly === undefined &&
      slower === undefined &&
      job.lastError === null;
    return saidItAll && (await alone) ? { ...result, alone: true } : result;
  },
});

/**
 * What the model hears where code moved a time we chose (RLN1), from the registry: to the day their
 * whole days name as it starts (BHC5, `note/schedules.day-start`), or out of their quiet hours (EVA2,
 * `note/schedules.quiet-hours`). Both say it is set on purpose, that nothing failed, and that no
 * time was asked for or is to be put back: on 2026-12-10 the live reply to "remind me in 3 days to
 * call the bank" said it could not be set for the requested 2:58 pm. Undefined where nothing moved
 * or the registry cannot be read, and the reply rests on the line already in the chat. None either
 * where their own words carry the clock time the model gave, whatever its word on that (the cold
 * check of RLN1: "at 11 pm tonight" set with `theyNamedTheTime` false goes at 8 am, and the note
 * would have it never say that 11 pm was asked): the reply may then say why it moved.
 */
async function timeNoteOf(
  dayStart: boolean | undefined,
  asked: { readonly turnKey: string | undefined; readonly market: string },
  theirs: () => Promise<boolean>
) {
  if (dayStart === undefined || (await theirs())) return undefined;
  try {
    const prompts = await turnPrompts(asked);
    return prompts.text(
      dayStart ? "note/schedules.day-start" : "note/schedules.quiet-hours"
    ).text;
  } catch (cause) {
    logFailure("reminder time note", cause);
    return undefined;
  }
}

/**
 * What the model hears of a routine stored to run with reads alone (RV-2, SXS2-C2-10), from the
 * registry (`note/schedules.reads-only`): it only looks things up and tells them, and sends,
 * shares, pays for or changes nothing. A registry that cannot be read gives no line, and the
 * reply rests on the routine's own words, as before.
 */
async function readsOnlyNote(asked: {
  readonly turnKey: string | undefined;
  readonly market: string;
}) {
  try {
    const prompts = await turnPrompts(asked);
    return prompts.text("note/schedules.reads-only").text;
  } catch (cause) {
    logFailure("reads only note", cause);
    return undefined;
  }
}

export const listSchedules = registeredTool("tool/schedules-list", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const owner = scheduleOwner(context);
    const turn = turnAttributes(context.session.auth);
    const [jobs, zone] = await Promise.all([
      listScheduledAgentJobs(owner.scope, owner.conversation),
      turn ? zoneOfConversation(turn.conversationId) : undefined,
    ]);
    // Each one's time on their clock (`goesShown`), as they will read it (W7, RH7).
    return jobs.map((job) => scheduleListSummary(job, zone));
  },
});

const updateScheduleInputSchema = z
  .object({
    id: formats.uuid(),
    prompt: z.string().trim().min(1).max(8_000).optional(),
    // A reminder's new words, as create's `say`: no description, every word here is on every route.
    say: z.string().trim().min(1).max(500).optional(),
    status: z.enum(["active", "paused", "deleted"]).optional(),
    theyNamedTheTime: z
      .boolean()
      .optional()
      .describe(schedulesUpdateWords.parameter("theyNamedTheTime")),
    timing: scheduleTimingSchema.optional(),
  })
  .refine(
    ({ prompt, say, status, timing }) =>
      prompt !== undefined ||
      say !== undefined ||
      status !== undefined ||
      timing !== undefined,
    { message: "Provide at least one schedule change." }
  );

/** What they would say themselves to want a reminder paused, back on or gone. */
const statusWords = {
  paused:
    /\b(?:pause|stop|hold|mute|silence|snooze|skip|turn(?:ed)? off|roko|rok do|band)\b|रोक|बंद/iu,
  active:
    /\b(?:resume|restart|start|unpause|continue|back on|turn(?:ed)? on|again|chalu|shuru)\b|चालू|शुरू/iu,
  deleted:
    /\b(?:delete|remove|cancel|stop|forget|get rid|drop|clear|hatao|hata do|mitao|band)\b|हटा|मिटा|बंद/iu,
} as const;

/** The stopping preset's verb for a status, as errand_control asks it (RDF8). */
const statusVerb = {
  paused: "pause",
  active: "resume",
  deleted: "cancel",
} as const satisfies Record<string, EndingVerb>;

const statusSaid = {
  paused: "pause",
  active: "turn back on",
  deleted: "delete",
} as const;

export const updateSchedule = registeredTool("tool/schedules-update", {
  inputSchema: updateScheduleInputSchema,
  endsTurn: (output) => endsWhenAlone.safeParse(output).success,
  // What create holds back it holds back here, or a planted line would rewrite what is there.
  // Pausing or deleting has to be something they said this turn: a real id does not show who
  // decided to do it. A reminder's id is checked against its owner when it runs.
  approval: thatReminderFirst(
    clockFirst(
      savedChangeFirst(
        slotApproval<z.infer<typeof updateScheduleInputSchema>>(
          "schedules-update",
          {
            ask: (input, notes, holds, zone) =>
              input.prompt === undefined &&
              input.say === undefined &&
              input.timing === undefined
                ? `Okay to ${statusSaid[input.status ?? "paused"]} this reminder? ${notes}`.trim()
                : // New instructions with no words of its own to send are a routine's: a
                  // plain reminder's new `prompt` is sent back to `say` before this (RMV6, RTW2).
                  reminderAsked(
                    input,
                    holds,
                    zone,
                    input.prompt !== undefined && input.say === undefined
                      ? "change this routine"
                      : undefined
                  ),
            theirVerb: ({ status }) =>
              status === undefined ? undefined : statusWords[status],
            // Where the job as stored sends it: a new time for a plain reminder reaches only them;
            // new words reach anywhere, theirs let through first by `savedChangeSet` (KAK1, RMV9).
            reach: storedUpdateReach,
          }
        )
      )
    )
  ),
  async execute({ id, theyNamedTheTime, prompt, say, ...rest }, context) {
    const owner = scheduleOwner(context);
    // Whether the turn may end on its own line, read beside the write, with the stored reminder's
    // words; a routine, or one that is not theirs here, is no (TTL1).
    const alone = asksOnlyThis(context, async () => {
      const stored = (
        await listScheduledAgentJobs(owner.scope, owner.conversation)
      ).find((job) => job.id === id);
      return stored?.say
        ? {
            done: doneByUpdate({ prompt, say, ...rest }),
            reminder: stored.say,
          }
        : undefined;
    });
    const turn = turnAttributes(context.session.auth);
    const zone = turn
      ? await zoneOfConversation(turn.conversationId)
      : undefined;
    // A new task in the model's words, as its call sent them (registry batch 7b, PRG238); a
    // reminder's new words scrubbed of a card number, as a new one's are.
    const patch = {
      ...rest,
      say: say === undefined ? undefined : scanForCards(say).scrubbed,
      prompt:
        prompt === undefined
          ? undefined
          : {
              task: {
                framed: framedFromModel(prompt),
                read: "schedules-update",
              },
              prompts: await promptsFor({
                market: (await resolveTurnRouting(context.session.auth)).market,
              }),
            },
    };
    // A new time is only theirs if this says so and their words show it (EVA1), whoever named the
    // one it replaces; one we chose in their quiet hours is set as they end, as a new one is (EVA9).
    const timeNamed =
      patch.timing === undefined
        ? undefined
        : await timeTheirs(context, patch.timing, zone, theyNamedTheTime);
    // One whose time we chose, moved by a model to a clock time of its own on the day their whole
    // days name, goes as that day starts, as a new one does: the live BU-6 run of 2026-12-10 set it
    // so, then moved it back to the minute asked in the same turn (BHC5). One whose time was theirs
    // keeps the model's time, its own clock time on a change of day.
    const dayStart =
      patch.timing !== undefined &&
      timeNamed !== true &&
      (await daysTheyCounted(turn, patch.timing, zone, theyNamedTheTime)) &&
      (await listScheduledAgentJobs(owner.scope, owner.conversation)
        .then((stored) => stored.find((job) => job.id === id)?.timeNamed)
        .catch((cause: unknown) => {
          logFailure("reminder whole days", cause);
          return undefined;
        })) === false;
    const timing =
      patch.timing === undefined || timeNamed === true
        ? patch.timing
        : await inTheirDaytime(
            patch.timing,
            zone,
            (await resolveTurnRouting(context.session.auth)).market,
            dayStart
          );
    let job;
    try {
      job = await updateScheduledAgentJob(
        owner.scope,
        owner.conversation,
        id,
        timing === undefined ? patch : { ...patch, timing, timeNamed }
      );
    } catch (cause) {
      // A resume past the cap on routines (NL11; finding 140): said plainly, and it stays paused.
      if (cause instanceof RoutineLimitError) {
        return {
          notSet: true,
          message: `${cause.message} It stays paused. Ask which one to stop first (schedules-list), and resume nothing until they say.`,
        };
      }
      throw cause;
    }
    if (!job) throw new Error("Schedule not found.");
    // Said back by code from the stored job, as a new one is (W7).
    const { told, changed } = await toldBack(
      context,
      job,
      zone,
      job.status === "deleted"
        ? "deleted"
        : job.status === "paused"
          ? "paused"
          : "set"
    );
    // When a new time really goes, as a new one says it (EVA9), and where code moved the time the
    // model worked out, why: the live turn of 2026-12-10 moved 8:00 am back to the minute asked,
    // was moved to 8:00 am again, and called that a failure (RLN1).
    const timeNote = await timeNoteOf(
      timing === undefined ||
        patch.timing === undefined ||
        timing === patch.timing
        ? undefined
        : dayStart,
      {
        turnKey: turn?.turnKey,
        market:
          turn?.market ??
          (await resolveTurnRouting(context.session.auth)).market,
      },
      () =>
        patch.timing === undefined
          ? Promise.resolve(false)
          : timeTheirs(context, patch.timing, zone, true)
    );
    const goesAt =
      timing === undefined ? {} : { goes: whenItGoes(timing, zone) ?? null };
    const goes = timeNote === undefined ? goesAt : { ...goesAt, timeNote };
    if (changed) {
      return {
        ...scheduleSummary(job, zone),
        ...goes,
        sayBack: changedNote(changed),
      };
    }
    if (!told) return { ...scheduleSummary(job, zone), ...goes };
    const shown = { ...scheduleSummary(job, zone), ...goes, sayBack: toldNote };
    // Its own line said it all (no time code moved, with its note or without one, no stored error, a
    // reminder with words of its own), and their message asked for nothing more: the turn ends on
    // that line (TTL1).
    return timing === patch.timing &&
      timeNote === undefined &&
      job.lastError === null &&
      job.say !== null &&
      (await alone)
      ? { ...shown, alone: true }
      : shown;
  },
});

export const answerSchedule = registeredTool("tool/schedules-answer", {
  inputSchema: z.strictObject({
    answer: z.string().trim().min(1).max(8_000),
    runId: formats.uuid(),
  }),
  // This puts words in front of a job as their answer, so they are theirs or they get asked. A
  // reporting turn has nobody in it to ask, and no gate.
  approval: {
    request: ownSentenceGate(
      (input: { readonly answer: string }) => input.answer
    ),
    prompt: ({ input }: { readonly input: { readonly answer: string } }) =>
      `Okay to answer that scheduled task with "${input.answer.slice(0, 180)}"?`,
  },
  async execute({ answer, runId }, context) {
    const pending = await pendingScheduledRun(context, runId);
    if (!pending) {
      throw new Error("That scheduled task is not waiting for input.");
    }
    if (pending.asksApproval) {
      await approvalAnswerIsTheirs(context, answer, runId);
    }
    const response = await postScheduledRunRoute(
      "/internal/scheduled-run/respond",
      {
        answer,
        leaseToken: pending.leaseToken,
        runId: pending.runId,
      }
    );
    if (response.status !== 202) {
      throw new Error(
        response.status === 422
          ? "That answer does not match the pending choices."
          : "The scheduled task could not be resumed."
      );
    }
    return { resumed: true, runId };
  },
});

/**
 * What they have now, read once a turn. A change needs a schedule to change, and an answer needs
 * a run waiting on one, so each rides on the request only then: every tool on a call costs it
 * time (decision IC2). What it cannot read, it offers.
 */
async function scheduleState(
  context: Parameters<Parameters<typeof defineDynamic>[0]>[0]
) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return { any: true, waiting: true };
  const owner = () => scheduleOwner(context);
  const [any, waiting] = await Promise.all([
    context.memo(["schedules", context.turn?.id ?? null], () =>
      holdsOrUnknown(async () => {
        const { scope, conversation } = owner();
        return (await listScheduledAgentJobs(scope, conversation)).length > 0;
      })
    ),
    context.memo(["schedule-waiting", context.turn?.id ?? null], () =>
      holdsOrUnknown(
        async () =>
          (await waitingRunOfConversation(
            turn.channel,
            turn.conversationId
          )) !== undefined
      )
    ),
  ]);
  return { any, waiting };
}

export default defineDynamic(async (context) => {
  const state = await scheduleState(context);
  const always = {
    "schedules-create": createSchedule,
    "schedules-list": listSchedules,
  };
  const answering = state.waiting
    ? { ...always, "schedules-answer": answerSchedule }
    : always;
  const offered = state.any
    ? { ...answering, "schedules-update": updateSchedule }
    : answering;
  return resolveModeTools(context, {
    interactive: offered,
    "scheduled-report": { "schedules-answer": answerSchedule },
  });
});

/**
 * A routine's approval is given by the person alone (LPX7): never by a reporting turn, which has
 * nobody in it, and in a chat only in words they wrote this turn, once the routine's question
 * reached them and with it still the last thing we said there (LPZ2). Anything else is refused,
 * and the run keeps waiting.
 */
async function approvalAnswerIsTheirs(
  context: ToolContext,
  answer: string,
  runId: string
) {
  const read = resolveModeValue(context, {
    interactive: async () => {
      const turn = turnAttributes(context.session.auth);
      if (!turn) return false;
      const bodies = await wordsAnsweringQuestion(db, {
        conversationId: turn.conversationId,
        turnKey: turn.turnKey,
        questionKeyPrefix: `${proactiveKeyPrefix}${runReportKeyPrefix(runId)}`,
      });
      return writtenInOwnWords(answer, bodies.map(ownWordsOfBody).join("\n"));
    },
    "scheduled-report": () => Promise.resolve(false),
  });
  const theirs = read ? await read() : false;
  if (!theirs) {
    throw new Error(
      "A scheduled task's approval is answered by them alone. Ask them, and pass their reply exactly as they gave it."
    );
  }
}

async function pendingScheduledRun(context: ToolContext, runId: string) {
  const resolvePending = resolveModeValue(context, {
    interactive: () => {
      const owner = scheduleOwner(context);
      return getScheduledAgentRunInput(owner.scope, owner.conversation, runId);
    },
    "scheduled-report": () => {
      const report = scheduledReportIdentity(context.session.auth);
      if (!report || report.runId !== runId) {
        throw new Error("This reporting turn cannot resume that run.");
      }
      return getScheduledAgentRunInputForReport(
        report.runId,
        report.leaseToken
      );
    },
  });
  return resolvePending?.();
}
