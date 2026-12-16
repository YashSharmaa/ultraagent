/**
 * Pausing, resuming, cancelling and keeping going on any errand, by its #n (decisions ER3 to ER5,
 * ER8): one way in for the door's words, a button's tap and a model's `errand_control`, so each says
 * the same and does the same. A job stops at its worker's next step, keeps its words and what it
 * read while paused, and gets its time back on resume; a part can be stopped on its own; a watch, a
 * routine or a reminder is paused, resumed or ended through what holds it; a loose end is closed.
 * Every line is code's, from `copy.errands`.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { ScheduleToFn } from "eve/schedules";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import type { ErrandCopy } from "@core/errands/copy";
import {
  errandHasEnded,
  handleText,
  sharedLabelWords,
} from "@core/errands/model";
import type { ErrandView } from "@core/errands/model";
import { errandLine } from "@core/errands/words";
import type { ConversationRef } from "@core/ports/channel";
import { asUntrustedData } from "@core/safety/untrusted";
import { settledAt, yesFrom } from "@core/turn/chance";
import { quickThresholds } from "@core/turn/questions";
import { countedReading } from "@core/control-plane/arms-counted";
import { armsCounted } from "@config/settings";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@db";
import { conversationMessages } from "@db/schema/messaging";
import { openOfferBefore } from "@db/services/offers";
import { scheduleConversationChannels } from "@db/schema/schedules";
import {
  keepPausedLeft,
  markErrandEnded,
  markErrandPaused,
  markErrandResumed,
  noteErrandEvent,
  schedulesOfConversation,
  stepsOfErrands,
  watchesOfConversation,
} from "@db/services/errands";
import { setMonitorStatus } from "@db/services/monitors";
import {
  RoutineLimitError,
  stopScheduledRun,
  updateScheduledAgentJob,
} from "@db/services/scheduled-agent-jobs";
import {
  cancelPart,
  pauseTaskTree,
  readTask,
  resumeTaskTree,
} from "@db/services/tasks";
import { retireWorkers, tickSoon } from "../orchestration/control";
import { deliverIfFinished } from "../orchestration/fan-in";
import { cancelTasks } from "../orchestration/start";
import { progressOfJobs } from "../compute/workspace/records";
import { noteTaskEnded } from "../orchestration/terminal";
import { logFailure } from "../messaging/trace";
import type { TurnAttributes } from "../messaging/attributes";
import { ownWordsSinceOurReply } from "../messaging/taint";
import { controlChain } from "./chain-events";
import { restartErrand } from "./restart";
import { stopSecondLooksFor } from "../orchestration/second-look";
import { controlAutomationErrand } from "../automations/errand";
import { controlTripErrand } from "../trips/errand";
import type { ErrandOwner } from "./views";

type ErrandControlAction = "pause" | "resume" | "cancel" | "keep_going";

export type ControlOutcome =
  | { readonly done: true; readonly line: string }
  | {
      readonly done: false;
      readonly line: string;
      readonly reason:
        | "ended"
        | "not_paused"
        | "already_paused"
        | "no_part"
        | "cannot"
        | "routine_limit"
        // A model's keep going that nothing of theirs since our last reply asked for (OJ-4).
        | "not_asked";
    };

interface ControlInput {
  readonly owner: ErrandOwner;
  readonly conversation: ConversationRef;
  readonly errand: ErrandView;
  readonly action: ErrandControlAction;
  /** One part of a job, by its place from 1. */
  readonly part?: number | undefined;
  readonly to?: ScheduleToFn | undefined;
  readonly copy: ErrandCopy;
  /** What a restart's line goes out under. */
  readonly key: string;
  readonly turnKey?: string | undefined;
  /**
   * The person's turn a model's `errand_control` call came on (OJ-4). Only a model's call carries
   * it: their own words, a tap and a yes read at the door are theirs already.
   */
  readonly turn?: TurnAttributes | undefined;
  readonly now?: number | undefined;
}

const scheduleChannelSchema = z.enum(scheduleConversationChannels);

