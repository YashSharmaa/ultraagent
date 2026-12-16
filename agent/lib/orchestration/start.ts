/**
 * What a coordinator can do about work: start it, change it and stop it. A worker is a session of
 * its own, so none of this holds the conversation, and a coordinator's turn ends as soon as it has
 * said what it is doing. Its first line says what it will actually check, and goes out from here,
 * so a model's job ends at calling this, and no second model call is needed to say it.
 */
import { promptsFor } from "@agent/lib/registry/call";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { turnPrompts } from "@agent/lib/registry/turn";
import { tableListingsFor } from "@core/browser/domains";
import { followUpLine } from "@core/browser/offer-pass";
import type { ScheduleToFn } from "eve/schedules";
import { productionComposition } from "@compose/production";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { QuietScope } from "@core/records/scope";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskKind } from "@core/orchestration/kinds";
import { grantTools } from "@core/orchestration/permissions";
import { firstLineOf } from "@core/orchestration/words";
import { directionsDiffer, handleText, labelsMatch } from "@core/errands/model";
import {
  labelsForParts,
  mightNameAForm,
  namedAPageForm,
  namedFormQuestion,
  partsAreSeparateAsks,
  separateAsksQuestion,
} from "@core/errands/words";
import { foldedTold, shoppingState } from "@core/commerce/shopping";
import {
  flightTold,
  followsUp,
  followsUpQuestion,
  inboxCardQuestion,
  inboxCardRefusal,
  inboxCardTool,
  isTheInboxCards,
  jobKindCacheKey,
  jobKindQuestions,
  kindOfJob,
  startInCapCurrency,
} from "@core/orchestration/job-kind";
import type { FlightToldStart } from "@core/orchestration/job-kind";
import {
  framedFromModel,
  framedFromPerson,
  framedSealed,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type {
  AskedKind,
  SeedEntry,
  WrittenWords,
} from "@core/control-plane/registry/pieces";
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";
import { piecesText } from "@core/orchestration/job-words";
import {
  asksForPicture,
  madeByTurn,
  madeByTurnOf,
  madeByTurnArtifacts,
  madeByTurnQuestion,
  madeByTurnRefusal,
  pictureQuestion,
  pictureRefusal,
  pictureTools,
} from "@core/orchestration/picture-ask";
import type { MadeByTurn } from "@core/orchestration/picture-ask";
import { asUntrustedData } from "@core/safety/untrusted";
import {
  answeredBeside,
  answeredBesideCacheKey,
  answeredBesideArtifact,
  answeredBesideQuestion,
  answeringTools,
  ownMessagesOf,
  shortTaskId,
} from "@core/orchestration/task";
import { wordsOfMessage } from "@core/documents/report";
import { guardOutput } from "@core/turn/output-guard";
import { fillName, guardLinesFor } from "@core/turn/entry";
import { settleCase } from "@core/turn/style-guard";
import {
  chosenWordsOfBody,
  heardWordsOfBody,
  typedHostsOf,
  withoutCommands,
} from "@core/turn/inbound-body";
import { db } from "@db";
import {
  errandOfSource,
  noteErrandEvent,
  stepsOfErrands,
} from "@db/services/errands";
import {
  addTaskChange,
  cancelTree,
  createTask,
  findOpenTaskByShortId,
  openRootsOfTurn,
  openTasksOfConversation,
  rootsOfTurn,
  workersOfTask,
  writtenAskedOf,
} from "@db/services/tasks";
import type { PartKind, TaskRow } from "@db/services/tasks";
import { appStatesOf } from "@db/services/app-connections";
import { connectedProvidersOf } from "@db/services/connectors";
import {
  askedBeforeTask,
  bodiesBeforeTask,
  jobBeforeTurn,
  bodiesOfSteeredTurn,
  providerIdOfInbound,
  steeredBurstOf,
} from "@db/services/messaging";
import type { TurnAttributes } from "../messaging/attributes";
import { sendOwed } from "../messaging/delivery";
import { tellOfIncident } from "../messaging/incident-line";
import {
  jobStartedNote,
  oneReplyIn,
  startMarkedByReaction,
} from "../messaging/one-reply";
import { conversationHasRead } from "../messaging/session-read";
import {
  logFailure,
  newTraceId,
  recordTag,
  traceMetric,
} from "../messaging/trace";
import { turnStack } from "../turn-stack";
import { grantHolds, turnToolGrant } from "../turn-tools";
import { mailboxOffers } from "../work/mailbox";
import { noteHandedFilesInJobs } from "../compute/job-files";
import { jobFileNamesOf, recordTheirFiles, theirFilesIn } from "./their-files";
import type { SentToCoordinator } from "./their-files";
import { retireWorkers, sendToWorker, startWorker } from "./control";
import { silenceLaterFor } from "./status";
import { openTopicSoon } from "../topics/open";
import { noteTaskEnded } from "./terminal";
import { tellSiblingsOf } from "../errands/siblings";
import { shadowRulesInJob } from "../memory/rules-in-job";
import { moneyDeskLineFor } from "../money/place";
import { gateOffers } from "../messaging/offered";
import {
  isDeepDive,
  partBudgetMicros,
  partsOfGrid,
  withoutGridMark,
} from "@core/research/grid/plan";
import type { ResearchGrid } from "@core/research/grid/plan";
import { isPlanKind } from "@core/orchestration/plan";
import { parseBrief } from "@core/orchestration/brief";
import type {
  BriefInput,
  BriefSource,
  DerivedBrief,
} from "@core/orchestration/brief";
import { firstHolderOf } from "@core/work/providers";
import { answerContract } from "@config/settings";
import { providersOf } from "../work/providers";
import type { PlanKind } from "@core/orchestration/plan";
import { partBriefs } from "../research/comparison";
import { planOfAsk } from "../research/plan";
import { boundPlanOf, planTaken, scopeFirst } from "../research/scope";
import { quietScopeOf, quietScopeReleased } from "./quiet-scope";

/**
 * What they asked, in their own words, which is what a worker's account gets checked against, and
 * the hosts they typed, which a worker may open. A message that steered this turn is part of what
 * it answers, so the whole burst counts, and so is what they wrote before it since the last job,
 * when a question came first: the job answers that too (`bodiesBeforeTask`). A change to a running
 * job takes only this turn's words. What a voice note said is in the request and vouches for no
 * host, because a recording can be played at the phone (section 8).
 */
/** What a turn's person asked in their own words, and the sites they named, as a job reads them. */
export function askedInTurn(turn: TurnAttributes) {
  return requestOf(turn, "start");
}

async function requestOf(turn: TurnAttributes, reach: "start" | "change") {
  const where = {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  };
  const bodies =
    reach === "start"
      ? await bodiesBeforeTask(db, where)
      : await bodiesOfSteeredTurn(db, where);
  // A chat command ("/start LINK-..." from a code button) is no part of what they asked (16).
  const own = bodies
    // A tapped option is what they chose to ask (RDF9), and vouches for no host.
    .flatMap((body) => [chosenWordsOfBody(body), heardWordsOfBody(body)])
    .map((part) => withoutCommands(part).trim())
    .filter((part) => part !== "")
    .join("\n");
  return {
    request: own,
    // Their words as their turn's record holds them, framed as theirs here, where it is read
    // (registry batch 7b, decision PRG238): what a job of theirs is asked, and a change to one.
    words: framedFromPerson(own),
    vouchedHosts: typedHostsOf(bodies),
  };
}

/**
 * Whether this turn holds only one message of theirs, the steered ones counted (S10). A tool that
 * tells them itself ends the turn only then: with four messages in one burst, ending it on the
 * first such tool left three asks with no words. A read that fails counts as one, as before.
 */
export async function turnHoldsOneMessage(turn: TurnAttributes) {
  try {
    const bodies = await bodiesOfSteeredTurn(db, {
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
    });
    return bodies.length <= 1;
  } catch (cause) {
    logFailure("burst size", cause);
    return true;
  }
}

// One ask, one answer path (OJ-1) ----------------------------------------------------------------

/** One answering tool's call on a person's own turn, as the hook saw it (`agent/hooks/turn-answers.ts`). */
interface AnsweringCall {
  readonly name: string;
  readonly requestedAt: number;
  /** Its result as words for the decision layer, once it completed; undefined when it failed. */
  result?: string | undefined;
  settled: boolean;
  /** The tool itself already asked whether its result answers a job of the turn (OX3). */
  judged?: boolean | undefined;
  readonly done: Promise<undefined>;
  readonly finish: () => void;
}

/**
 * Each turn's answering calls, by turn key and call id, in this process only and for at most the
 * last 500 turns, as the online step check keeps its trail (WVR2). A turn that resumed on another
 * replica finds none, and a job then starts as before.
 */
const answeringCalls = new Map<string, Map<string, AnsweringCall>>();
const answeringTurnsKept = 500;
/** How much of a tool's result the decision layer reads beside the job. */
const answeringResultChars = 4000;
/** The longest a job's start waits for a tool of its own step to come back. */
const answeringWaitMs = 45_000;

/** An answering tool was asked for on a person's turn. Any other tool is not kept. */
export function noteAnsweringRequested(
  turnKey: string,
  callId: string,
  name: string
) {
  if (!answeringTools.has(name)) return;
  const calls = answeringCalls.get(turnKey) ?? new Map<string, AnsweringCall>();
  if (calls.has(callId)) return;
  const back = Promise.withResolvers<undefined>();
  calls.set(callId, {
    name,
    requestedAt: Date.now(),
    settled: false,
    done: back.promise,
    finish: () => {
      back.resolve(undefined);
    },
  });
  answeringCalls.delete(turnKey);
  answeringCalls.set(turnKey, calls);
  const oldest = answeringCalls.keys().next().value;
  if (answeringCalls.size > answeringTurnsKept && oldest !== undefined) {
    answeringCalls.delete(oldest);
  }
}

/** It came back. The call as kept, or undefined for a tool that is not an answering one. */
export function noteAnsweringSettled(
  turnKey: string,
  callId: string,
  /** Whether it completed, and its result as the framework kept it, as JSON text. */
  outcome: { readonly completed: boolean; readonly text: string | undefined }
) {
  const call = answeringCalls.get(turnKey)?.get(callId);
  if (!call || call.settled) return undefined;
  call.settled = true;
  call.result =
    outcome.completed && outcome.text !== undefined
      ? outcome.text.slice(0, answeringResultChars)
      : undefined;
  call.finish();
  return call;
}

/** One typed question: does this tool's result already answer the job (OJ-1). Clear yes only. */
async function toolAnswersJob(
  turn: TurnAttributes,
  call: { readonly name: string; readonly result: string },
  job: {
    readonly label: string;
    readonly assignment: string;
    readonly request: string;
  }
) {
  try {
    // A registry this process cannot read is a reading that failed: the job runs as before.
    const prompts = await turnPrompts(turn);
    const questions = [answeredBesideQuestion(prompts)];
    const result = await productionComposition.stackFor(turn.market).llm.decide(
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
                    person_asked: job.request.slice(0, 2000),
                    job: `${job.label}\n${job.assignment}`.slice(0, 3000),
                    tool_result: `${call.name}: ${call.result}`,
                  })
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(answeredBesideCacheKey, [
          answeredBesideArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(shoppingAskMs),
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
    return answeredBeside(result.answers);
  } catch (cause) {
    logFailure("answered beside", cause);
    return false;
  }
}

/** Waits for a call to come back, at most so long. */
async function settledWithin(call: AnsweringCall, ms: number) {
  if (call.settled) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    call.done,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
}

/**
 * The answering tool of this turn whose result already answers the job about to start, or none
 * (OJ-1): S03 called `start_task` beside `check_bill`, whose answer was the right one and was
 * thrown away, and S04 beside `make_document`, whose answer the job's late one then undid. A tool
 * of the same step is waited for, since the step goes on only once all its calls are back. Only a
 * tool that completed counts, and only on the decision layer's clear yes; anything else starts the
 * job as before.
 */
async function answeredBesideJob(
  turn: TurnAttributes,
  job: {
    readonly label: string;
    readonly assignment: string;
    readonly request: string;
  }
): Promise<string | undefined> {
  const calls = [...(answeringCalls.get(turn.turnKey)?.values() ?? [])];
  if (calls.length === 0) return undefined;
  await Promise.all(calls.map((call) => settledWithin(call, answeringWaitMs)));
  /* oxlint-disable eslint/no-await-in-loop -- The first that answers it is enough; most turns hold one. */
  for (const call of calls) {
    if (call.result === undefined || call.result === "") continue;
    if (
      await toolAnswersJob(turn, { name: call.name, result: call.result }, job)
    ) {
      return call.name;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return undefined;
}

/**
 * A job started first, and an answering tool of the same turn came back after it with what the job
 * was started for (OJ-1, the other order): the job ends before its first step, as its own stop,
 * with no card, no line and no answer of its own. Only jobs that began before the tool was asked
 * for: a later one has had its own answer at its start. Never throws.
 */
export async function endJobsAnsweredBy(
  turn: TurnAttributes,
  call: Pick<AnsweringCall, "name" | "requestedAt" | "result">
) {
  try {
    if (call.result === undefined || call.result === "") return [];
    const roots = (await openRootsOfTurn(db, turn.turnKey)).filter(
      (root) => root.createdAt.getTime() <= call.requestedAt
    );
    const answered = (
      await Promise.all(
        roots.map(async (root) =>
          (await toolAnswersJob(
            turn,
            { name: call.name, result: call.result ?? "" },
            root
          ))
            ? [root.id]
            : []
        )
      )
    ).flat();
    if (answered.length === 0) return [];
    recordTag(turn.turnKey, "job_answered_in_turn", call.name);
    return await cancelTasks(undefined, answered, "answered_in_turn");
  } catch (cause) {
    logFailure("answered in turn", cause);
    return [];
  }
}

/**
 * Said in an answering tool's own result where it ended a job this turn had started before it (OJ-1's
 * other order, OX3): the model was told at the job's start that a result would follow, and the job's
 * first line has gone, so the reply must say this covers it and never promise more.
 */
const jobAnsweredHereNote =
  "This answers the job you started on this turn, so that job is stopped and nothing more will come from it. Answer from this now, and say in a few words that this covers what you started; never say more is on its way.";

/**
 * An answering tool's result, with a note where it answered a job this turn started before it (OJ-1's
 * other order, OX3). Asked inside the tool, so the job ends, and the model hears so, before its next
 * step: on the hook's path alone the job ended unsaid after its first line had gone. Never throws,
 * and a tool with no job open on its turn costs one read of the turn's jobs.
 */
export async function withJobsAnswered<Output extends object>(
  turn: TurnAttributes | undefined,
  call: { readonly callId: string; readonly name: string },
  output: Output
): Promise<Output | (Output & { readonly job_stopped: string })> {
  if (!turn) return output;
  const { name } = call;
  const kept = answeringCalls.get(turn.turnKey)?.get(call.callId);
  if (kept) kept.judged = true;
  const ended = await endJobsAnsweredBy(turn, {
    name,
    requestedAt: kept?.requestedAt ?? Date.now(),
    result: JSON.stringify(output).slice(0, answeringResultChars),
  });
  return ended.length === 0
    ? output
    : { ...output, job_stopped: jobAnsweredHereNote };
}

/** How long a turn waits to learn whether pictures are made for it. Past it, they are not. */
const picturesHereWithinMs = 2000;

/**
 * Whether a making tool makes things for this turn's market (OM-1, AR1): its switch on and its
 * port open, read as `codeRunsHere` reads code; the image model's, by its first picture tool.
 * Unknown, slow or failed is no, and the job then starts as before.
 */
async function madeHere(
  turn: TurnAttributes,
  plane: ControlPlane,
  tool: string = pictureTools[0]
) {
  try {
    const market = ownEntry(plane.markets, turn.market);
    const entry = toolEntryOf(plane, tool);
    if (!market || !entry) return false;
    const features = new Map<string, boolean>(Object.entries(market.features));
    if (tool === pictureTools[0] && features.get("imageGeneration") !== true) {
      return false;
    }
    if (entry.feature !== undefined && features.get(entry.feature) !== true) {
      return false;
    }
    if (entry.port === undefined) return true;
    return await productionComposition
      .stackFor(turn.market)
      .available(entry.port, {
        market: turn.market,
        signal: AbortSignal.timeout(picturesHereWithinMs),
        correlationHash: turn.subjectHash,
      });
  } catch (cause) {
    logFailure("pictures here", cause);
    return false;
  }
}

const madeByTurnOptions = Object.keys(madeByTurn).filter(
  (made): made is MadeByTurn => made in madeByTurn
);

/**
 * What the turn makes with a tool of its own that a job of this kind cannot (AR1), where that tool
 * works here: a voice, a sound or a video for any kind, and a file from what is in the chat for a
 * job that only reads pages or uses a site (a code job works on their file, and keeps that).
 */
async function madeByTurnHere(
  turn: TurnAttributes,
  plane: ControlPlane,
  kind: TaskKind
): Promise<readonly MadeByTurn[]> {
  const fileToo = kind === "research" || kind === "browser";
  const wanted = Object.entries(madeByTurn).flatMap(([made, [tool]]) =>
    made === "file_from_chat" && !fileToo ? [] : [{ made, tool }]
  );
  const here = await Promise.all(
    wanted.map(async ({ made, tool }) =>
      (await madeHere(turn, plane, tool)) ? [made] : []
    )
  );
  return madeByTurnOptions.filter((made) => here.flat().includes(made));
}

/** Said to the model where a change went to the job it changes, still running (AR3). */
const changedRunningNote =
  "Nothing new was started: the job this changes is still running, and has the change now, with no restart. It answers once, with the change. Say so in a few words.";

/** Said to the model where a tool of its own turn already answered what a job would (OJ-1). */
function answeredNote(tool: string) {
  return `Nothing was started: ${tool} on this turn already answered this. Answer from its result now, in your reply, and say nothing about a job.`;
}

/**
 * Whether a job of this kind could read anything at all: a connector job with no account of theirs
 * connected reads nothing, and came back "couldn't back up" (S10). Unknown is yes, as before. An
 * Outlook connected through the app-connection service counts, active or needing connecting again,
 * as our own Microsoft account does in any state (OLK2): its reads go through the relay.
 */
async function canReadAnything(
  context: Parameters<typeof turnStack>[0],
  kind: TaskKind
) {
  if (kind !== "connector") return true;
  const userId = (context.session.auth.current?.principalId ?? "").replace(
    /^better-auth:/u,
    ""
  );
  if (userId === "") return true;
  try {
    if ((await connectedProvidersOf(userId)).length > 0) return true;
    const outlook = (await appStatesOf(userId)).get("outlook");
    return outlook === "active" || outlook === "reconnect";
  } catch (cause) {
    logFailure("connected providers", cause);
    return true;
  }
}

/** The sources a brief may name that their accounts hold, working (OWN7, OWN8). */
const heldSources = [
  "mail",
  "calendar",
  "contacts",
  "files",
  "crm",
  "team_chat",
  "notes",
  "issues",
] as const satisfies readonly BriefSource[];

/**
 * Their brief, settled once as the job starts (OWN7): held to its fields, the sources they have
 * nothing connected for set apart, and an analysis where the turn read their ask as wanting depth.
 * Off (`answerContract.brief`), or with none written, none is kept and the job is told as before.
 */
async function settledBriefOf(
  context: Parameters<typeof turnStack>[0],
  turn: TurnAttributes,
  raw: BriefInput | undefined,
  /** Whom a count of who went quiet includes, as code settled it (QCN52): never the wire's. */
  people?: QuietScope
): Promise<DerivedBrief | undefined> {
  if (!answerContract.brief || (raw === undefined && people === undefined)) {
    return undefined;
  }
  const userId = (context.session.auth.current?.principalId ?? "").replace(
    /^better-auth:/u,
    ""
  );
  const providers =
    userId === "" ? undefined : await providersOf(userId, turn.market);
  return parseBrief(
    { ...raw, people },
    {
      connected:
        providers === undefined
          ? undefined
          : new Set(
              heldSources.filter(
                (source) => firstHolderOf(providers, source) !== undefined
              )
            ),
      depth: turn.depth === true,
    }
  );
}

/**
 * Whom a connector job's count includes, or the question that asks it (QCN50 to QCN53), with this
 * turn's own words as the answer a question would take. Undefined where it is no such count, or
 * anything failed: the job then starts as the count was before.
 */
async function quietScopeHere(
  context: Parameters<typeof turnStack>[0],
  turn: TurnAttributes,
  plane: ControlPlane,
  input: {
    readonly request: string;
    readonly earlier: string | undefined;
    readonly start: {
      readonly label: string;
      readonly firstLine?: string | undefined;
      readonly assignment: string;
    };
  }
) {
  try {
    const [prompts, reply] = await Promise.all([
      turnPrompts(turn),
      requestOf(turn, "change"),
    ]);
    return await quietScopeOf({
      turn,
      plane,
      prompts,
      request: input.request,
      reply: reply.request,
      earlier: input.earlier,
      start: input.start,
      // Whose mail the count would read, as `canReadAnything` reads it (QCN60).
      userId: (context.session.auth.current?.principalId ?? "").replace(
        /^better-auth:/u,
        ""
      ),
    });
  } catch (cause) {
    logFailure("quiet scope", cause);
    return undefined;
  }
}

const nothingConnectedNote =
  "Nothing was started: they have no mail, calendar or contacts connected, so a job would read nothing. Answer from what this chat holds, and say in one line what connecting would let you check.";

/**
 * Whether the inbox card's tool is on this turn, so a connector job may be pointed at it (SXS3-18):
 * this turn's grant holds it (not a group's, a worker's or a crisis pause's), it works in their
 * market, and they have a mailbox connected, whose row offers it (`resolveConnectedTools`): our own
 * Google or Microsoft grant, or an Outlook the connection service holds, as `app:outlook` (OLK2,
 * SXR3I-5). Only a connector job asks. Unknown, slow or failed is no, and the job then starts as
 * before; a read of the held apps that fails adds none, as `connectedProviders` reads it.
 */
async function inboxCardHere(
  context: Parameters<typeof turnStack>[0],
  turn: TurnAttributes,
  plane: ControlPlane,
  kind: TaskKind
) {
  if (kind !== "connector") return false;
  if (!grantHolds(turnToolGrant(context.session.auth), inboxCardTool)) {
    return false;
  }
  const userId = (context.session.auth.current?.principalId ?? "").replace(
    /^better-auth:/u,
    ""
  );
  if (userId === "") return false;
  try {
    const [works, providers, held] = await Promise.all([
      madeHere(turn, plane, inboxCardTool),
      connectedProvidersOf(userId),
      appStatesOf(userId).catch(() => undefined),
    ]);
    const outlook = held?.get("outlook");
    const rows: readonly string[] =
      outlook === "active" || outlook === "reconnect"
        ? [...providers, "app:outlook"]
        : providers;
    return works && mailboxOffers.some((offer) => rows.includes(offer));
  } catch (cause) {
    // `madeHere` says no on its own failures, so what throws here is the read of their accounts.
    logFailure("connected providers", cause);
    return false;
  }
}

/** Said to the model beside a tool's answer on a turn of several messages (S10). */
export const answerTheOthersNote =
  " Their other messages in this burst still need your words: answer only those now, one short line each, and say nothing more about this.";

/** Their words with every sealed value taken out, so no copy of a password is kept with a job. */
export function withoutSealed<
  T extends {
    readonly request: string;
    readonly words: FramedWords<"person">;
  },
>(asked: T, sealed: readonly string[] | undefined): T {
  const values = (sealed ?? []).filter((value) => value !== "");
  if (values.length === 0) return asked;
  return {
    ...asked,
    request: values.reduce(
      (request, value) => request.replaceAll(value, "[sealed]"),
      asked.request
    ),
    words: framedSealed(asked.words, values),
  };
}

/** What a job is asked, as code reads it and as the job keeps it by its pieces (PRG238). */
interface AskedOfJob {
  /** As code reads it: the kind question, a cap's currency, a twin's check. */
  readonly request: string;
  /** As the job keeps it: their words, framed as theirs, and any of ours by its seed. */
  readonly pieces: WrittenWords;
  readonly vouchedHosts: readonly string[];
}

/** What they asked this turn, as a job of theirs is asked it: their own words alone. */
export function ownAsked(own: {
  readonly request: string;
  readonly words: FramedWords<"person">;
  readonly vouchedHosts: readonly string[];
}): AskedOfJob {
  return {
    request: own.request,
    pieces: [{ framed: own.words, read: "turn" }],
    vouchedHosts: own.vouchedHosts,
  };
}

/** What this market lets a worker of this kind hold, tool by tool, through the same gate as a turn. */
async function grantFor(
  context: Parameters<typeof turnStack>[0],
  kind: TaskKind
) {
  const { stack, ctl } = await turnStack(context);
  const { plane } = await productionComposition.source.effective();
  const wanted: readonly string[] = workerKinds[kind].tools;
  const offered = new Map(
    await Promise.all(
      wanted.map(async (tool) => {
        const entry = toolEntryOf(plane, tool);
        if (!entry) return [tool, false] as const;
        const decision = await stack.authorize(
          { tool, effectClass: entry.effectClass },
          ctl()
        );
        const portOpen =
          entry.port === undefined ||
          (await stack.available(entry.port, ctl()));
        // Offered as the gate holds it: a reversible tool a tightened rule would refuse is not (A2B10).
        return [
          tool,
          gateOffers(decision.outcome, entry.effectClass) && portOpen,
        ] as const;
      })
    )
  );
  return grantTools({
    wanted,
    offered: (tool) => offered.get(tool) === true,
  });
}

/**
 * Whether a grant holds anything to work with beyond handing back. The framework's own tools for
 * waiting on a child are not work: a code job whose `run_code` is refused holds only those and
 * `finish_task`, and must not start (HX40).
 */
function doesWork(grantedTools: readonly string[]) {
  return grantedTools.filter((tool) => !tool.startsWith("eve__")).length > 1;
}

export type StartAnswer =
  | { readonly started: true; readonly id: string; readonly note: string }
  | {
      readonly started: false;
      readonly note: string;
      /** Deferred tools this answer brings back on the next call (OM-1's `broughtBackBy`). */
      readonly brings_back?: readonly string[] | undefined;
      /**
       * A comparison's plan and its questions went to them instead (SXSY2-10): their answer, a
       * Start or a change starts it, and the turn ends on that message.
       */
      readonly asked?: true | undefined;
    };

/** One part of a plan, as the coordinator gave it (SXS2-P3b-1), a connector part too (OWN6). */
interface PlanPartInput {
  readonly kind: PlanKind;
  readonly label: string;
  readonly assignment: string;
}

interface StartInput {
  readonly kind: TaskKind;
  readonly label: string;
  readonly firstLine?: string | undefined;
  readonly assignment: string;
  readonly parts?: readonly string[] | undefined;
  /**
   * One goal in parts of different kinds (decision SXS2-P3b-1): one root, each part its own kind's
   * worker, answered together once. With it, `kind` and `parts` are not read.
   */
  readonly plan?: readonly PlanPartInput[] | undefined;
  /** Which of the messages in their burst this answers, counting from 1. */
  readonly aboutMessage?: number | undefined;
  /**
   * What our code sealed from their words, such as a locked file's password (WS-02, HX45): taken
   * out of the request the job keeps, which the kind reader and the judge read, before either does.
   */
  readonly sealed?: readonly string[] | undefined;
  /**
   * The earlier file of theirs our code picked for a code job (SF1), by its kept folder: on the
   * record before the job is told of it (SF24). Never anything a model wrote.
   */
  readonly earlierFile?: { readonly folder: string } | undefined;
  /** Our reading of what they asked, as the coordinator wrote it, never their words (OWN7). */
  readonly brief?: BriefInput | undefined;
  /**
   * Our own lines start_task joins on after the model's assignment, each a seed's piece (PRG303):
   * for a code job, the earlier job it continues (our mark first), the earlier file it is about,
   * and the handle a locked file's password is sealed under. Never inside the model's words.
   */
  readonly ourLines?: readonly SeedEntry[] | undefined;
}

/**
 * What a job answers, fixed by code as it starts (SXS2-P1-1), read off the messages its request
 * holds (`askedBeforeTask`): which of their messages, by our ids, and the provider's id of the one
 * its result is quoted under.
 *
 * Of the turn's steered burst (this turn's messages and every open one's it folded in, in the
 * order they came): the one the coordinator named, by the number `burstNote` gave it among the
 * turn's own (SXS2-P1-10); else the burst's one message of theirs with words; else the one that
 * shares the most of the job's words (SJ6, where a payments answer was quoted under "are you a
 * person"); else all of them, so nothing made of it names one of them alone; and with them every
 * message of the burst that is only a file (SXS2-P1-12). On the acceptance run (42, 43) a job started
 * under the steering message answered "what's 17% of 2,340?" and "cancel the Tokyo one".
 *
 * What its request holds from before the burst is its context (SXS2-P1-11): the ask a question of
 * ours carried on to it ("compare Wise and Payoneer fees", then "to which country?", then "yes, for
 * India"), and what they told us since their last job, asking nothing. The other-turn guard counts
 * those words as the job's own, and a code job is told their files, but its asked line and its
 * reply-to never read them: a reply of ours that asks something is common ("Want me to...?"), so a
 * chain often runs back to a "hi", which is no part of the ask. Its answer goes under the burst's
 * first message of theirs it answers with words, else its first, as before; a read that fails holds
 * none, quoted under the turn's own message.
 */
async function jobRecordOf(
  turn: TurnAttributes,
  input: {
    readonly aboutMessage?: number | undefined;
    readonly label: string;
    readonly firstLine?: string | undefined;
  }
) {
  const window = await askedBeforeTask(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  }).catch((cause: unknown) => {
    logFailure("job record", cause);
    return [];
  });
  const burst = window.filter((message) => message.burst);
  const own = ownMessagesOf(
    burst.map((message) => ({
      words: wordsOfMessage(message.body),
      hasFiles: message.hasFiles,
      thisTurn: message.claimKey === turn.turnKey,
    })),
    input
  ).flatMap((at) => burst[at] ?? []);
  const context = window.filter((message) => !message.burst);
  const quotedUnder =
    own.find((message) => wordsOfMessage(message.body) !== "") ?? own[0];
  return {
    ownMessageIds: own.map(({ id }) => id),
    contextMessageIds: context.map(({ id }) => id),
    originMessageId:
      quotedUnder?.providerMessageId ??
      (await providerIdOfInbound(db, turn.inboundId)),
    /** The names their files came with, in every message it answers or was told (QC1). */
    fileNames: [...own, ...context].flatMap(({ fileNames }) => fileNames),
  };
}

type JobRecord = Awaited<ReturnType<typeof jobRecordOf>>;

/**
 * A follow-up's record (SXS2-P1-3): this turn's messages first, then the earlier job's, by id and
 * never by its words, so what it makes is held to both and the guard counts neither as another
 * turn's; its answer is still quoted under what asked for it now.
 */
function withEarlierJob(record: JobRecord, earlier: EarlierJob): JobRecord {
  const own = [...new Set([...record.ownMessageIds, ...earlier.ownMessageIds])];
  return {
    ...record,
    ownMessageIds: own,
    contextMessageIds: [
      ...new Set([...record.contextMessageIds, ...earlier.contextMessageIds]),
    ].filter((id) => !own.includes(id)),
  };
}

/**
 * Which of this turn's messages a change to a running job is, by our ids, and their own typed and
 * heard words (SXS2-P1-13). Never a message the job already answers or was told, nor one of the
 * turn it started in when the change comes in another: a change that steers the job's own open turn
 * folds that turn's ask in beside it, and the job's own words had picked the ask, so the change was
 * lost from its request and its record (42's "actually just 3 banks, and add Wise and Payoneer").
 * Of the rest, the one the coordinator named, the one, the one sharing the most of the job's and
 * the change's words, or all of them, as a start reads its own.
 */
async function changeRecordOf(
  turn: TurnAttributes,
  input: {
    readonly root: TaskRow;
    readonly change: string;
    readonly aboutMessage?: number | undefined;
  }
) {
  const burst = await steeredBurstOf(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  }).catch((cause: unknown) => {
    logFailure("change record", cause);
    return [];
  });
  const { root } = input;
  const ofTheJob = new Set([...root.ownMessageIds, ...root.contextMessageIds]);
  const own = ownMessagesOf(
    burst.map((message) => ({
      words: wordsOfMessage(message.body),
      hasFiles: message.hasFiles,
      thisTurn: message.claimKey === turn.turnKey,
      ofTheJob:
        ofTheJob.has(message.id) ||
        (root.originTurnKey !== turn.turnKey &&
          message.claimKey === root.originTurnKey),
    })),
    {
      aboutMessage: input.aboutMessage,
      label: root.label,
      firstLine: input.change,
    }
  ).flatMap((at) => burst[at] ?? []);
  return {
    ownMessageIds: own.map(({ id }) => id),
    words: own
      .map(({ body }) => wordsOfMessage(body))
      .filter((words) => words !== "")
      .join("\n"),
  };
}

/** Their one first line, as anything that goes to a person goes. It answers the turn. */
async function sayFirstLine(
  turn: TurnAttributes,
  rootId: string,
  written: string | undefined,
  label: string,
  kind: string
) {
  // Where one reply holds, a job's start is a reaction on their message, never a line (ONR5).
  if (await startMarkedByReaction(turn)) return;
  const { plane } = await productionComposition.source.effective();
  const line = firstLineOf(
    written,
    label,
    {
      starting: fillName(plane, plane.copy.tasks.starting),
      startingChecking: fillName(plane, plane.copy.tasks.startingChecking),
      checks: plane.copy.tasks.checks,
    },
    kind
  );
  const { text } = guardOutput(
    settleCase(line),
    guardLinesFor(plane, turn.market),
    {
      personaOff: turn.personaOff,
    }
  );
  await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key: `${turn.turnKey}:reply:task-${rootId}`,
    body: text,
    bubbles: [text],
  });
}

