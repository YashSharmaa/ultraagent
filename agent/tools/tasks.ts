/**
 * Background work, from each side of it. A coordinator can start a job, change one and stop one, and
 * its turn ends as soon as it has said so, so nothing here holds the conversation. A worker holds
 * one way to hand back what it found, and that is its only way to anyone.
 */
import { defineDynamic } from "eve/tools";
import { rawDefineTool as defineTool } from "@agent/lib/registry/define";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { withTagsOff } from "@core/orchestration/claim-labels";
import { holdUnconfirmedFigures } from "@core/compute/figures";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import {
  codeKind,
  mostPartsPerTask,
  taskKindSchema,
  workerKinds,
} from "@core/orchestration/kinds";
import {
  foundInRecord,
  handBackAskedIds,
  optionsOwed,
  pickOwedBack,
  roomForRows,
  roomToReadElsewhere,
  sendBackFor,
  turnedAwayEverywhere,
} from "@core/orchestration/hand-back";
import {
  reportPartSchema,
  reportPartsOf,
  reportPlanSchema,
  reportRankingWith,
  reportWrittenSchema,
  workerReportSchema,
} from "@core/orchestration/report";
import type { WorkerReport } from "@core/orchestration/report";
import { gridOfAssignment, withoutGridMark } from "@core/research/grid/plan";
import { withRecordClaims } from "@core/records/hand-back";
import { briefAnswers } from "@core/orchestration/brief";
import type { BriefInput } from "@core/orchestration/brief";
import { partsAsPlan } from "@core/orchestration/plan";
import { rowsOwed } from "@core/research/grid/rows";
import { turnPrompts } from "@agent/lib/registry/turn";
import { toolWords } from "@agent/lib/registry/define";
import {
  framedFromRecord,
  framedSealed,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type { SeedEntry } from "@core/control-plane/registry/pieces";
import { slotFromStore } from "@core/control-plane/registry/slot-text";
import { registeredTool } from "@agent/lib/tools/define";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import {
  browserTaskGate,
  endingApproval,
  slotApproval,
} from "@agent/lib/messaging/taint";
import { sessionScreenHolds } from "@agent/lib/messaging/screen";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import type { TaskWorkerIdentity } from "@agent/lib/orchestration/identity";
import {
  codeOwedNote,
  recordEvidence,
  workerReadTarget,
} from "@agent/lib/orchestration/worker";
import { keepPhotoOfPage } from "@agent/lib/cards/photo";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import {
  adjustTaskFromTool as adjustTask,
  answerTheOthersNote,
  cancelTasks,
  startTaskFromTurn,
  tasksToCancel,
  turnHoldsOneMessage,
} from "@agent/lib/orchestration/start";
import { answerTaskFromWords } from "@agent/lib/orchestration/approvals";
import { stopSecondLooksFor } from "@agent/lib/orchestration/second-look";
import { workerRoomNow } from "@agent/lib/orchestration/room";
import { noteFenced } from "@agent/lib/orchestration/worker";
import {
  oneOptionReading,
  tagReading,
} from "@agent/lib/orchestration/lead-readings";
import { noteFigureHolds } from "@agent/lib/compute/figure-holds";
import { progressOfJobs } from "@agent/lib/compute/workspace/records";
import {
  earlierFileGoneLine,
  earlierFileLine,
  earlierFileUnsureLine,
  earlierFileOf,
  earlierFileSchema,
} from "@agent/lib/compute/workspace/earlier";
import type { EarlierFile } from "@agent/lib/compute/workspace/earlier";
import type { StartAnswer } from "@agent/lib/orchestration/start";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { db } from "@db";
import { withoutContinuesMark } from "@agent/subagents/code-agent/lib/continues";
import { sealJobSecret, settledReplyOf } from "@db/services/code-jobs";
import { errandByHandle } from "@db/services/errands";
import { hasLiveSecondLook } from "@db/services/second-looks";
import { redactInConversation, turnHasDocument } from "@db/services/messaging";
import {
  evidenceOfTask,
  openTasksOfConversation,
  personWordsOf,
  readTask,
  saveTaskReport,
} from "@db/services/tasks";

const notHere: StartAnswer = {
  started: false,
  note: "This only works in a conversation with the person themselves.",
};

const fileFirst: StartAnswer = {
  started: false,
  note: "Nothing was started: a worker cannot see the file they sent, so it would come back with nothing. Answer from the file yourself now, in this reply: what it says, its dates and deadlines, and its arithmetic. Only if a part truly needs pages on the web, start a job for that part alone with needs_web: true.",
};

/** Where code runs, a research job is still the wrong one for their file: a code job sees all of it. */
const fileFirstWithCode: StartAnswer = {
  started: false,
  note: "Nothing was started: a research worker cannot see the file they sent. Answer what a quick read of the file answers yourself, now. For work on the whole of the file (exact sums, a table, a chart, a converted or changed file), start a code job instead. Only if a part truly needs pages on the web, start research for that part alone with needs_web: true.",
};

/**
 * A change or a file asked of a connector job, which only reads and makes nothing (FJ1, MZ4):
 * never started, so no first line promises what it cannot do. The coordinator makes the change
 * itself, on ids its own search handed over, through the tool that makes it and that tool's own
 * question, and a file of their mail from what its own search read. The live proof of 2026-11-22
 * started a connector job for "a csv of everyone who emailed me this week", which had no way to
 * make a file, and nothing came.
 */
export const connectorChangesNothing: StartAnswer = {
  started: false,
  note: "Nothing was started: a connector job only reads, so it could not make that change or that file. Do it yourself now, in this turn: find the emails with gmail-search or outlook-search, then gmail-update or outlook-update to archive or move to Trash, mail-unsubscribe to unsubscribe, the calendar tools for an event, make_document for a file from what the search returned. Say only what a tool has done.",
};

const notHereKind: StartAnswer = {
  started: false,
  note: "That kind of work is not available where they are. Say so in one line.",
};

/**
 * `start_task`'s words are the prompt registry's (decision SXS2-P3b-1): its three forms each take
 * their description and every parameter's text from their own seed, `tool/start-task`, its held
 * form and its form where code runs (`tests/registry/tools-start-task.test.ts` holds them to the
 * words the code wrote before the move, byte for byte, but for the plan's one sentence and the
 * words cut to keep every person's turn its room, SXS2-P3b-6). An earlier file's own fields keep
 * their words in `agent/lib/compute/workspace/earlier.ts`.
 */
const startWords = toolWords("tool/start-task");
const startHeldWords = toolWords("tool/start-task.held");
const startCodeWords = toolWords("tool/start-task.with-code");

/**
 * Each form's own fields, each text from that form's seed, which this file reads itself (PRG295):
 * the three are the same fields worded by their own seeds.
 */
const startFields = {
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(startWords.parameter("label")),
  first_line: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .describe(startWords.parameter("first_line")),
  assignment: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe(startWords.parameter("assignment")),
  parts: z
    .array(z.string().trim().min(1).max(1000))
    .max(mostPartsPerTask)
    .optional()
    .describe(startWords.parameter("parts")),
  about_message: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(startWords.parameter("about_message")),
  needs_web: z.boolean().optional().describe(startWords.parameter("needs_web")),
  changes: z.boolean().optional().describe(startWords.parameter("changes")),
  // Our reading of what they asked, never their words (OWN7): its answer's form, which its name
  // and values say with no words of a seed's so a person's turn keeps its room (XI2, OWN148), and
  // its depth, each its own field; code holds them to the brief.
  answer: z.enum(briefAnswers).optional(),
  depth: z
    .enum(["quick", "analysis"])
    .optional()
    .describe(startWords.parameter("depth")),
};

const startHeldFields = {
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(startHeldWords.parameter("label")),
  first_line: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .describe(startHeldWords.parameter("first_line")),
  assignment: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe(startHeldWords.parameter("assignment")),
  parts: z
    .array(z.string().trim().min(1).max(1000))
    .max(mostPartsPerTask)
    .optional()
    .describe(startHeldWords.parameter("parts")),
  about_message: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(startHeldWords.parameter("about_message")),
  needs_web: z
    .boolean()
    .optional()
    .describe(startHeldWords.parameter("needs_web")),
  changes: z.boolean().optional().describe(startHeldWords.parameter("changes")),
  // Our reading of what they asked, never their words (OWN7): its answer's form, which its name
  // and values say with no words of a seed's so a person's turn keeps its room (XI2, OWN148), and
  // its depth, each its own field; code holds them to the brief.
  answer: z.enum(briefAnswers).optional(),
  depth: z
    .enum(["quick", "analysis"])
    .optional()
    .describe(startHeldWords.parameter("depth")),
};

const startCodeFields = {
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(startCodeWords.parameter("label")),
  first_line: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .describe(startCodeWords.parameter("first_line")),
  assignment: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe(startCodeWords.parameter("assignment")),
  parts: z
    .array(z.string().trim().min(1).max(1000))
    .max(mostPartsPerTask)
    .optional()
    .describe(startCodeWords.parameter("parts")),
  about_message: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(startCodeWords.parameter("about_message")),
  needs_web: z
    .boolean()
    .optional()
    .describe(startCodeWords.parameter("needs_web")),
  changes: z.boolean().optional().describe(startCodeWords.parameter("changes")),
  // Our reading of what they asked, never their words (OWN7): its answer's form, which its name
  // and values say with no words of a seed's so a person's turn keeps its room (XI2, OWN148), and
  // its depth, each its own field; code holds them to the brief.
  answer: z.enum(briefAnswers).optional(),
  depth: z
    .enum(["quick", "analysis"])
    .optional()
    .describe(startCodeWords.parameter("depth")),
};

const startInput = z.object({
  ...startFields,
  kind: taskKindSchema
    .exclude([codeKind])
    .default("research")
    .describe(startWords.parameter("kind")),
});

/** The same, worded by the held form's seed: the schema is the same as `startInput`'s. */
const startHeldInput = z.object({
  ...startHeldFields,
  kind: taskKindSchema
    .exclude([codeKind])
    .default("research")
    .describe(startHeldWords.parameter("kind")),
});

const startInputWithCode = z.object({
  ...startCodeFields,
  kind: taskKindSchema
    .default("research")
    .describe(startCodeWords.parameter("kind")),
  continues: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(startCodeWords.parameter("continues")),
  file_password: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(startCodeWords.parameter("file_password")),
  earlier_file: earlierFileSchema
    .optional()
    .describe(startCodeWords.parameter("earlier_file")),
});

/**
 * The earlier code job a new one continues, by its #n: theirs, in this conversation, and a code job,
 * or none. Its files are in the conversation's workspace already (HX-D's project); this only tells
 * the new job which of them to start from, in our words, after the assignment the model wrote. Its
 * label is our record's words, framed where its row is read (PRG303).
 */
async function continuedJob(
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  userId: string,
  handle: number
) {
  const errand = await errandByHandle(db, { userId, handle });
  if (errand?.kind !== "job") return undefined;
  const task = await readTask(db, errand.sourceId);
  if (task?.kind !== codeKind || task.conversationId !== turn.conversationId) {
    return undefined;
  }
  return { handle, label: framedFromRecord(task.label), taskId: task.id };
}

/**
 * A locked file's password, sealed by our code the moment it arrives (WS-02, decision HX45): the
 * job's words carry the sealed handle and never the password, which is taken out of anything the
 * model also wrote it into. The handle opens only in this conversation, and only until the job and
 * one retry could have ended. The line that names the handle is a seed's piece, joined on last
 * after what the model wrote (`message/job.sealed-password`, PRG303), the handle the store's.
 */
async function sealedFor(
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  password: string,
  words: {
    readonly assignment: string;
    readonly label: string;
    readonly firstLine: string;
  }
) {
  const handle = await sealJobSecret({
    conversationId: turn.conversationId,
    value: password,
    until: Date.now() + 2 * workerKinds.code.deadlineMs,
  });
  // Out of the conversation's own record too, which triage and later turns read again (A2B8).
  await redactInConversation(db, turn.conversationId, [password]).catch(
    (cause: unknown) => {
      logFailure("sealed password", cause);
    }
  );
  const scrub = (text: string) => text.replaceAll(password, "[sealed]");
  const line: SeedEntry = {
    seed: seedPiece("message/job.sealed-password", {
      handle: slotFromStore(handle),
    }),
    joined: "\n\n",
  };
  return {
    assignment: scrub(words.assignment),
    label: scrub(words.label),
    firstLine: scrub(words.firstLine),
    line,
  };
}

/**
 * What a continued job is told after the model's own words, a blank line after them: our mark,
 * which the machine's project reads (`agent/subagents/code-agent/lib/project.ts`), and fixed words of
 * ours, a seed's piece (`message/job.code-continues`, PRG303). The earlier job's label is our
 * record's, with a password sealed for this job taken out of it, as every word of this job is.
 */
function continuingLine(
  earlier: {
    readonly handle: number;
    readonly label: FramedWords<"record">;
    readonly taskId: string;
  },
  sealed: readonly string[]
): SeedEntry {
  return {
    seed: seedPiece("message/job.code-continues", {
      task: earlier.taskId,
      handle: earlier.handle,
      label: framedSealed(earlier.label, sealed),
    }),
    joined: "\n\n",
  };
}

/** How long a code job's start waits to find the earlier file it is about. Past it, none. */
const earlierFileWithinMs = 10_000;

/** What either start_task takes, as its execute reads it. */
interface StartRequest {
  readonly kind: z.infer<typeof taskKindSchema>;
  readonly label: string;
  readonly first_line: string;
  readonly assignment: string;
  readonly parts?: readonly string[] | undefined;
  readonly about_message?: number | undefined;
  readonly needs_web?: boolean | undefined;
  readonly changes?: boolean | undefined;
  readonly continues?: number | undefined;
  readonly file_password?: string | undefined;
  readonly earlier_file?: EarlierFile | undefined;
  /** Our reading of the answer's form and its depth, as the coordinator wrote them (OWN7). */
  readonly answer?: BriefInput["answer"];
  readonly depth?: BriefInput["depth"];
}

async function startFor(
  input: StartRequest,
  context: Parameters<typeof startTaskFromTurn>[0],
  withCode: boolean
): Promise<StartAnswer> {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return notHere;
  // One goal in parts of different kinds rides on its parts, each opening with its kind and label,
  // "[flight] Flights: ..." (SXS2-P3b-1, SXS2-P3b-6): it costs a sentence of the description and no
  // field, so every person's turn keeps its room under the compaction line (XI2). Every part opens
  // so, or none does: some but not all, a kind no part may be, or one part alone, starts nothing.
  const planned = partsAsPlan(input.parts ?? [], input.label);
  if (planned.outcome === "partly") {
    const prompts = await turnPrompts(turn);
    return { started: false, note: prompts.text("note/task.plan-alone").text };
  }
  if (planned.outcome === "plan") {
    // A research part cannot see a file they sent either: the file is answered first (RC1).
    if (
      planned.parts.some((part) => part.kind === "research") &&
      input.needs_web !== true &&
      (await turnHasDocument(db, turn.turnKey))
    ) {
      return withCode ? fileFirstWithCode : fileFirst;
    }
    return startTaskFromTurn(context, turn, {
      kind: "research",
      label: input.label,
      firstLine: input.first_line,
      // Only our code marks an option's cells (SXSY2-2), in a plan's words as in any job's.
      assignment: withoutGridMark(input.assignment),
      plan: planned.parts.map((part) => ({
        kind: part.kind,
        label: part.label,
        assignment: withoutGridMark(part.assignment),
      })),
      aboutMessage: input.about_message,
      brief: briefOfStart(input),
    });
  }
  if (input.kind === "connector" && input.changes === true) {
    return connectorChangesNothing;
  }
  // A worker sees no file they sent, so a job about one comes back with nothing it can back
  // up, and the whole answer is held (RC1: test 2 in 2 of 3 replays). What the file answers,
  // its dates and its sums included, is answered here, and a job runs only for the web.
  if (
    input.kind === "research" &&
    input.needs_web !== true &&
    (await turnHasDocument(db, turn.turnKey))
  ) {
    return withCode ? fileFirstWithCode : fileFirst;
  }
  // Only our code marks which earlier job a code job continues, and an option's cells (SXSY2-2).
  let assignment = withoutGridMark(
    input.kind === codeKind
      ? withoutContinuesMark(input.assignment)
      : input.assignment
  );
  let label = input.label;
  let firstLine = input.first_line;
  let earlierFolder: string | undefined;
  // Our own lines after the model's words, each a seed's piece in its own place, never joined into
  // what the model wrote (PRG303): what a code job continues, its earlier file, a sealed password.
  const ourLines: SeedEntry[] = [];
  if (input.kind === codeKind) {
    // Asked again here: what a turn was offered can be older than what the market says now.
    if (!withCode || !(await codeRunsHere(context.session.auth))) {
      return notHereKind;
    }
    const userId = (context.session.auth.current?.principalId ?? "").replace(
      /^better-auth:/u,
      ""
    );
    const earlier =
      input.continues === undefined
        ? undefined
        : await continuedJob(turn, userId, input.continues).catch(
            (cause: unknown) => {
              logFailure("code continues", cause);
              return undefined;
            }
          );
    if (earlier) {
      ourLines.push(
        continuingLine(
          earlier,
          input.file_password === undefined ? [] : [input.file_password]
        )
      );
    }
    // A file they sent before, asked about by what it is (SF1): the file itself goes with the job,
    // on the record by its kept folder as the job starts (SF24), and a file named that is no longer
    // here is said so, never swapped for another (SF8).
    if (input.earlier_file !== undefined && turn.inGroup !== true) {
      const file = await earlierFileOf(
        {
          userId,
          market: turn.market,
          conversationId: turn.conversationId,
          store: productionComposition.stackFor(turn.market).blob,
          // As the person, as the gate opens a market's store at `internal` or `beta` (RPL34).
          ctl: {
            market: turn.market,
            signal: AbortSignal.timeout(earlierFileWithinMs),
            correlationHash: turn.subjectHash,
          },
        },
        input.earlier_file
      ).catch((cause: unknown) => {
        logFailure("earlier file", cause);
        return undefined;
      });
      if (file !== undefined) {
        ourLines.push(
          "gone" in file
            ? earlierFileGoneLine()
            : "unsure" in file
              ? earlierFileUnsureLine()
              : earlierFileLine(file.file)
        );
        if ("file" in file) earlierFolder = file.file.original.folder;
      }
    }
    if (input.file_password !== undefined) {
      const sealed = await sealedFor(turn, input.file_password, {
        assignment,
        label,
        firstLine,
      });
      ({ assignment, label, firstLine } = sealed);
      ourLines.push(sealed.line);
    }
  }
  return startTaskFromTurn(context, turn, {
    kind: input.kind,
    label,
    firstLine,
    assignment,
    ourLines,
    // A code job is one machine over the whole file (HX40): its parts would be machines apart.
    parts:
      input.kind === codeKind
        ? undefined
        : input.parts?.map((part) => withoutGridMark(part)),
    aboutMessage: input.about_message,
    // The password is out of the request the job keeps too, not only its assignment (WS-02).
    sealed:
      input.kind === codeKind && input.file_password !== undefined
        ? [input.file_password]
        : undefined,
    earlierFile:
      earlierFolder === undefined ? undefined : { folder: earlierFolder },
    brief: briefOfStart(input),
  });
}

/** The brief a start carries: its answer's form and depth, where the coordinator gave either. */
function briefOfStart(input: Pick<StartRequest, "answer" | "depth">) {
  return input.answer === undefined && input.depth === undefined
    ? undefined
    : { answer: input.answer, depth: input.depth };
}

/** start_task's answer, with whether the turn held this ask alone (S10). */
type StartReply = StartAnswer & { readonly alone?: boolean | undefined };

/**
 * Started, and the turn held one message: nothing more to say. With other messages in the burst the
 * turn goes on, so those get their words (S10's "just pay", "which model" and "do you train").
 */
async function withBurst(
  context: Parameters<typeof startTaskFromTurn>[0],
  answer: StartAnswer
): Promise<StartReply> {
  const turn = turnAttributes(context.session.auth);
  // A plan put to them before a deep dive is said, as a start is (SXSY2-10).
  const said = answer.started || answer.asked === true;
  if (!said || !turn) return answer;
  if (await turnHoldsOneMessage(turn)) return { ...answer, alone: true };
  return {
    ...answer,
    alone: false,
    note: `${answer.note}${answerTheOthersNote}`,
  };
}

const startTool = {
  availableInSubagents: false,
  // A browser goes anywhere, so after reading something it waits for the person's say.
  approval: {
    request: browserTaskGate,
    prompt: () => "Okay to open a browser for this?",
  },
  endsTurn: (reply: StartReply) =>
    (reply.started || reply.asked === true) && reply.alone !== false,
} as const;

const startTask = registeredTool("tool/start-task", {
  ...startTool,
  inputSchema: startInput,
  execute: async (input, context) =>
    withBurst(context, await startFor(input, context, false)),
});

/** Where code is held for this session: no code kind, and the coordinator told why (S18). */
const startHeldTask = registeredTool("tool/start-task.held", {
  ...startTool,
  inputSchema: startHeldInput,
  execute: async (input, context) =>
    withBurst(context, await startFor(input, context, false)),
});

/** Offered only where a code job can run (`codeRunsHere`), so elsewhere nothing changes. */
const startCodeTask = registeredTool("tool/start-task.with-code", {
  ...startTool,
  inputSchema: startInputWithCode,
  execute: async (input, context) =>
    withBurst(context, await startFor(input, context, true)),
});

/** How long a turn waits to learn whether code runs for it. Past it, code is not offered. */
const codeHereWithinMs = 250;

/**
 * Whether a code job can run for this turn's market: the `run_code` row's feature on there and a
 * compute adapter this person may use (decision HX40). Read without asking the gate to decide,
 * which would put a refusal on the record on every turn of a market where code is off. Unknown,
 * slow or failed is no: code is offered only where it is known to run (deny by default).
 */
async function codeRunsHere(
  auth: Parameters<typeof turnAttributes>[0]
): Promise<boolean> {
  return (await codeHere(auth)) === "runs";
}

/**
 * The same as a reading: `held` where the market runs code and the content screen holds it for
 * this session (GU2, WGD6), so the coordinator can be told why (S18). Late or failed is `off`.
 */
async function codeHere(
  auth: Parameters<typeof turnAttributes>[0]
): Promise<CodeHere> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"off">((resolve) => {
    timer = setTimeout(() => {
      resolve("off");
    }, codeHereWithinMs);
    timer.unref();
  });
  try {
    return await Promise.race([readCodeHere(auth), late]);
  } finally {
    clearTimeout(timer);
  }
}