const scheduleConversation = (owner: ErrandOwner) => ({
  conversationChannel: scheduleChannelSchema.parse(owner.channel),
  conversationId: owner.conversationId,
});

async function scheduleScopeOf(owner: ErrandOwner, scheduleId: string) {
  const [row] = await schedulesOfConversation(db, {
    channel: owner.channel,
    conversationId: owner.conversationId,
    ids: [scheduleId],
  }).then((rows) => rows.filter(({ id }) => id === scheduleId));
  return row
    ? { workspaceId: row.workspaceId, userId: row.createdByUserId }
    : undefined;
}

async function watchScopeOf(owner: ErrandOwner, watchId: string) {
  const [row] = await watchesOfConversation(db, {
    channel: owner.channel,
    conversationId: owner.conversationId,
    ids: [watchId],
  }).then((rows) => rows.filter(({ id }) => id === watchId));
  return row
    ? { workspaceId: row.workspaceId, userId: row.createdByUserId }
    : undefined;
}

function said(
  template: string,
  errand: ErrandView,
  values: Record<string, string> = {}
) {
  return errandLine(template, errand, values);
}

/** Does what they asked of one errand, and says in fixed words what happened. */
export async function controlErrand(
  input: ControlInput
): Promise<ControlOutcome> {
  const { errand, copy } = input;
  const now = input.now ?? Date.now();
  // A job's errand acted on after it ended (a cancel, a stop, a "keep going" that starts it over)
  // ends its second look with it, unsaid (SLK12). The line they hear is the same as before.
  if (
    errand.kind === "job" &&
    (input.action === "keep_going" ||
      (input.action === "cancel" && errandHasEnded(errand.state)))
  ) {
    await stopSecondLooksFor(
      { rootIds: [errand.sourceId], by: "errand" },
      input.to
    );
  }
  if (input.action === "keep_going") return keepGoing(input);
  if (errandHasEnded(errand.state)) {
    return { done: false, line: said(copy.ended, errand), reason: "ended" };
  }
  try {
    switch (errand.kind) {
      case "job":
        return await controlJob(input, now);
      case "watch":
        return await controlWatch(input, now);
      case "routine":
      case "reminder":
        return await controlSchedule(input, now);
      case "chain":
        return await controlChainErrand(input, now);
      case "automation":
        return await controlAutomationErrand({
          errand,
          action: input.action,
          conversationId: input.owner.conversationId,
          copy,
          now,
        });
      case "trip":
        return await controlTripErrand({
          errand,
          action: input.action,
          conversationId: input.owner.conversationId,
          copy,
          now,
        });
      default:
        return await controlLoop(input, now);
    }
  } catch (cause) {
    logFailure("errand control", cause);
    return { done: false, line: said(copy.ended, errand), reason: "cannot" };
  }
}

/**
 * Whether the person asked for this errand to go on, as a model's keep going needs (OJ-4): their own
 * words since our last reply name it, by its #n or a word of its label, or what they answer is the
 * errand's own offer to keep going, the last thing we said. The replay's "hey" and "update it and
 * send it back" restarted a failed job nobody had asked about (S09, S18). A read that fails is no.
 */
async function askedForErrand(
  turn: TurnAttributes,
  errand: Pick<ErrandView, "id" | "handle" | "label">
) {
  try {
    const words = await ownWordsSinceOurReply(turn);
    if (namesHandle(words, errand)) return true;
    // A word of its label is only a pre-filter (OX6): "the cheapest way to send money" shares a
    // word with "Cheapest US LLC setup" and asks nothing of it, so whether they ask for this work
    // to go on is read, never assumed.
    if (
      namesErrand(words, errand) &&
      (await readAsYes(turn, asksForErrandQuestion, {
        job: errand.label.slice(0, 300),
        person_said: words.slice(0, 1500),
      }))
    ) {
      return true;
    }
    const first = await firstInboundOfTurn(turn);
    const offer = await openOfferBefore(db, {
      conversationId: turn.conversationId,
      beforeId: first,
      now: Date.now(),
    });
    if (
      offer?.errandId !== errand.id ||
      (offer.action !== "keep_going" && offer.action !== "restart")
    ) {
      return false;
    }
    // Their message straight after it: whether it takes the offer up is read, never assumed.
    return await readAsYes(turn, takesUpQuestion, {
      offer: offer.line.slice(0, 600),
      person_said: words.slice(0, 1500),
    });
  } catch (cause) {
    logFailure("errand asked for", cause);
    return false;
  }
}