/** Long enough for the decision layer, whose p99 is under half a second; past it, research stays. */
const shoppingAskMs = 1500;

interface JobReading {
  readonly kind: TaskKind;
  /** Its parts are separate asks, each its own errand (GAP-14). */
  readonly separateAsks: boolean;
  /** It changes or follows up their last job, read as a clear yes (W14). */
  readonly followsUp?: boolean | undefined;
  /** A job that is a picture to make or change, read as a clear yes (OM-1, AR1). */
  readonly picture?: boolean | undefined;
  /** Something else the turn makes with a tool of its own, on a clear choice (AR1). */
  readonly made?: MadeByTurn | undefined;
  /** A connector job that is the inbox card's, read as a clear yes (SXS3-18). */
  readonly inboxCard?: boolean | undefined;
}

/** Their last job, which this ask may follow up (W14). */
type EarlierJob = NonNullable<Awaited<ReturnType<typeof jobBeforeTurn>>>;

/**
 * A follow-up's request: the job it follows up first, then this turn's words, and the hosts both
 * vouched (W14, decision KJ4). Only on the decision layer's clear yes; otherwise as it was. The
 * earlier job's words are its own pieces, as its row keeps them, and the line between them a
 * seed's (registry batch 7b, decision PRG239); an earlier job kept before the cutover holds a
 * legacy row's words, which no new job may carry, so this one goes with their words alone.
 */