type CodeHere = "runs" | "held" | "off";

async function readCodeHere(
  auth: Parameters<typeof turnAttributes>[0]
): Promise<CodeHere> {
  try {
    const turn = turnAttributes(auth);
    if (!turn) return "off";
    const { plane } = await productionComposition.source.effective();
    const entry = toolEntryOf(plane, "run_code");
    const market = ownEntry(plane.markets, turn.market);
    if (!entry || !market) return "off";
    const features = new Map<string, boolean>(Object.entries(market.features));
    if (entry.feature !== undefined && features.get(entry.feature) !== true) {
      return "off";
    }
    // A session the content screen found an attack in runs no code (GU2, WGD6), so code is not
    // offered there: the file is made with make_document, and no job is started only to be refused
    // (S18). A read that fails holds as unscreened, which runs code with no network, as before.
    if ((await sessionScreenHolds(auth)).sandboxRefuses) return "held";
    if (entry.port === undefined) return "runs";
    const available = await productionComposition
      .stackFor(turn.market)
      .available(entry.port, {
        market: turn.market,
        signal: AbortSignal.timeout(2000),
        correlationHash: turn.subjectHash,
      });
    return available ? "runs" : "off";
  } catch (cause) {
    logFailure("code here", cause);
    return "off";
  }
}