/** How long a reading may take before it counts as no. */
const takesUpMs = 1500;
const askedFrom = 0.7;

/** Do their words take up our offer to keep going (OJ-4). Each cache key is stable per question. */
const takesUpQuestion = {
  cacheKey: "offer-taken-v1",
  artifact: "question/errand.takes-up-offer",
} as const;

/** Do their words ask for this piece of work to go on, a word of its label in them (OX6). */
const asksForErrandQuestion = {
  cacheKey: "errand-asked-v1",
  artifact: "question/errand.asks-for-errand",
} as const;

/** One typed question about their words, a clear yes only. Empty words are no. */
async function readAsYes(
  turn: TurnAttributes,
  asked: { readonly cacheKey: string; readonly artifact: string },
  input: { readonly person_said: string } & Readonly<Record<string, string>>
) {
  if (input.person_said.trim() === "") return false;
  // Its seed (decision PRG70). A registry this process cannot read throws, and the caller reads
  // that as no, as it does a failed call.
  const prompts = await turnPrompts(turn);
  const question = asDecideQuestion(prompts.question(asked.artifact));
  const questions = [question];
  const result = await productionComposition.stackFor(turn.market).llm.decide(
    {
      route: "triage",
      family: "message",
      channel: turn.channel,
      input: [
        {
          role: "user",
          content: [
            { type: "text", text: asUntrustedData(JSON.stringify(input)) },
          ],
        },
      ],
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf(asked.cacheKey, [asked.artifact]),
    },
    {
      market: turn.market,
      signal: AbortSignal.timeout(takesUpMs),
      correlationHash: turn.subjectHash,
      trace: turn.traceId
        ? {
            traceId: turn.traceId,
            turnKey: turn.turnKey,
            artifactSet: prompts.set,
          }
        : undefined,
    }
  );
  return yesFrom(result.answers, question.id, askedFrom);
}

/** How long the reading of whether their words end it may take. Past it, it is unsure (RMV5). */
const endAskedMs = 1500;
const endAskedId = "errand_asks_end";
/** Stable per question, never per person. */
const endAskedCacheKey = "errand-asks-end-v1";

/**
 * Whether their words since our last reply ask to pause or end a reminder or routine (RMV5): one
 * typed question on the fast decision model, in the registry's words from the turn's own view,
 * never a word list, so "turn off the 9 pm one", "skip it" or "I won't need it" read as theirs in
 * any words or language. It reads only the registry's question and their own typed words, as
 * `ownWordsSinceOurReply` leaves them, never a forward, a quote, a transcript, a page's or a
 * model's. A clear yes or a clear no; anything late, failed or between is unsure.
 */
export async function endAsked(
  turn: TurnAttributes,
  prompts: Awaited<ReturnType<typeof turnPrompts>>,
  own: string
): Promise<"yes" | "no" | "unsure"> {
  // A question the view cannot word fails as the call does, which is unsure (PRG80's way).
  const answers = await Promise.resolve()
    .then(() =>
      asDecideQuestion(prompts.question("question/errand.asks-end"), {
        id: endAskedId,
      })
    )
    .then((question) =>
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
                  text: JSON.stringify({
                    message: own.slice(0, ownWordsChars),
                  }),
                },
              ],
            },
          ],
          questions: [question],
          oneJudgment: [question],
          promptCacheKey: endAskedCacheKey,
        },
        {
          market: turn.market,
          signal: AbortSignal.timeout(endAskedMs),
          correlationHash: turn.subjectHash,
        }
      )
    )
    .then((result) => result.answers)
    .catch((cause: unknown) => {
      logFailure("errand end asked", cause);
      return undefined;
    });
  const reading = settledAt(
    answers?.find(({ id }) => id === endAskedId),
    { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
  );
  return reading === "yes" || reading === "no" ? reading : "unsure";
}