export function followingUp(
  asked: AskedOfJob,
  earlier: {
    readonly request: string;
    readonly vouchedHosts: readonly string[];
    /** Its words by their pieces, as its row keeps them; none for a job kept before the cutover. */
    readonly asked: WrittenWords | undefined;
  }
): AskedOfJob {
  const vouchedHosts = [
    ...new Set([...earlier.vouchedHosts, ...asked.vouchedHosts]),
  ];
  if (asked.request.includes(earlier.request) || earlier.asked === undefined) {
    return { ...asked, vouchedHosts };
  }
  const [own, ...more] = asked.pieces;
  return {
    request: `${earlier.request}\n${followUpLine}\n${asked.request}`,
    pieces: [
      ...earlier.asked,
      { seed: seedPiece("message/job.follow-up"), joined: "\n" },
      { ...own, joined: "\n" },
      ...more,
    ],
    vouchedHosts,
  };
}

/** Every seed one job reading may ask (decision PRG70), for its cache key. */
const jobReadingArtifacts = [
  "question/shopping.product-search",
  "question/job-kind.flight",
  "question/job-kind.site-search",
  "question/errand.separate-asks",
  "question/errand.named-form",
  "question/job-kind.follows-up",
  ...madeByTurnArtifacts,
  "question/job-kind.inbox-card",
] as const;