const adjustTaskInput = z.object({
  task: z.string().trim().min(4).max(36),
  change: z.string().trim().min(1).max(1000),
  part: z.number().int().positive().optional(),
});

export const adjustTaskTool = defineTool({
  availableInSubagents: false,
  description:
    "Change a job that is already running, with no restart, such as 'actually just 3 banks, and add these two'. Its id is in the note about what you carry for them. part changes only one part of a job of several, by its place from 1. Then tell them in a few words that it has that.",
  inputSchema: adjustTaskInput,
  // A running job's new direction is words a page or a mail could have written (SAF22, H2): on a
  // turn that read something, a change that carries what was read is shown and asked. A turn that
  // read nothing goes in one step, as before, and the step check does not read it: it only ever
  // changes their own job.
  approval: slotApproval<z.infer<typeof adjustTaskInput>>("adjust_task", {
    ask: ({ change }, notes) =>
      `Okay to change that job: "${change}"? ${notes}`.trim(),
    stepReach: () => "back_to_them",
  }),
  async execute({ task, change, part }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { adjusted: false, note: notHere.note };
    return adjustTask(context.to, turn, { shortId: task, change, part });
  },
});

const cancelTaskInput = z.object({
  task: z.string().trim().min(4).max(36).optional(),
  all: z.boolean().optional(),
});