/**
 * The most of their own words since our last reply a reading of a change to something they saved is
 * handed (RDF5): every reading and the code check before it read the same cut, so no word past it
 * can vouch for a change the reading never saw.
 */
export const ownWordsChars = 1000;

/** How long the reading of whether their words turn one back on may take. Past it, it is no. */
const resumeAskedMs = 1500;
const resumeAskedArtifact = "question/schedules.asks-resume";
const resumeAskedId = "asks_resume";
/** Stable per question, never per person. */
const resumeAskedCacheKey = "schedules-asks-resume-v2";

/**
 * A word that may mean "sum up" (RDF7): Spanish or Portuguese resumir, resumen, resumo, resúmeme,
 * French résumer or résumé, Italian riassumere, or a "resume" in a sentence of theirs, "resume el
 * #3", "resume o #2". A pre-filter that only ever asks: with one of them in their words, no reading
 * proves a resume, since Jev read "resume el #3" as a go on at 0.98 on the seed's first version and
 * a Spanish and a Portuguese one at 0.83 and 0.87 on its second, under its 0.9 line by little. The
 * English verb alone, "resume #1", as our own pause line says, is left to the reading.
 */
const sumsUpMaybe =
  /(?<![\p{L}\p{N}])(?:résum|resúm|resum(?!e(?:s|d)?(?![\p{L}\p{N}])|ing(?![\p{L}\p{N}]))|riassum|resume\s+(?:el|la|los|las|lo|o|a|os|as|um|uma|un|una|une|le|les|mi|mis|meu|minha|mon|ma|mes|este|esta|esto|ese|esa|eso|isso|isto|esse|essa|ce|cette|ça|del|do|da|du)(?![\p{L}\p{N}]))/iu;

/**
 * Whether their own words since our last reply ask for this paused reminder or routine to go on
 * again (RDF4): one typed question on the decision layer, in the registry's words from the turn's
 * own view, handed only their own typed words, as `ownWordsSinceOurReply` leaves them, and the
 * reminder or routine as its card shows it, never a word list. Resuming one, or a keep going of one
 * that is paused, goes unasked on a session that read something, or for a routine that may act on
 * any session, only on a clear yes from an arm `armsCounted` counts; anything else, empty words, a
 * late or failed reading, asks, and so does a word that may mean "sum up" (`sumsUpMaybe`).
 */
export async function askedToGoOn(
  turn: TurnAttributes,
  reminder: string,
  own: string
) {
  if (own.trim() === "" || sumsUpMaybe.test(own)) return false;
  const signal = AbortSignal.timeout(resumeAskedMs);
  // A question the view cannot word fails as the call does, which is no (PRG80's way).
  const settled = await Promise.resolve()
    .then(() => turnPrompts(turn))
    .then(async (prompts) => {
      const question = asDecideQuestion(prompts.question(resumeAskedArtifact), {
        id: resumeAskedId,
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
                      message: own.slice(0, ownWordsChars),
                      reminder: reminder.slice(0, 300),
                    }),
                  },
                ],
              },
            ],
            questions: [question],
            oneJudgment: [question],
            promptCacheKey: resumeAskedCacheKey,
          },
          { market: turn.market, signal, correlationHash: turn.subjectHash }
        );
      const counted = countedReading(
        armsCounted,
        prompts,
        resumeAskedArtifact,
        result.answeredBy
      );
      return counted === undefined
        ? undefined
        : settledAt(
            result.answers.find(({ id }) => id === resumeAskedId),
            { yesFrom: counted.line("yesFrom"), noBelow: quickThresholds.no }
          );
    })
    .catch((cause: unknown) => {
      logFailure("asked to go on", cause);
      return undefined;
    });
  // An answer that came after the deadline is no reading, whatever the adapter did with the signal.
  return settled === "yes" && !signal.aborted;
}