/**
 * Research the coordinator started for what is a product search goes the shopping way, whose
 * answer is a card and the stores' photos (decision SC5), and research or the browser for what is
 * a flight goes the flight way, Google Flights and its card (CC4); research for a site's own live
 * options goes to the browser. One typed request, never a word list; anything but a clear yes
 * keeps the coordinator's kind. The same request asks whether parts are separate asks, which
 * then become errands of their own (decision ER7), and whether they named the form the answer
 * takes, a page or a file, which wins over a card (wave 6 leftover 3).
 */
async function readJob(
  turn: TurnAttributes,
  input: StartInput,
  asked: string,
  /** Their last job: whether this follows it up is asked in the same request (W14). */
  earlier?: EarlierJob,
  /** Where pictures are made: whether it is a picture is asked in the same request (OM-1). */
  askPicture = false,
  /** What else the turn makes here that this kind cannot: asked in the same request (AR1). */
  askMade: readonly MadeByTurn[] = [],
  /** Where the inbox card's tool is on this turn: whether the job is the card's (SXS3-18). */
  askInbox = false
): Promise<JobReading> {
  const parts = input.parts ?? [];
  const kindMoves = input.kind === "research" || input.kind === "browser";
  const askSeparate = parts.length >= 2;
  const askForm =
    (kindMoves || input.kind === "shopping") && mightNameAForm(asked);
  const askFollows = earlier !== undefined;
  if (
    !kindMoves &&
    !askSeparate &&
    !askForm &&
    !askFollows &&
    !askPicture &&
    askMade.length === 0 &&
    !askInbox
  ) {
    return { kind: input.kind, separateAsks: false };
  }
  const state: Record<string, string> = shoppingState({
    asked,
    label: input.label,
    assignment: input.assignment,
  });
  if (earlier) {
    state.earlier_job = `${earlier.label}\n${earlier.request}`.slice(0, 2000);
  }
  if (askSeparate) {
    state.parts = parts
      .map((part, index) => `${String(index + 1)}. ${part}`)
      .join("\n")
      .slice(0, 3000);
  }
  try {
    // A registry this process cannot read is a reading that failed: the coordinator's kind stands.
    const prompts = await turnPrompts(turn);
    const questions = [
      ...(kindMoves ? jobKindQuestions(prompts) : []),
      ...(askSeparate ? [separateAsksQuestion(prompts)] : []),
      ...(askForm ? [namedFormQuestion(prompts)] : []),
      ...(askFollows ? [followsUpQuestion(prompts)] : []),
      ...(askPicture ? [pictureQuestion(prompts)] : []),
      ...(askMade.length > 0 ? [madeByTurnQuestion(prompts, askMade)] : []),
      ...(askInbox ? [inboxCardQuestion(prompts)] : []),
    ];
    const result = await productionComposition.stackFor(turn.market).llm.decide(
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
                text: asUntrustedData(JSON.stringify(state)),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(
          `${jobKindCacheKey}${askSeparate ? "-asks" : ""}${askForm ? "-form" : ""}${askFollows ? "-follows" : ""}${askPicture ? "-picture" : ""}${askMade.length > 0 ? `-made${String(askMade.length)}` : ""}${askInbox ? "-inbox" : ""}`,
          jobReadingArtifacts
        ),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(shoppingAskMs),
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
    const moved = kindMoves
      ? kindOfJob(result.answers, input.kind)
      : input.kind;
    // The page or file they named wins over a card of picks: it stays research, which makes one.
    const kind =
      askForm &&
      namedAPageForm(result.answers) &&
      (moved === "shopping" || input.kind === "shopping")
        ? "research"
        : moved;
    return {
      kind,
      separateAsks: askSeparate && partsAreSeparateAsks(result.answers),
      followsUp: askFollows && followsUp(result.answers),
      picture: askPicture && asksForPicture(result.answers),
      made: madeByTurnOf(result.answers, askMade),
      inboxCard: askInbox && isTheInboxCards(result.answers),
    };
  } catch (cause) {
    logFailure("job kind", cause);
    return { kind: input.kind, separateAsks: false };
  }
}

/** One tree of work, its money put aside and its errand written, or why it could not start. */
async function createJob(
  context: Parameters<typeof turnStack>[0],
  turn: TurnAttributes,
  input: {
    readonly kindName: TaskKind;
    readonly label: string;
    /** What the job is told, by its pieces (PRG238). */
    readonly told: WrittenWords;
    readonly parts: readonly WrittenWords[] | undefined;
    readonly partLabels?: readonly string[] | undefined;
    readonly asked: AskedOfJob;
    /** What it answers, as `jobRecordOf` fixed it: every reader reads this (SXS2-P1-1). */
    readonly record: JobRecord;
    readonly grantedTools: readonly string[];
    readonly market: MarketOf;
    /** What a comparison planned as a grid is put aside: its cells' share each (SXSY2-9). */
    readonly askedMicros?: number | undefined;
    /** Each part's own kind, for one plan of parts of different kinds (SXS2-P3b-1). */
    readonly partKinds?: readonly PartKind[] | undefined;
    /** Our reading of what they asked, settled by code, never their words (OWN7). */
    readonly brief?: DerivedBrief | undefined;
  }
) {
  const kind = workerKinds[input.kindName];
  const now = Date.now();
  const planned = input.partKinds;
  return createTask(db, {
    conversationId: turn.conversationId,
    userId: (context.session.auth.current?.principalId ?? "").replace(
      /^better-auth:/u,
      ""
    ),
    market: turn.market,
    channel: turn.channel,
    subjectHash: turn.subjectHash,
    originTurnKey: turn.turnKey,
    originMessageId: input.record.originMessageId,
    ownMessageIds: input.record.ownMessageIds,
    contextMessageIds: input.record.contextMessageIds,
    kind: input.kindName,
    label: input.label,
    asked: input.asked.pieces,
    vouchedHosts: input.asked.vouchedHosts,
    told: input.told,
    derivedBrief: input.brief,
    parts: input.parts,
    // The job's words as its row keeps them in plain text: this turn's view (PRG47, PRG238).
    prompts: await promptsFor({ market: turn.market, turnKey: turn.turnKey }),
    partKinds: planned,
    grantedTools: input.grantedTools,
    // A plan's root is read-only only where every part is, and ends as its last part may (SXS2-P3b-1).
    readOnly:
      planned === undefined
        ? kind.readOnly
        : planned.every((part) => part.readOnly),
    // What the session that starts it has read is in its assignment, which a model wrote there, so
    // the job starts with that label: its browser start asks, and its result taints (FC6).
    tainted: await conversationHasRead(turn.conversationId),
    stepLimit: kind.stepLimit,
    deadlineAt:
      planned === undefined
        ? new Date(now + kind.deadlineMs)
        : new Date(
            Math.max(...planned.map((part) => part.deadlineAt.getTime()))
          ),
    askedMicros:
      input.askedMicros ??
      (planned === undefined
        ? kind.budgetMicros * Math.max(1, input.parts?.length ?? 1)
        : planned.reduce((sum, part) => sum + part.askedMicros, 0)),
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212).
    ceiling: productionComposition.spendFor(turn.market, turn.subjectHash),
    limits: input.market.tasks,
    traceIdFor: newTraceId,
    now,
    errand: {
      label: input.label,
      partLabels: input.partLabels,
      // Its words are the job's own, which the errand's plan keeps by their pieces (PRG238).
      plan: {
        kind: input.kindName,
        label: input.label,
        vouchedHosts: input.asked.vouchedHosts,
        // A plan's parts start again as their own kinds, never as the root's (SXS2-P3b-1); its
        // parts are kept whole, a flight part's own plan included (SXS2-P3b-7), by their pieces.
        partKinds: planned?.map((part) => part.kind),
      },
    },
  });
}