export const cancelTaskTool = defineTool({
  availableInSubagents: false,
  description:
    "Stop a job they no longer want, and anything it was about to ask them. Its id is in the note about what you carry for them. all stops everything they have running. For a watch, a routine, a reminder or one part of a job, use errand_control with its #n.",
  inputSchema: cancelTaskInput,
  // A job's id does not show who decided to stop it: on a turn that read something, a stop their
  // own words do not ask for is asked first (SAF20, H2). A plain "stop it" goes as before.
  approval: endingApproval<z.infer<typeof cancelTaskInput>>(
    "cancel_task",
    ({ all }) => ({
      verb: "stop",
      what: all === true ? "everything you have running" : "that job",
    })
  ),
  async execute({ task, all }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { stopped: [], note: notHere.note };
    const stopping = await tasksToCancel({
      conversationId: turn.conversationId,
      shortId: task,
      all,
    });
    // How far a long job inside each had got, read before it stops, so the reply can say (XH9).
    const got = await progressOfJobs(
      productionComposition.stackFor(turn.market).blob,
      turn.conversationId,
      stopping.map(({ id }) => id),
      {
        market: turn.market,
        signal: AbortSignal.timeout(5000),
        correlationHash: turn.subjectHash,
      }
    ).catch(() => new Map<string, string>());
    await cancelTasks(
      context.to,
      stopping.map(({ id }) => id),
      "asked"
    );
    // "Stop everything" ends a second look of ours too, unsaid (SLK12), and so does a stop with no
    // job of theirs to stop, since a look is then all of ours that is left (SLK20).
    const looks =
      all === true || (task === undefined && stopping.length === 0)
        ? await stopSecondLooksFor(
            { conversationIds: [turn.conversationId], by: "stop" },
            context.to
          )
        : 0;
    if (stopping.length === 0 && looks > 0) {
      return {
        stopped: [],
        note: "Stopped: nothing more runs on what they asked. Say so in a few words.",
      };
    }
    const reached = stopping.flatMap(({ id, label }) => {
      const said = got.get(id);
      return said === undefined ? [] : [{ job: label, got_to: said }];
    });
    if (reached.length === 0)
      return {
        stopped: stopping.map(({ label }) => label),
        note: "Stopped. Say so in a few words, naming what you stopped.",
      };
    return {
      stopped: stopping.map(({ label }) => label),
      got_to: reached,
      note: "Stopped. Say so in a few words, naming what you stopped and how far it got.",
    };
  },
});