/** Their words name the errand by its #n. */
function namesHandle(
  words: string,
  errand: Pick<ErrandView, "handle" | "label">
) {
  return new RegExp(
    String.raw`#\s?${String(errand.handle)}(?![\p{N}])`,
    "u"
  ).test(words);
}

/**
 * Their words name the errand: its #n, or a word of its own label (fillers aside). The label word is
 * a pre-filter for the typed question in `askedForErrand`, never an answer of its own (OX6).
 */
export function namesErrand(
  words: string,
  errand: Pick<ErrandView, "handle" | "label">
) {
  // A word of two letters ("us", "it") names nothing: only words of three or more count.
  const named = (words.normalize("NFKD").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
    .filter((word) => word.length >= 3)
    .join(" ");
  return (
    namesHandle(words, errand) || sharedLabelWords(named, errand.label) > 0
  );
}

/** The first message of theirs this turn answers, by its row. */
async function firstInboundOfTurn(turn: TurnAttributes) {
  const [row] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, turn.conversationId),
        eq(conversationMessages.direction, "in"),
        eq(conversationMessages.claimKey, turn.turnKey)
      )
    )
    .orderBy(asc(conversationMessages.id))
    .limit(1);
  return row?.id ?? turn.inboundId;
}

async function keepGoing(input: ControlInput): Promise<ControlOutcome> {
  const { errand, copy } = input;
  // A model's keep going goes only where their own words asked for it (OJ-4).
  if (input.turn !== undefined && !(await askedForErrand(input.turn, errand))) {
    return {
      done: false,
      line: `Nothing was restarted: they did not ask for ${handleText(errand.handle)} since your last reply. Answer what they said.`,
      reason: "not_asked",
    };
  }
  if (errand.state === "paused")
    return controlErrand({ ...input, action: "resume" });
  if (!errandHasEnded(errand.state)) {
    return {
      done: false,
      line: said(copy.stillGoing, errand, {
        list: said("{{handle}}, {{label}}", errand),
      }),
      reason: "cannot",
    };
  }
  if (errand.kind !== "job" || errand.mayKeepGoing !== true) {
    return {
      done: false,
      line: said(copy.cannotKeepGoing, errand),
      reason: "cannot",
    };
  }
  const stack = productionComposition.stackFor(input.owner.market);
  const outcome = await restartErrand({
    errandId: errand.id,
    how: "keep_going",
    conversation: input.conversation,
    stack,
    ctl: {
      market: input.owner.market,
      signal: AbortSignal.timeout(15_000),
      correlationHash: input.owner.subjectHash,
    },
    // No words of theirs go with a keep going from here (the cold check on batch 7b's fixes): the
    // door's are the channel's request as it came in, which no read here proves theirs, and a
    // model's call carries none (OJ-4). A yes to the restart's own offer carries the words of the
    // message their burst kept (`runOffer`).
    turnKey: input.turnKey,
    key: input.key,
  });
  return outcome.outcome === "started"
    ? { done: true, line: outcome.line }
    : {
        done: false,
        line: said(copy.cannotKeepGoing, errand),
        reason: "cannot",
      };
}