type MarketOf = ControlPlane["markets"][string];

const refusedNote = {
  ceiling:
    "Their limit for now leaves no room to start this, so it was not started and nothing was spent. Say so in one line, and offer what you can do here and now.",
  too_many:
    "Too much is under way for them already, so this was not started. Say so in one line, and name what is still running.",
} as const;

/**
 * Refused for its parts, not for the money as a whole (OR-ADMISSION-WAIT (g), BG4-C's row, whose
 * `createTask` says how many fit): the money left holds that many parts side by side, each with
 * room to read and hand back, so the job starts again as that many. This hunk is the owner's.
 */
function partsNote(mostParts: number) {
  const parts = mostParts === 1 ? "1 part" : `${String(mostParts)} parts`;
  return `Their limit for now holds at most ${parts} at once with room for each to work, so this was not started and nothing was spent. Start it again with at most ${parts}, the ones that matter most, and say in one line that the rest can follow after.`;
}

/** What a refusal of `createTask` says back to the model. */
function refusalNote(refused: {
  readonly reason: keyof typeof refusedNote;
  readonly mostParts?: number | undefined;
}) {
  return refused.mostParts === undefined
    ? refusedNote[refused.reason]
    : partsNote(refused.mostParts);
}

/** A coordinator starts a job. It has its money put aside first, or it does not start. */
/**
 * One turn's `start_task` calls, one after another: a model that calls it twice for the same ask
 * in one step would otherwise race both past the check below (wave 7 leftover 1, CH12). A turn
 * runs in one process, so this holds where it matters; the rows hold the rest.
 */
const startingInTurn = new Map<string, Promise<unknown>>();

function oneAtATime<T>(turnKey: string, run: () => Promise<T>): Promise<T> {
  const before = startingInTurn.get(turnKey) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(run);
  startingInTurn.set(turnKey, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (startingInTurn.get(turnKey) === next) startingInTurn.delete(turnKey);
    });
  return next;
}

/**
 * Start a job from a turn, unless this turn has already started the same ask: in live test 5 a
 * model started 4 errands for 2 asks, and the door's "cancel the Tokyo one" then fit two of them,
 * so the cancel went to a model that stopped both. A label that names a job this turn started (or
 * one of its parts) is that job, said as already under way, and nothing starts twice.
 */
export async function startTaskFromTurn(
  context: Parameters<typeof turnStack>[0] & {
    readonly to: ScheduleToFn;
    /** What the coordinator was sent for this step: their files, as our reader read them (OC-1). */
    readonly messages?: SentToCoordinator | undefined;
  },
  turn: TurnAttributes,
  input: StartInput
): Promise<StartAnswer> {
  return oneAtATime(turn.turnKey, async () => {
    const started = await rootsOfTurn(db, turn.turnKey);
    const wanted = [
      input.label,
      ...(input.parts && input.parts.length >= 2
        ? labelsForParts(input.label, input.parts)
        : []),
      ...(input.plan ?? []).map((part) => part.label),
    ];
    const twin = started.find((root) =>
      wanted.some(
        (label) =>
          labelsMatch(label, root.label) && !directionsDiffer(label, root.label)
      )
    );
    // Two asks with the same words going different ways are two asks: "Flight to Mumbai" beside
    // "Flight from Mumbai" both start, where the rule before started one and said the other was
    // under way (ON-SAME-MATTER-A). Counted on the turn, as a code.
    if (
      !twin &&
      started.some((root) =>
        wanted.some((label) => labelsMatch(label, root.label))
      )
    ) {
      recordTag(turn.turnKey, "same_matter_apart", "direction");
    }
    if (twin) {
      return {
        started: true,
        id: twin.id,
        note: "That ask is already under way: this turn started it a moment ago. Nothing new was started, and they have been told.",
      };
    }
    return input.plan !== undefined && input.plan.length >= 2
      ? startPlanNow(context, turn, { ...input, plan: input.plan })
      : startTaskNow(context, turn, input);
  });
}

/**
 * One goal in parts of different kinds, started as one plan (decision SXS2-P3b-1): one root, each
 * part its own kind's worker with its kind's grant, assignment, step limit and deadline, all under
 * one errand, and answered together once (`agent/lib/orchestration/fan-in.ts`). The acceptance run's
 * 19 started its flights and its stay as two errands, told each to leave the other out, and sent
 * two answers six minutes apart with no total. A part whose kind cannot run for them here stops the
 * whole plan before anything is spent, so no plan ever answers with a part left out unsaid.
 */
async function startPlanNow(
  context: Parameters<typeof startTaskFromTurn>[0],
  turn: TurnAttributes,
  input: StartInput & { readonly plan: readonly PlanPartInput[] }
): Promise<StartAnswer> {
  // What the model's call sent for each part, framed as its words where start_task's input is read
  // (PRG238).
  return startFramedPlan(
    context,
    turn,
    input,
    input.plan.map((part) => ({
      kind: part.kind,
      label: part.label,
      told: [
        {
          framed: framedFromModel(withoutGridMark(part.assignment)),
          read: "start_task",
        },
      ],
    }))
  );
}

/** One part of a plan, its words framed where they were read (PRG238, OWN33). */
interface FramedPlanPart {
  readonly kind: PlanKind;
  readonly label: string;
  readonly told: WrittenWords<"model">;
}

/**
 * A plan of parts, each part's words already framed where they were read (OWN33): the model's plan
 * as `startPlanNow` frames it, or the separate asks of one message, as one plan under one reply
 * (OWN6), each ask framed from start_task's parts. Our code's own values, a part's kind and its
 * label, never reach a framing.
 */