/**
 * Their answer to a job's question, in their words (GAP-11, decision LM9), for when they answered in
 * a sentence or about a job other than the last one to ask. A tap on its button, or a plain yes or no
 * replied to it, is read at the door with no model and never needs this. A yes to a press that
 * commits is theirs alone to give.
 */
const answerTaskTool = defineTool({
  availableInSubagents: false,
  description:
    "Pass what they said to a job that is waiting on their answer, when they answered in words: 'no, only if it's refundable', 'the 9am one', 'for the bag one, no'. Its id is in the note about what you carry for them. answer is the option they chose (its words or its number), or 'no', or their words to a question that takes words; note carries any condition or reason, in their words. A yes to a press that commits is never yours to give: if that is what they mean, tell them to tap Yes under the job's question or reply yes to it. Then say in a few words that the job has it.",
  inputSchema: z.object({
    task: z.string().trim().min(4).max(36),
    answer: z.string().trim().min(1).max(200),
    note: z.string().trim().max(400).optional(),
  }),
  async execute({ task, answer, note }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { answered: false, note: notHere.note };
    return answerTaskFromWords({
      to: context.to,
      conversationId: turn.conversationId,
      userId: (context.session.auth.current?.principalId ?? "").replace(
        /^better-auth:/u,
        ""
      ),
      shortId: task,
      answer,
      note,
      turnKey: turn.turnKey,
    });
  },
});

/**
 * A shopping job ends in a card of picks and a store's photo (SC5, SC10). A shopping worker that read
 * pages and hands back with no card, or with a card and no photo, is sent back once to make what is
 * missing, while it still holds the tool; the second hand-back is taken whatever it holds, so this
 * never keeps a worker from finishing.
 */