async function controlJob(
  input: ControlInput,
  now: number
): Promise<ControlOutcome> {
  const { errand, copy, action } = input;
  const rootId = errand.sourceId;
  if (action === "cancel") {
    if (input.part !== undefined) {
      const step = (await stepsOfErrands(db, [errand.id])).find(
        ({ place }) => place === input.part
      );
      if (!step?.taskId) {
        return {
          done: false,
          line: said(copy.ended, errand),
          reason: "no_part",
        };
      }
      const ended = await cancelPart(db, {
        taskId: step.taskId,
        reason: "asked",
        now,
      });
      for (const task of ended) noteTaskEnded(task);
      await retireWorkers(
        ended.filter(({ sessionId }) => sessionId !== null),
        input.to
      );
      // The rest may all have finished already, and then this was what held the answer back.
      void deliverIfFinished(rootId).catch((cause: unknown) => {
        logFailure("task delivery", cause);
      });
      await noteErrandEvent(db, {
        conversationId: input.owner.conversationId,
        errandId: errand.id,
        code: "cancelled",
        now,
      });
      return {
        done: true,
        line: said(copy.cancelledPart, errand, { part: step.label }),
      };
    }
    // How far a long job inside it had got, from its own record, read before it stops (XH9).
    const got = await progressOfJobs(
      productionComposition.stackFor(input.owner.market).blob,
      input.owner.conversationId,
      [rootId],
      // As them: at a market's first status only the founders' own reads are let through.
      {
        market: input.owner.market,
        signal: AbortSignal.timeout(5000),
        correlationHash: input.owner.subjectHash,
      }
    ).catch(() => new Map<string, string>());
    await cancelTasks(input.to, [rootId], "asked");
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    const progress = got.get(rootId);
    return {
      done: true,
      line:
        progress === undefined
          ? said(copy.cancelled, errand)
          : said(copy.cancelledAt, errand, { progress }),
    };
  }
  if (action === "pause") {
    if (errand.state === "paused") {
      return {
        done: false,
        line: said(copy.alreadyPaused, errand),
        reason: "already_paused",
      };
    }
    const root = await readTask(db, rootId);
    if (root?.status === "judging") {
      // It is checking what it found: a pause now would only hold back their answer.
      return {
        done: false,
        line: said(copy.stillGoing, errand, {
          list: said("{{handle}}, {{label}}", errand),
        }),
        reason: "cannot",
      };
    }
    const held = await markErrandPaused(db, { errandId: errand.id, now });
    if (!held) {
      return {
        done: false,
        line: said(copy.alreadyPaused, errand),
        reason: "already_paused",
      };
    }
    const paused = await pauseTaskTree(db, { rootId, now });
    if (paused.leftMs !== undefined) {
      await keepPausedLeft(db, { errandId: errand.id, leftMs: paused.leftMs });
    }
    await retireWorkers(paused.stopping, input.to);
    return { done: true, line: said(copy.paused, errand) };
  }
  // resume
  const resumed = await markErrandResumed(db, { errandId: errand.id, now });
  if (!resumed) {
    return {
      done: false,
      line: said(copy.notPaused, errand),
      reason: "not_paused",
    };
  }
  // Only workers the pause moved had their time put aside; one that waited on them kept its own.
  if (resumed.leftMs !== undefined) {
    await resumeTaskTree(db, { rootId, leftMs: resumed.leftMs, now });
  }
  tickSoon();
  return { done: true, line: said(copy.resumed, errand) };
}

/** A chain (8A, CH1): its conductor pauses, resumes or ends it, its watches and legs with it. */
async function controlChainErrand(
  input: ControlInput,
  now: number
): Promise<ControlOutcome> {
  const { errand, copy, action } = input;
  if (action === "keep_going") {
    return {
      done: false,
      line: said(copy.cannotKeepGoing, errand),
      reason: "cannot",
    };
  }
  if (action === "pause" && errand.state === "paused") {
    return {
      done: false,
      line: said(copy.alreadyPaused, errand),
      reason: "already_paused",
    };
  }
  if (action === "resume" && errand.state !== "paused") {
    return {
      done: false,
      line: said(copy.notPaused, errand),
      reason: "not_paused",
    };
  }
  const done = await controlChain(errand.id, action, now);
  // Its legs still running stop through the task machinery, as a job's do.
  if (done.legs.length > 0) await cancelTasks(input.to, done.legs, "asked");
  if (done.outcome !== "done") {
    return { done: false, line: said(copy.ended, errand), reason: "ended" };
  }
  return {
    done: true,
    line: said(
      action === "cancel"
        ? copy.cancelled
        : action === "pause"
          ? copy.paused
          : copy.resumed,
      errand
    ),
  };
}