async function startFramedPlan(
  context: Parameters<typeof startTaskFromTurn>[0],
  turn: TurnAttributes,
  input: StartInput,
  framedParts: readonly FramedPlanPart[]
): Promise<StartAnswer> {
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, turn.market);
  if (!market) {
    return { started: false, note: "This is not available where they are." };
  }
  const [theirWords, record] = await Promise.all([
    requestOf(turn, "start"),
    jobRecordOf(turn, input),
  ]);
  const own = withoutSealed(theirWords, input.sealed);
  // A tool of this turn already answered what this plan is for: one answer path, its (OJ-1).
  const answeredBy = await answeredBesideJob(turn, {
    label: input.label,
    assignment: input.assignment,
    request: own.request,
  });
  if (answeredBy !== undefined) {
    recordTag(turn.turnKey, "job_answered_in_turn", answeredBy);
    return { started: false, note: answeredNote(answeredBy) };
  }
  // A connector part that can read nothing stops the plan before anything is spent (OWN6, S10).
  if (
    framedParts.some((part) => part.kind === "connector") &&
    !(await canReadAnything(context, "connector"))
  ) {
    return { started: false, note: nothingConnectedNote };
  }
  const now = Date.now();
  const parts = await Promise.all(
    framedParts.map(async (part) => {
      const kind = workerKinds[part.kind];
      const grantedTools = await grantFor(context, part.kind);
      // Its words as they were framed where they were read, and our own lines after them, each a
      // seed's (PRG239, PRG297).
      const told = part.told;
      return {
        kind: part.kind,
        label: part.label,
        grantedTools,
        readOnly: kind.readOnly,
        stepLimit: kind.stepLimit,
        deadlineAt: new Date(now + kind.deadlineMs),
        askedMicros: kind.budgetMicros,
        firstStepMicros: kind.firstStepMicros,
        told:
          part.kind === "flight"
            ? flightTold(
                told,
                flightStartOf(
                  await flightNamesHere(),
                  plane.browser.flightSearch,
                  own.request
                ),
                { listings: grantedTools.includes("report_options") }
              )
            : part.kind === "browser"
              ? withTableListings(turn, told, plane)
              : told,
      };
    })
  );
  if (parts.some((part) => !doesWork(part.grantedTools))) {
    return {
      started: false,
      note: "That kind of work is not available where they are. Say so in one line.",
    };
  }
  const created = await createJob(context, turn, {
    kindName: "research",
    label: input.label,
    told: [{ framed: framedFromModel(input.assignment), read: "start_task" }],
    parts: parts.map((part) => part.told),
    partLabels: parts.map((part) => part.label),
    asked: ownAsked(own),
    record,
    grantedTools: [...new Set(parts.flatMap((part) => part.grantedTools))],
    market,
    partKinds: parts,
    brief: await settledBriefOf(context, turn, input.brief),
  }).catch((cause: unknown) => {
    logFailure("plan start", cause);
    return undefined;
  });
  if (created === undefined) {
    return {
      started: false,
      note: "That kind of work is not available where they are. Say so in one line.",
    };
  }
  if (created.outcome === "refused") {
    return { started: false, note: refusalNote(created) };
  }
  // Their files from this turn go in as evidence before any worker reads (OC-1, SXS2-P1-12).
  await recordTheirFiles(created, context.messages, {
    kind: "research",
    inGroup: turn.inGroup === true,
    assignment: input.assignment,
    ownRequest: own.request,
    fileNames: record.fileNames,
  });
  await sayFirstLine(
    turn,
    created.root.id,
    input.firstLine,
    input.label,
    "research"
  );
  // A plan that drives a browser while browsing has an incident open says so, once (MS11).
  if (parts.some((part) => part.grantedTools.includes("run_browser"))) {
    void tellOfIncident({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      using: ["browser"],
    });
  }
  silenceLaterFor(created.root.id);
  openTopicSoon(created.root.id);
  await Promise.all(
    created.workers.map((worker) =>
      startWorker(context.to, worker).catch((cause: unknown) => {
        // It is on the queue, and the sweep starts it within a minute.
        logFailure("task start", cause);
      })
    )
  );
  const handle = created.errand
    ? ` It is ${handleText(created.errand.handle)} to your tools; to them it is what it is about.`
    : "";
  return {
    started: true,
    id: shortTaskId(created.root.id),
    note: `${jobStartedNote(turn.market)}${handle} The result reaches them by itself when it is ready, and you have nothing more to say about it now.`,
  };
}

/**
 * A code job is told, in fixed words, when their money desk is on, so a bank statement's
 * subscriptions land on it whoever wrote the assignment (9B, MO10; XI5). A desk that cannot be
 * read leaves the assignment as it was.
 */
async function withMoneyDesk(
  context: Parameters<typeof startTaskFromTurn>[0],
  turn: TurnAttributes,
  told: WrittenWords
): Promise<WrittenWords> {
  const userId = (context.session.auth.current?.principalId ?? "").replace(
    /^better-auth:/u,
    ""
  );
  if (userId === "") return told;
  const line = await moneyDeskLineFor(userId, turn.market).catch(
    (cause: unknown) => {
      logFailure("money desk line", cause);
      return undefined;
    }
  );
  return withMoneyDeskLine(told, line);
}

/** What a code job is told, with the money desk's line after it where their desk is on (MO10). */
export function withMoneyDeskLine(
  told: WrittenWords,
  line: SeedEntry | undefined
): WrittenWords {
  return line === undefined ? told : [...told, line];
}

/**
 * What a job start_task started is told, by its pieces (registry batch 7b, decision PRG239): the
 * model's own assignment, as its call sent it, and for a shopping or a flight job our own lines
 * after it, each a seed's; a code job's money desk line is joined on by `withMoneyDeskLine`.
 */
export function startedTold(input: {
  readonly kind: TaskKind;
  readonly assignment: FramedWords<"model">;
  readonly parts?: readonly FramedWords<"model">[] | undefined;
  /** Where its flight search starts, for a flight job. */
  readonly flight?: FlightToldStart | undefined;
  /** Whether it may hand back options itself (W20). */
  readonly listings?: boolean | undefined;
}): WrittenWords {
  const own: WrittenWords = [{ framed: input.assignment, read: "start_task" }];
  switch (input.kind) {
    case "shopping":
      return foldedTold(input.assignment, input.parts);
    case "flight":
      return flightTold(
        foldedTold(input.assignment, input.parts),
        input.flight,
        { listings: input.listings }
      );
    default:
      return own;
  }
}

/**
 * The flight search's names, the control plane's own, made slot text here where the plane is read
 * for them and for nothing else (registry batch 7b, PRG239).
 */
async function flightNamesHere() {
  const { plane } = await productionComposition.source.effective();
  const search = plane.browser.flightSearch;
  return search === undefined
    ? undefined
    : {
        name: slotFromControlPlane(search.name),
        fallbacks:
          search.fallbacks?.map((other) => ({
            name: slotFromControlPlane(other.name),
            address: other.address,
          })) ?? [],
      };
}

/** A part start_task split out, as its own worker is told it: the model's words for it alone. */
export function partTold(part: FramedWords<"model">): WrittenWords {
  return [{ framed: part, read: "start_task" }];
}

/**
 * Where a flight search starts, as its worker is told it: the control plane's names for its site
 * and for the sites to try next, as slot text made where the plane is read, and the address in the
 * currency of the cap they named (OJ-5).
 */
export function flightStartOf(
  names: Pick<FlightToldStart, "name" | "fallbacks"> | undefined,
  search: ControlPlane["browser"]["flightSearch"],
  request: string
): FlightToldStart | undefined {
  const start = startInCapCurrency(search, request);
  return names === undefined || start === undefined
    ? undefined
    : { name: names.name, address: start.address, fallbacks: names.fallbacks };
}

/**
 * Research's plan of their ask, the planner's reading (SXSY2-1), or none: a registry this process
 * cannot read throws as it is asked, and is no plan, as a failed call is.
 */
async function researchPlanOf(turn: TurnAttributes, request: string) {
  try {
    const prompts = await turnPrompts(turn);
    return await planOfAsk(turn, prompts, request);
  } catch (cause) {
    logFailure("research plan", cause);
    return undefined;
  }
}
/**
 * A browser job's words with the sites a table search starts on in their market, where the file
 * names any the domain table lets the browser open (C3, `tableListingsFor`): so no prose names a
 * site that hands back only a link, as the browser's instructions once named Zomato's listing. The
 * line is a seed's (`message/job.table-listings`), joined on after what the job is told, its sites
 * the control plane's own (the registry release's merge, PRG297).
 */
function withTableListings(
  turn: TurnAttributes,
  told: WrittenWords,
  plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"]
): WrittenWords {
  // The plane's own site, as it names it: one a market today (`coverageTableListings`); a second
  // would take a seed of its own, since code writes no "or" (PRG297).
  const [site] = tableListingsFor(plane.browser, turn.market);
  if (site === undefined) return told;
  return [
    ...told,
    {
      seed: seedPiece("message/job.table-listings", {
        sites: slotFromControlPlane(site),
      }),
      joined: "\n\n",
    },
  ];
}