async function owedBeforeFinish(
  context: Parameters<typeof keepPhotoOfPage>[0],
  worker: TaskWorkerIdentity,
  /** What it hands back, for its own side-by-side rows (CBK2) and the pick it owes (STY24). */
  report: Parameters<typeof optionsOwed>[0]["report"] &
    Parameters<typeof pickOwedBack>[0]["report"]
) {
  const task = await readTask(db, worker.taskId);
  if (!task) return undefined;
  // Any other job that compared options it read on their own pages hands them back as a card
  // first, once (CBK2): read off its own `compared`, never its words.
  if (task.kind !== "shopping") {
    if (worker.kind === codeKind) return undefined;
    // A side by side the worker gave no kind gets no card (CBK10): counted, so a card that would
    // have helped and was missed for it is seen (CBK19). Its job's kind only, never its words.
    if (
      report.compared !== undefined &&
      report.compared.kind === undefined &&
      report.compared.rows.length >= 2
    ) {
      traceMetric("cards.sent", 1, { kind: "options", outcome: "no_kind" });
    }
    const evidence = await evidenceOfTask(db, worker.taskId);
    const room = await workerRoomNow(task);
    if (
      optionsOwed({
        kind: task.kind,
        granted: worker.grantedTools,
        evidence,
        report,
        room,
      })
    ) {
      return "options" as const;
    }
    // A pick they asked for, with the options read and none named, is asked for once (STY24): only
    // on the decision layer's clear yes that they asked for one option, after code's own reading.
    return pickOwedBack({
      kind: task.kind,
      evidence,
      report,
      request: personWordsOf(task) ?? "",
      room,
    }) && (await oneOptionReading(task)) === "asked"
      ? ("pick" as const)
      : undefined;
  }
  const evidence = await evidenceOfTask(db, worker.taskId);
  const owed = sendBackFor({
    kind: task.kind,
    granted: worker.grantedTools,
    evidence,
    room: await workerRoomNow(task),
  });
  // A card it cannot make from what it read, with room to read more, reads more first (CC7, F09):
  // `sendBackFor` says so as `card_more`, for no card yet or a card of two.
  if (owed !== "photo" && owed !== "wider") return owed;
  // A card and no photo: the photo of its top pick is made here, from a page the card was checked
  // against, so it costs the worker no call (SC10). Asked of the worker only if none could be. A
  // card sent back to be wider gets its photo made now too, since its next hand-back is taken.
  if (owed === "wider" && hasPhotoOf(evidence)) return owed;
  const picks = foundInRecord(evidence).options?.offers ?? [];
  /* oxlint-disable eslint/no-await-in-loop -- Best pick first, the next only if that one has none. */
  for (const link of picks.flatMap((offer) => offer.link ?? []).slice(0, 2)) {
    const target = await workerReadTarget(context.session.auth, { url: link });
    if (!target?.go) continue;
    const shown = await keepPhotoOfPage(context, target.url);
    if (shown.outcome === "kept") return owed === "wider" ? owed : undefined;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return owed;
}

/**
 * The words a worker is sent back in for the pick they asked for (STY24), from the prompt registry
 * as this job reads it now.
 */
async function pickOwedNote(worker: TaskWorkerIdentity) {
  try {
    const prompts = await turnPrompts({
      taskId: worker.taskId,
      market: worker.market,
    });
    return prompts.text("note/hand-back.pick-owed").text;
  } catch (cause) {
    logFailure("hand-back pick owed", cause);
    return undefined;
  }
}

/** A store's photo is kept for the result already. */
function hasPhotoOf(evidence: readonly { readonly source: string }[]) {
  return evidence.some(({ source }) => source === "show_photo");
}

const sentBackNotes = {
  card_more:
    "Not yet: a product search ends in a card of 3 to 5 picks from at least two stores, and you have read too few product pages for that. In one call, search one or two more stores (a big marketplace and a specialist) for what they asked, closest matches included, and read two or three more product pages side by side. Then call report_options on its own with your 3 to 5 picks, best first, each name and price copied character for character from the reading whose evidence_id you give, then finish_task again: the photo is made for you if you have none.",
  card: "Not yet: a product search ends in a card of at least two kept picks. Call report_options on its own now with the 3 to 5 picks you read, from at least two stores, each name and price copied character for character from the reading whose evidence_id you give, and read what it kept and dropped. Then show_photo for your top one or two, then call finish_task again.",
  photo:
    "Not yet: a product search ends in the store's own photo of your top pick as well as the card. Call show_photo on its own now with the ref or url of your top pick's product page, then call finish_task again.",
  options:
    "Not yet: you compared options you read on their own pages, so they get them as one card. Call report_options on its own now with those options, best first, kind place for places such as coworking spaces, restaurants or venues, stay for hotels and stays, event for events and product for things sold, each name and price copied character for character from the reading whose evidence_id you give, and read what it kept. Then show_photo for your pick by its page's ref, then call finish_task again with the same claims.",
  wider:
    "Not yet: your card is narrower than what you read. Call report_options on its own once more with 3 to 5 picks from the product pages you already read, from at least two stores where you read two, each name and price copied character for character from the reading whose evidence_id you give. Do not read more pages. Then call finish_task again.",
} as const;

/**
 * A code job's relay hands back the code agent's reply as our code settled and kept it
 * (CH-AS-SETTLED): with `reply: "as_settled"` its claims, gaps and question are copied from that
 * record, byte for byte, and the relay writes none of them. Only a code job's relay has this field.
 */
const codeHandBackSchema = workerReportSchema
  .omit({
    // A research answer's lead (RPK1 to RPK4): a code job's relay copies its reply as settled.
    pick: true,
    compared: true,
    parts: true,
    grid: true,
    ranking: true,
    rows: true,
    written: true,
  })
  .extend({
    claims: workerReportSchema.shape.claims.default([]),
    reply: z.literal("as_settled").optional(),
  });

const asSettledMissing =
  "There is no settled reply on this job's record. Call finish_task again with the claims, could_not_check and question of run_code's reply exactly as they came, each claim citing the evidence ids it cites.";

/**
 * An option's worker of a planned comparison owes a row for each item it found before its
 * hand-back is taken (decision SXSY2-14): the tables are drawn from its rows alone, so one it left
 * out, or one that would not hold (a figure written rounded, a fact not naming its option), said
 * the option as not found while its findings had the fact. Sent back once, in the registry's words,
 * naming each item owed, and only with room for its next hand-back (`roomForRows`); the second
 * hand-back is taken whatever it holds, so this never keeps a worker from finishing. Where the
 * plan, the record or the words cannot be read, the hand-back is taken as it is.
 */
async function rowsOwedNote(
  worker: TaskWorkerIdentity,
  report: Pick<WorkerReport, "claims" | "could_not_check" | "grid">
) {
  if (worker.kind !== "research") return undefined;
  try {
    const task = await readTask(db, worker.taskId);
    const grid =
      task === undefined ? undefined : gridOfAssignment(task.assignment);
    if (task === undefined || grid === undefined) return undefined;
    const evidence = await evidenceOfTask(db, worker.taskId);
    if (
      evidence.some(({ id }) => id === handBackAskedIds.rows) ||
      !roomForRows(await workerRoomNow(task))
    ) {
      return undefined;
    }
    const owed = rowsOwed({ grid, report, evidence, request: task.request });
    if (owed.length === 0) return undefined;
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    return [
      prompts.text("note/research.rows-owed").text,
      ...owed.map(
        (at) => prompts.text("note/research.row-owed", { number: at + 1 }).text
      ),
    ].join("\n");
  } catch (cause) {
    logFailure("research rows owed", cause);
    return undefined;
  }
}

/**
 * A research worker every page of which turned the reader away, with steps left, is sent back once
 * to read the same question elsewhere (decision DDD8): the founder's deep dive had a worker hand
 * back with nothing read and eight of its sixteen steps unused. Once only, and only with room to
 * search, read and hand back, so it is never wedged. Undefined for any other hand-back.
 */
async function readElsewhereNote(worker: TaskWorkerIdentity) {
  if (worker.kind !== "research") return undefined;
  try {
    const task = await readTask(db, worker.taskId);
    if (task === undefined || !roomToReadElsewhere(await workerRoomNow(task)))
      return undefined;
    const evidence = await evidenceOfTask(db, worker.taskId);
    if (
      evidence.some(({ id }) => id === handBackAskedIds.elsewhere) ||
      !turnedAwayEverywhere(evidence)
    ) {
      return undefined;
    }
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    return prompts.text("note/research.read-elsewhere").text;
  } catch (cause) {
    logFailure("research read elsewhere", cause);
    return undefined;
  }
}

/**
 * A research worker's claims with the tag it put in front of its own claim taken off, on the
 * decision layer's clear yes through the screen (decision DDD4, `tagReading`): "Decision input
 * (inference): ..." reached the founder word for word. A tag that says the claim is the worker's
 * own judgement is said as ours ("My read: ..."), never dropped to leave a bare fact. Each claim keeps its place and its evidence,
 * so every row and reason that rests on it still does; a reading that fails keeps every claim as
 * written. Never throws.
 */
async function withoutClaimTags<T extends Pick<WorkerReport, "claims">>(
  worker: TaskWorkerIdentity,
  report: T
): Promise<T> {
  if (worker.kind !== "research") return report;
  try {
    const task = await readTask(db, worker.taskId);
    if (task === undefined) return report;
    const tagged = await tagReading(task, report.claims);
    if (tagged.size === 0) return report;
    const { plane } = await productionComposition.source.effective();
    return {
      ...report,
      claims: withTagsOff(report.claims, tagged, plane.copy.tasks.claimOwnRead),
    };
  } catch (cause) {
    logFailure("claim labels", cause);
    return report;
  }
}

async function handBack(
  input: z.infer<typeof codeHandBackSchema> &
    Partial<z.infer<typeof workerReportSchema>>,
  context: Parameters<typeof keepPhotoOfPage>[0]
) {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return { received: false };
  const owed = await owedBeforeFinish(context, worker, {
    claims: input.claims,
    compared: input.compared,
    pick: input.pick,
    ranking: input.ranking,
    parts: input.parts,
  });
  // A pick's note the registry cannot word takes the hand-back as it is (STY24).
  const owedNote =
    owed === undefined
      ? undefined
      : owed === "pick"
        ? await pickOwedNote(worker)
        : sentBackNotes[owed];
  if (owed && owedNote !== undefined) {
    await recordEvidence(context, {
      kind: "tool_result",
      source: "finish_task",
      id: handBackAskedIds[owed === "card_more" ? "card" : owed],
      text: `The hand-back was sent back once for the ${owed === "card" || owed === "card_more" ? "card of picks" : owed === "options" ? "card of the options it compared" : owed === "pick" ? "pick they asked for" : owed === "wider" ? "card's width" : "store's photo"}.`,
    });
    return { received: false, note: owedNote };
  }
  // A research worker turned away everywhere reads the same question elsewhere, asked once (DDD8).
  const elsewhere = await readElsewhereNote(worker);
  if (elsewhere !== undefined) {
    await recordEvidence(context, {
      kind: "tool_result",
      source: "finish_task",
      id: handBackAskedIds.elsewhere,
      text: "The hand-back was sent back once to read the same question elsewhere.",
    });
    return { received: false, note: elsewhere };
  }
  // An option's worker hands back a row for each item it found, asked once (SXSY2-14).
  const rowsNote = await rowsOwedNote(worker, {
    claims: input.claims,
    could_not_check: input.could_not_check,
    grid: input.grid,
  });
  if (rowsNote !== undefined) {
    await recordEvidence(context, {
      kind: "tool_result",
      source: "finish_task",
      id: handBackAskedIds.rows,
      text: "The hand-back was sent back once for the comparison's rows.",
    });
    return { received: false, note: rowsNote };
  }
  // A code job's hand-back is its run's reply as our code settled it, whatever the relay passed:
  // its own copy, retyped on a retry, went to the judge in place of the reply (RPL31). Only where no
  // record could be kept is the copy taken. What it still owes sends it back (QC2, RPL30).
  const settledRun =
    worker.kind === codeKind
      ? await settledReplyOf(db, worker.taskId)
      : undefined;
  const codeNote = await codeOwedNote(context, settledRun);
  if (codeNote !== undefined) return { received: false, note: codeNote };
  const { reply, ...given } = input;
  const report =
    worker.kind === codeKind
      ? (settledRun ?? (reply === "as_settled" ? undefined : given))
      : given;
  if (!report) return { received: false, note: asSettledMissing };
  // A code job's numbers stand only where our own recompute confirmed a figure equal to them
  // (decisions HX20, CJ2): the relay hands back the code agent's claims, as copied or as settled,
  // and code holds any that a confirmed figure does not back, and counts each by why.
  const held =
    worker.kind === codeKind
      ? holdUnconfirmedFigures(report, await evidenceOfTask(db, worker.taskId))
      : undefined;
  if (held) noteFigureHolds(worker.market, held.reasons);
  const settled = held?.report ?? report;
  // Each row of their records it names is said by our code's own line for it, a claim citing the
  // read it came from, so the judge stands it as written (OWN2, OWN3, OWN4).
  const lined =
    worker.kind === codeKind
      ? settled
      : withRecordClaims(
          settled,
          await evidenceOfTask(db, worker.taskId).catch(() => [])
        );
  // A tag a worker put in front of its own claim never reaches the person (DDD4).
  const told = await withoutClaimTags(worker, lined);
  // A try that another has taken over from writes nothing, and is counted (OR-RESUME-RECORDS, PJ7).
  const saved = await saveTaskReport(db, {
    taskId: worker.taskId,
    attempt: worker.attempt,
    report: told,
  });
  if (!saved) noteFenced(worker);
  return { received: true };
}

const handBackEnds = ({ received }: { readonly received: boolean }) => received;

/**
 * `finish_task`'s words, from its seed (`config/prompts/tool/finish-task.md`, decision SXSY2-11):
 * its description, the text of `grid`, an option's rows (SXSY2-7), and the text of a part's
 * `advice`, a suggestion of the worker's own (SXS2-P2-6). The rest of its parameters' texts stay
 * with the report's schema in `core/orchestration/report.ts`.
 */
const finishWords = toolWords("tool/finish-task");

const finishTask = registeredTool("tool/finish-task", {
  inputSchema: workerReportSchema.extend({
    grid: workerReportSchema.shape.grid.describe(finishWords.parameter("grid")),
    // A ranked answer, said as ours, each figure and name held to what stood (OWN4).
    ranking: reportRankingWith((schema, path) =>
      schema.describe(finishWords.parameter(path))
    ).describe(finishWords.parameter("ranking")),
    // Rows of their records handed back as found, each said by our code's line (OWN2).
    rows: workerReportSchema.shape.rows.describe(finishWords.parameter("rows")),
    parts: reportPartsOf(
      reportPartSchema.extend({
        advice: reportPartSchema.shape.advice.describe(
          finishWords.parameter("parts.advice")
        ),
        // A suggestion's fuller answer, for the document, and the claims a part rests on, none
        // needed for a suggestion (OWN46, OWN47).
        detail: reportPartSchema.shape.detail.describe(
          finishWords.parameter("parts.detail")
        ),
        rests_on: reportPartSchema.shape.rests_on.describe(
          finishWords.parameter("parts.rests_on")
        ),
      })
    ),
    // What it wrote for them, apart from its findings, each line held by code (RSA107).
    written: z
      .array(
        reportWrittenSchema.extend({
          asked: reportWrittenSchema.shape.asked.describe(
            finishWords.parameter("written.asked")
          ),
          text: reportWrittenSchema.shape.text.describe(
            finishWords.parameter("written.text")
          ),
          rests_on: reportWrittenSchema.shape.rests_on.describe(
            finishWords.parameter("written.rests_on")
          ),
        })
      )
      .min(1)
      .max(3)
      .optional()
      .describe(finishWords.parameter("written")),
    // A plan of ours, said as ours once, each sentence and step held by code (OWN46).
    plan: reportPlanSchema
      .extend({
        recommendation: reportPlanSchema.shape.recommendation.describe(
          finishWords.parameter("plan.recommendation")
        ),
        steps: reportPlanSchema.shape.steps.describe(
          finishWords.parameter("plan.steps")
        ),
      })
      .optional()
      .describe(finishWords.parameter("plan")),
  }),
  endsTurn: handBackEnds,
  execute: handBack,
});

const finishCodeTask = defineTool({
  description:
    'Hand back run_code\'s reply. Pass reply: "as_settled" and nothing else: our code hands back its claims, could_not_check and question exactly as run_code returned them. This ends your work.',
  inputSchema: codeHandBackSchema,
  endsTurn: handBackEnds,
  execute: handBack,
});

const steeringTools = {
  adjust_task: adjustTaskTool,
  cancel_task: cancelTaskTool,
  answer_task: answerTaskTool,
};

const workerTools = { finish_task: finishTask };
const codeWorkerTools = { finish_task: finishCodeTask };

/**
 * A change or a stop needs a job to change or stop, so with none open only starting one rides on
 * the request; with none open but a second look of ours still live, only the stop rides beside it,
 * so their "stop" reaches the look (SLK20). Read once a turn: every tool on a call costs it time
 * (decision IC2).
 */
export default defineDynamic(async (context) => {
  const worker = taskWorkerIdentity(context.session.auth);
  if (worker) return worker.kind === codeKind ? codeWorkerTools : workerTools;
  const turn = turnAttributes(context.session.auth);
  if (!turn) return null;
  const [open, looking, code] = await Promise.all([
    context.memo(["open-tasks", context.turn?.id ?? null], () =>
      holdsOrUnknown(
        async () =>
          (
            await openTasksOfConversation(db, turn.conversationId, {
              shown: true,
            })
          ).length > 0
      )
    ),
    context.memo(["live-second-look", context.turn?.id ?? null], () =>
      holdsOrUnknown(async () => hasLiveSecondLook(db, turn.conversationId))
    ),
    // Code is offered only where it runs, so a market without it keeps start_task as it was.
    context.memo(["code-here", context.turn?.id ?? null], () =>
      codeHere(context.session.auth)
    ),
  ]);
  const start = {
    start_task:
      code === "runs"
        ? startCodeTask
        : code === "held"
          ? startHeldTask
          : startTask,
  };
  return resolveModeTools(context, {
    interactive: open
      ? { ...start, ...steeringTools }
      : looking
        ? { ...start, cancel_task: cancelTaskTool }
        : start,
  });
});