async function controlWatch(
  input: ControlInput,
  now: number
): Promise<ControlOutcome> {
  const { errand, copy, action, owner } = input;
  const scope = await watchScopeOf(owner, errand.sourceId);
  if (!scope)
    return { done: false, line: said(copy.ended, errand), reason: "ended" };
  if (action === "pause" && errand.state === "paused") {
    return {
      done: false,
      line: said(copy.alreadyPaused, errand),
      reason: "already_paused",
    };
  }
  if (action === "resume" && errand.state !== "paused") {
    return {
      done: false,
      line: said(copy.notPaused, errand),
      reason: "not_paused",
    };
  }
  const status =
    action === "cancel" ? "stopped" : action === "pause" ? "paused" : "active";
  const changed = await setMonitorStatus(db, {
    scope,
    id: errand.sourceId,
    status,
    now,
  });
  if (!changed)
    return { done: false, line: said(copy.ended, errand), reason: "ended" };
  if (action === "cancel") {
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    return { done: true, line: said(copy.cancelled, errand) };
  }
  await noteErrandEvent(db, {
    conversationId: owner.conversationId,
    errandId: errand.id,
    code: action === "pause" ? "paused" : "resumed",
    now,
  });
  return {
    done: true,
    line: said(action === "pause" ? copy.paused : copy.resumed, errand),
  };
}

async function controlSchedule(
  input: ControlInput,
  now: number
): Promise<ControlOutcome> {
  const { errand, copy, action, owner } = input;
  const scope = await scheduleScopeOf(owner, errand.sourceId);
  if (!scope)
    return { done: false, line: said(copy.ended, errand), reason: "ended" };
  if (action === "pause" && errand.state === "paused") {
    return {
      done: false,
      line: said(copy.alreadyPaused, errand),
      reason: "already_paused",
    };
  }
  if (action === "resume" && errand.state !== "paused") {
    return {
      done: false,
      line: said(copy.notPaused, errand),
      reason: "not_paused",
    };
  }
  const status =
    action === "cancel" ? "deleted" : action === "pause" ? "paused" : "active";
  let changed;
  try {
    changed = await updateScheduledAgentJob(
      scope,
      scheduleConversation(owner),
      errand.sourceId,
      { status },
      new Date(now)
    );
  } catch (cause) {
    // A resume past the cap on routines leaves it paused, and says so (NL11; finding 140).
    if (cause instanceof RoutineLimitError) {
      return {
        done: false,
        line: said(copy.routineLimit, errand),
        reason: "routine_limit",
      };
    }
    throw cause;
  }
  if (!changed)
    return { done: false, line: said(copy.ended, errand), reason: "ended" };
  if (action === "cancel") {
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    return { done: true, line: said(copy.cancelled, errand) };
  }
  await noteErrandEvent(db, {
    conversationId: owner.conversationId,
    errandId: errand.id,
    code: action === "pause" ? "paused" : "resumed",
    now,
  });
  return {
    done: true,
    line: said(action === "pause" ? copy.paused : copy.resumed, errand),
  };
}

async function controlLoop(
  input: ControlInput,
  now: number
): Promise<ControlOutcome> {
  const { errand, copy, action } = input;
  if (action === "cancel") {
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    return { done: true, line: said(copy.cancelled, errand) };
  }
  if (action === "pause") {
    const held = await markErrandPaused(db, { errandId: errand.id, now });
    return held
      ? { done: true, line: said(copy.paused, errand) }
      : {
          done: false,
          line: said(copy.alreadyPaused, errand),
          reason: "already_paused",
        };
  }
  const resumed = await markErrandResumed(db, { errandId: errand.id, now });
  return resumed
    ? { done: true, line: said(copy.resumed, errand) }
    : { done: false, line: said(copy.notPaused, errand), reason: "not_paused" };
}

/**
 * "cancel that" with only a routine's run under way: that run stops at its worker's next step, and
 * the routine stays for its next time (wave 6 leftover 4, decision NL11).
 */
export async function stopRoutineRun(input: {
  readonly errand: ErrandView;
  readonly copy: ErrandCopy;
  readonly now?: number | undefined;
}) {
  if (input.errand.runningRun === undefined) return undefined;
  await stopScheduledRun(
    input.errand.runningRun,
    new Date(input.now ?? Date.now())
  );
  return said(input.copy.cancelledRun, input.errand);
}