async function startTaskNow(
  context: Parameters<typeof startTaskFromTurn>[0],
  turn: TurnAttributes,
  input: StartInput
): Promise<StartAnswer> {
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, turn.market);
  if (!market) {
    return { started: false, note: "This is not available where they are." };
  }
  // What they asked, as the judge reads it, and which of their messages the job answers, as
  // everything else reads it (SXS2-P1-1), resolved once, here.
  const [theirWords, ownRecord] = await Promise.all([
    requestOf(turn, "start"),
    jobRecordOf(turn, input),
  ]);
  const own = withoutSealed(theirWords, input.sealed);
  // A tool of this turn already answered what this job is for: one answer path, its (OJ-1).
  const answeredBy = await answeredBesideJob(turn, {
    label: input.label,
    assignment: input.assignment,
    request: own.request,
  });
  if (answeredBy !== undefined) {
    recordTag(turn.turnKey, "job_answered_in_turn", answeredBy);
    return { started: false, note: answeredNote(answeredBy) };
  }
  // Their last job, which this may change or follow up (W14). A failed read finds none.
  const earlier = await jobBeforeTurn(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  }).catch((cause: unknown) => {
    logFailure("job before turn", cause);
    return undefined;
  });
  // Every job asks whether it is a picture, where pictures are made here (OM-1), and whether it is
  // something else the turn makes with a tool of its own that this kind lacks (AR1); a connector
  // job, where the inbox card's tool is on this turn, whether it is the card's (SXS3-18).
  const [askPicture, askMade, askInbox] = await Promise.all([
    madeHere(turn, plane),
    madeByTurnHere(turn, plane, input.kind),
    inboxCardHere(context, turn, plane, input.kind),
  ]);
  // The plan they were shown, where this start takes it up (SXSY2-15): their Start, a choice or an
  // answer starts exactly that plan, never a second reading of their words.
  const bound =
    input.kind === "research"
      ? await boundPlanOf(turn, { label: input.label })
      : undefined;
  // Research's plan, read beside its kind (SXSY2-1): the options they named, each against what
  // they asked to know. None where they named no options, or it could not be read in time.
  const planning: Promise<ResearchGrid | undefined> =
    input.kind === "research" && bound === undefined
      ? researchPlanOf(turn, own.request)
      : Promise.resolve(undefined);
  const reading = await readJob(
    turn,
    input,
    own.request,
    earlier,
    askPicture,
    askMade,
    askInbox
  );
  // A picture goes to the image model, never a job: nothing starts, and the picture tools come
  // back on the coordinator's next call (OM-1, rulings E2 and E13; any kind since AR1).
  if (reading.picture === true) return pictureRefusal();
  if (reading.made !== undefined) return madeByTurnRefusal(reading.made);
  // What in their inbox needs them is the card's, in this turn: the acceptance run's connector job
  // took 2 min 18 s for one job alert where the card reads every thread (SXS3-18).
  if (reading.inboxCard === true) {
    recordTag(turn.turnKey, "job_to_inbox_card", input.kind);
    return inboxCardRefusal();
  }
  // A change to their last job while it still runs goes to that job, with no second job and no
  // second answer (AR3); once it has finished, or is already being checked and so can no longer
  // take it in, a new job carries it with the change (W14, AZ9).
  if (
    reading.followsUp === true &&
    earlier !== undefined &&
    (await takesAChangeNow(earlier.id))
  ) {
    const changed = await adjustTask(context.to, turn, {
      shortId: shortTaskId(earlier.id),
      change: own.words,
      aboutMessage: input.aboutMessage,
    });
    if (changed.adjusted) {
      return {
        started: true,
        id: shortTaskId(earlier.id),
        note: changedRunningNote,
      };
    }
  }
  // A follow-up carries the request it follows up, first, on a clear yes alone (W14), and keeps
  // that job's messages by id after its own (SXS2-P1-3).
  const following = reading.followsUp === true && earlier !== undefined;
  const asked = following
    ? followingUp(ownAsked(own), {
        ...earlier,
        asked: writtenAskedOf(earlier),
      })
    : ownAsked(own);
  const record = following ? withEarlierJob(ownRecord, earlier) : ownRecord;
  // Separate asks in one message are one plan under one reply (OWN6, amending ER7 and GAP-14): one
  // root, a part for each ask of the reading's kind, answered together in one message, each part
  // under its own label. With one reply off, or a kind no plan's part may be, they are separate
  // errands as before, each with its own #n, result and stop.
  if (
    reading.separateAsks &&
    input.parts &&
    input.parts.length >= 2 &&
    oneReplyIn(turn.market) &&
    isPlanKind(reading.kind)
  ) {
    const labels = labelsForParts(input.label, input.parts);
    const kind = reading.kind;
    return startFramedPlan(
      context,
      turn,
      input,
      input.parts.map((part, at) => ({
        kind,
        label: labels[at] ?? input.label,
        // Each ask's words, framed as the model's where start_task's parts are read (OWN33).
        told: [
          {
            framed: framedFromModel(withoutGridMark(part)),
            read: "start_task",
          },
        ],
      }))
    );
  }
  if (reading.separateAsks && input.parts && input.parts.length >= 2) {
    return startSeparately(context, turn, input, {
      asked,
      record,
      market,
      ownRequest: own.request,
    });
  }
  const kindName = reading.kind;
  // A job that can read nothing is not started (OJ-1, S10).
  if (!(await canReadAnything(context, kindName))) {
    return { started: false, note: nothingConnectedNote };
  }
  // Before a count of who they have gone quiet with, whom to include where their words leave it
  // open (QCN50 to QCN53): one question, and their choice starts this job with it as data.
  const quiet =
    kindName === "connector"
      ? await quietScopeHere(context, turn, plane, {
          request: own.request,
          earlier: earlier?.request,
          start: {
            label: input.label,
            firstLine: input.firstLine,
            assignment: input.assignment,
          },
        })
      : undefined;
  if (quiet?.kind === "asked" || quiet?.kind === "held") return quiet.answer;
  // From the claim to the job being made, a start that is refused, finds no work or throws releases
  // the question their choice claimed, so the same choice again starts it (QCN58, QCN64). Every
  // start that makes a job for a question in its time claimed it before this line (QCN67). The claim
  // cannot share the job's own transaction: it is made before the job's words, brief and grant are
  // read, and two of those calls (the plan's and the fallback's `createJob`) each write on their own.
  const claim = quiet?.kind === "scope" ? quiet.offerId : undefined;
  let made = false;
  try {
    // A comparison of options they named, as research of their own words alone (SXSY2-1), or the
    // plan they were shown and took up, as it was shown (SXSY2-15).
    const grid =
      kindName === "research" && reading.followsUp !== true
        ? (bound?.grid ?? (await planning))
        : undefined;
    if (bound !== undefined && grid === bound.grid) {
      traceMetric("research.plan", 1, {
        market: turn.market,
        outcome: "bound",
      });
    }
    // Before a deep dive, the plan and what the pick turns on that their words leave out (SXSY2-10):
    // never again for a plan they were shown.
    if (grid !== undefined && bound === undefined && isDeepDive(grid)) {
      const scoped = await Promise.resolve()
        .then(() => turnPrompts(turn))
        .then((prompts) =>
          scopeFirst({
            turn,
            plane,
            prompts,
            grid,
            request: own.request,
            start: {
              label: input.label,
              firstLine: input.firstLine,
              assignment: input.assignment,
            },
          })
        )
        .catch((cause: unknown) => {
          logFailure("research scope", cause);
          return undefined;
        });
      if (scoped !== undefined) return scoped;
    }
    // One shopping worker holds every store, so its one card does (SC5), and one flight search holds
    // every fare, so its one card does (CC4).
    // What the model's call sent, framed as its words where start_task's input is read (PRG238).
    const modelParts = input.parts?.map((part) => framedFromModel(part));
    const parts =
      kindName === "shopping" || kindName === "flight"
        ? undefined
        : modelParts?.map(partTold);
    const grantedTools = await grantFor(context, kindName);
    const started = startedTold({
      kind: kindName,
      assignment: framedFromModel(input.assignment),
      parts: modelParts,
      // In the currency of the cap they named, so a total is read against it (OJ-5).
      flight:
        kindName === "flight"
          ? flightStartOf(
              await flightNamesHere(),
              plane.browser.flightSearch,
              asked.request
            )
          : undefined,
      // Its own search's listings make the card when no site shows fares (W20).
      listings: grantedTools.includes("report_options"),
    });
    // Our own lines start_task joined on after the model's words (a code job's: what it continues,
    // its earlier file and a sealed password's handle), each a seed's piece in its own place (PRG303).
    const ours: WrittenWords = [...started, ...(input.ourLines ?? [])];
    // A code job's money desk line, and a browser job's table listings where their market has any
    // (C3), each joined on as a seed's words (PRG239, PRG297).
    const told =
      kindName === "code"
        ? await withMoneyDesk(context, turn, ours)
        : kindName === "browser"
          ? withTableListings(turn, ours, plane)
          : ours;
    // What it is told as plain text, as the code that reads an assignment read it: this turn's view.
    const assignment = piecesText(
      await promptsFor({ market: turn.market, turnKey: turn.turnKey }),
      told
    );
    // MEM-RULE-SELECTIVITY's shadow (BG3-M's hunk): whether a rule whose detail this holds applies
    // to it, as a band on the turn. Never awaited, and the assignment goes as it was.
    shadowRulesInJob({ auth: context.session.auth, turn, assignment });
    // It came down to handing back what it has, so it could find nothing to hand back. The question
    // their choice claimed stands again, as nothing started on it (QCN58, the `finally` below).
    if (!doesWork(grantedTools)) {
      return {
        started: false,
        note: "That kind of work is not available where they are. Say so in one line.",
      };
    }
    // One worker for each option of a planned comparison, each with its own brief (SXSY2-2), and the
    // job put aside what its cells need (SXSY2-9). Where their limit cannot hold that, the job starts
    // as one worker's, as before: never a plan cut short with an option dropped unsaid. Each brief is
    // the registry's words and the plan's and the job's own, by their pieces (PRG297).
    const briefs = grid === undefined ? undefined : partBriefs(grid, told);
    // Our reading of what they asked, settled once for every row of the job (OWN7).
    const brief = await settledBriefOf(
      context,
      turn,
      input.brief,
      quiet?.kind === "scope" ? quiet.scope : undefined
    );
    const planned =
      grid === undefined || briefs === undefined
        ? undefined
        : await createJob(context, turn, {
            kindName,
            label: input.label,
            told,
            parts: briefs,
            partLabels: grid.options,
            asked,
            record,
            grantedTools,
            market,
            askedMicros: partsOfGrid(grid).reduce(
              (sum, part) => sum + partBudgetMicros(part),
              0
            ),
            brief,
          });
    const created =
      planned?.outcome === "created"
        ? planned
        : await createJob(context, turn, {
            kindName,
            label: input.label,
            told,
            parts,
            partLabels:
              parts && input.parts
                ? labelsForParts(input.label, input.parts)
                : undefined,
            asked,
            record,
            grantedTools,
            market,
            brief,
          });
    // Refused: the question their choice claimed stands again (QCN58, the `finally` below).
    if (created.outcome === "refused") {
      return { started: false, note: refusalNote(created) };
    }
    // The job is made, and keeps its claim whatever comes after.
    made = true;
    // The plan they took up has started, so no later start takes it up again (SXSY2-15). The
    // question of whom to count was claimed for its choice before the job was made (QCN58, QCN67).
    if (bound !== undefined) await planTaken(bound.offerId);
    // Their files from this turn go in as evidence before any worker reads (OC-1), and those of the
    // earlier messages it answers or was told, by the names they came with (SXS2-P1-12), each linked
    // to the job first by the kept files of its own send, so a forget of one finds exactly this job
    // (SF19, SF24): exactly the files `theirFilesIn` hands it, and the earlier file our code picked.
    // A file the record cannot link (nothing of its send kept, or the rows not written) stays out.
    const codeHere = kindName === "code" && turn.inGroup !== true;
    const handed = codeHere
      ? theirFilesIn(
          context.messages,
          jobFileNamesOf(assignment, record.fileNames)
        )
      : [];
    const linked =
      codeHere && (handed.length > 0 || input.earlierFile !== undefined)
        ? await noteHandedFilesInJobs({
            jobs: created.workers.map((worker) => ({
              taskId: worker.id,
              rootId: created.root.id,
            })),
            conversationId: turn.conversationId,
            files: handed,
            picked: input.earlierFile,
            reach: await turnStack(context),
          })
        : handed;
    await recordTheirFiles(created, context.messages, {
      kind: kindName,
      inGroup: turn.inGroup === true,
      assignment,
      ownRequest: own.request,
      fileNames: record.fileNames,
      linked: linked ?? [],
    });
    await sayFirstLine(
      turn,
      created.root.id,
      input.firstLine,
      input.label,
      kindName
    );
    // Another ask of the same message started its own errand first: its worker hears of this one,
    // so each answers only its own (decision ER7).
    // In this turn's words (its pinned view, or the deployed seeds, PRG47), and as before nothing
    // here waits on it.
    void promptsFor({ market: turn.market, turnKey: turn.turnKey })
      .then((prompts) =>
        tellSiblingsOf(
          prompts,
          created.root,
          async (siblingRootId, message) => {
            const workers = await workersOfTask(db, siblingRootId);
            await Promise.all(
              workers
                .filter(({ status }) => status === "running")
                .map((worker) =>
                  sendToWorker(
                    context.to,
                    worker,
                    message,
                    `task-sibling:${created.root.id}:${worker.id}`
                  )
                )
            );
          }
        )
      )
      .catch((cause: unknown) => {
        logFailure("errand siblings", cause);
      });
    // A job that drives a browser while browsing has an incident open says so, once (MS11).
    if (grantedTools.includes("run_browser")) {
      void tellOfIncident({
        conversationId: turn.conversationId,
        conversation: turn.conversation,
        market: turn.market,
        subjectHash: turn.subjectHash,
        turnKey: turn.turnKey,
        using: ["browser"],
      });
    }
    silenceLaterFor(created.root.id);
    // Its own topic, where the founders' trial is on (BD5). The board's sweep shows it within 20 s.
    openTopicSoon(created.root.id);
    await Promise.all(
      created.workers.map((worker) =>
        startWorker(context.to, worker).catch((cause: unknown) => {
          // It is on the queue, and the sweep starts it within a minute.
          logFailure("task start", cause);
        })
      )
    );
    // Its #n is for the tools and their own words; to them a job is what it is about (PW1).
    const handle = created.errand
      ? ` It is ${handleText(created.errand.handle)} to your tools; to them it is what it is about.`
      : "";
    return {
      started: true,
      id: shortTaskId(created.root.id),
      note: `${jobStartedNote(turn.market)}${handle} The result reaches them by itself when it is ready, and you have nothing more to say about it now.`,
    };
  } finally {
    if (!made && claim !== undefined) {
      await quietScopeReleased({ offerId: claim, turn });
    }
  }
}

/**
 * "Two things: plan a Tokyo trip, and find the cheapest US LLC" (acceptance test 5): each ask its own
 * errand, each started on its own, so "cancel the Tokyo one" stops only that one and the other's
 * answer arrives by itself. One first line says all of it.
 */
async function startSeparately(
  context: Parameters<typeof startTaskFromTurn>[0],
  turn: TurnAttributes,
  input: StartInput,
  shared: {
    readonly asked: AskedOfJob;
    /** What each answers: the message the asks came in, the same for every one (SXS2-P1-1). */
    readonly record: JobRecord;
    readonly market: MarketOf;
    /** Their own words this turn, before any earlier job's request is joined to them (QC1). */
    readonly ownRequest: string;
  }
): Promise<StartAnswer> {
  const parts = input.parts ?? [];
  const labels = labelsForParts(input.label, parts);
  const grantedTools = await grantFor(context, input.kind);
  if (!doesWork(grantedTools)) {
    return {
      started: false,
      note: "That kind of work is not available where they are. Say so in one line.",
    };
  }
  const started: {
    readonly id: string;
    readonly handle?: number | undefined;
    readonly label: string;
    readonly workers: readonly TaskRow[];
  }[] = [];
  let refused: "ceiling" | "too_many" | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each its own reservation, in the order they asked. */
  for (const [index, part] of parts.entries()) {
    const label = labels[index] ?? input.label;
    const created = await createJob(context, turn, {
      kindName: input.kind,
      label,
      // Each part holds everything it needs, as every part does, and only its own ask: the
      // model's words for it, as its call sent them (PRG238).
      told: partTold(framedFromModel(part)),
      parts: undefined,
      asked: shared.asked,
      record: shared.record,
      grantedTools,
      market: shared.market,
    });
    if (created.outcome === "refused") {
      refused = created.reason;
      break;
    }
    // Their files from this turn go in as evidence before any worker reads (OC-1), and those of the
    // earlier messages it answers or was told, by the names they came with (SXS2-P1-12).
    await recordTheirFiles(created, context.messages, {
      kind: input.kind,
      inGroup: turn.inGroup === true,
      assignment: part,
      ownRequest: shared.ownRequest,
      fileNames: shared.record.fileNames,
    });
    started.push({
      id: created.root.id,
      handle: created.errand?.handle,
      label,
      workers: created.workers,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const [first] = started;
  if (!first) {
    return { started: false, note: refusedNote[refused ?? "too_many"] };
  }
  await sayFirstLine(turn, first.id, input.firstLine, input.label, input.kind);
  for (const job of started) silenceLaterFor(job.id);
  await Promise.all(
    started
      .flatMap(({ workers }) => workers)
      .map((worker) =>
        startWorker(context.to, worker).catch((cause: unknown) => {
          logFailure("task start", cause);
        })
      )
  );
  // Each by what it is, its #n only for the tools (PW9, as the single job's note says it, PW1).
  const jobs = started
    .map((job) =>
      job.handle === undefined
        ? job.label
        : `${job.label} (${handleText(job.handle)} to your tools)`
    )
    .join(" and ");
  const named = `${jobs}. To them, name each by what it is about, never by its number`;
  const left =
    refused === undefined
      ? ""
      : ` ${refusedNote[refused]} That is about the rest of what they asked.`;
  return {
    started: true,
    id: shortTaskId(first.id),
    note: `${jobStartedNote(turn.market)} These run as separate errands, each answered on its own: ${named}.${left} The results reach them by themselves, and you have nothing more to say about them now.`,
  };
}

/**
 * What a running worker is told of a change they made to its job: a seed's words (PRG221), the
 * change their words or a model's, framed of their kind where they were read (PRG238).
 */
export function changedJobMessage(
  prompts: RegistryView,
  change: FramedWords<AskedKind>
) {
  return prompts.text("message/job.changed", { change });
}

/**
 * adjust_task's change, as its call sent it: the model's words, framed as its own here where the
 * tool's input is read (registry batch 7b, decision PRG238). The tool's file names only this.
 */
export function adjustTaskFromTool(
  to: ScheduleToFn,
  turn: TurnAttributes,
  input: {
    readonly shortId: string;
    readonly change: string;
    readonly part?: number | undefined;
  }
) {
  return adjustTask(to, turn, {
    shortId: input.shortId,
    change: framedFromModel(input.change),
    part: input.part,
  });
}

/** Takes in a change, without starting anything over: to the whole job, or one part of it. */
async function adjustTask(
  to: ScheduleToFn,
  turn: TurnAttributes,
  input: {
    readonly shortId: string;
    /** Their words or a model's, framed of their kind (PRG238): never a string. */
    readonly change: FramedWords<AskedKind>;
    /** One part, by its place from 1 (decision ER3). */
    readonly part?: number | undefined;
    /** Which of their messages it is, where the coordinator named one, as `burstNote` counted them. */
    readonly aboutMessage?: number | undefined;
  }
) {
  const root = await findOpenTaskByShortId(db, {
    conversationId: turn.conversationId,
    shortId: input.shortId,
  });
  if (!root) {
    return { adjusted: false, note: "That job has already finished." };
  }
  const partTask =
    input.part === undefined ? undefined : await partOf(root.id, input.part);
  if (input.part !== undefined && !partTask) {
    return {
      adjusted: false,
      note: "That job has no part by that number. Give no part to change the whole job.",
    };
  }
  const now = Date.now();
  // Their own words of the change go to the request the judge reads, and its messages to the job's
  // record by id; what the coordinator wrote of it goes to the worker alone (SXS2-P1-2). Which of
  // this turn's messages the change is never counts the job's own ask (SXS2-P1-13).
  const [theirs, record] = await Promise.all([
    requestOf(turn, "change"),
    changeRecordOf(turn, {
      root,
      change: input.change.words,
      aboutMessage: input.aboutMessage,
    }),
  ]);
  await addTaskChange(db, {
    taskId: partTask ?? root.id,
    change: input.change,
    // Their own words, read off their messages here, framed as theirs (PRG238, PRG297).
    ownWords: framedFromPerson(record.words),
    ownMessageIds: record.ownMessageIds,
    vouchedHosts: theirs.vouchedHosts,
    now,
  });
  const errand = await errandOfSource(db, { kind: "job", sourceId: root.id });
  if (errand) {
    await noteErrandEvent(db, {
      conversationId: turn.conversationId,
      errandId: errand.id,
      code: "changed",
      now,
    }).catch((cause: unknown) => {
      logFailure("errand event", cause);
    });
  }
  const workers = (await workersOfTask(db, root.id)).filter(
    ({ id }) => partTask === undefined || id === partTask
  );
  // What the workers are told is this turn's words: its pinned view, or the deployed seeds (PRG47).
  const prompts = await promptsFor({
    market: turn.market,
    turnKey: turn.turnKey,
  });
  await Promise.all(
    workers
      .filter(
        ({ status }) => status === "running" || status === "waiting_approval"
      )
      .map((worker) =>
        sendToWorker(
          to,
          worker,
          changedJobMessage(prompts, input.change),
          `task-change:${turn.turnKey}:${worker.id}`
        ).catch((cause: unknown) => {
          logFailure("task change", cause);
        })
      )
  );
  return {
    adjusted: true,
    note: "The job has that now, with no restart. Say so in a few words.",
  };
}

/**
 * Whether a change sent to this job now reaches the work (AZ9): one of its workers is still to
 * start (it reads the job's changes when it does), running or waiting for their yes, and none is
 * already being checked, whose answer would come without it. A failed read is no, and a new job
 * carries the change.
 */
async function takesAChangeNow(rootId: string) {
  const workers = await workersOfTask(db, rootId).catch((cause: unknown) => {
    logFailure("task change", cause);
    return [];
  });
  return (
    workers.some(
      ({ status }) =>
        status === "queued" ||
        status === "running" ||
        status === "waiting_approval"
    ) && !workers.some(({ status }) => status === "judging")
  );
}

/** The worker of a job's part, by its place from 1. */
async function partOf(rootId: string, place: number) {
  const errand = await errandOfSource(db, { kind: "job", sourceId: rootId });
  if (!errand) return undefined;
  const step = (await stepsOfErrands(db, [errand.id])).find(
    (row) => row.place === place
  );
  return step?.taskId ?? undefined;
}

/** Ends a job and everything under it, and what they read goes with their session. */
export async function cancelTasks(
  to: ScheduleToFn | undefined,
  rootIds: readonly string[],
  reason: "asked" | "stopped" | "crisis" | "age" | "erased" | "answered_in_turn"
) {
  const ended = await cancelTree(db, { rootIds, reason, now: Date.now() });
  for (const task of ended) noteTaskEnded(task);
  await retireWorkers(
    ended.filter(({ sessionId }) => sessionId !== null),
    to
  );
  return ended;
}

/** The job this names, or the newest if it names none. */
export async function tasksToCancel(input: {
  readonly conversationId: string;
  readonly shortId?: string | undefined;
  readonly all?: boolean | undefined;
}): Promise<readonly TaskRow[]> {
  // Only what they can see as theirs: a second look is stopped by its own path (SLK12).
  const open = await openTasksOfConversation(db, input.conversationId, {
    shown: true,
  });
  if (input.all) return open;
  if (input.shortId !== undefined) {
    return open.filter((task) => task.id.startsWith(input.shortId ?? ""));
  }
  return open.slice(0, 1);
}
