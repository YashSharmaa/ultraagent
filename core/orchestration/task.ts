/**
 * What a background task is, pure. A task is work that outlives the message that asked for it: it
 * runs in a session of its own, so the conversation stays free, and its record here is what every
 * replica goes by. See docs/architecture.md section 6.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { z } from "zod";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { yesFrom } from "../turn/chance";

export const taskStatuses = [
  "queued",
  "running",
  "waiting_approval",
  "judging",
  "done",
  "failed",
  "cancelled",
] as const;
const taskStatusSchema = z.enum(taskStatuses);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** Still somebody's business: it can be listed, cancelled, and it holds a place in the caps. */
export const openTaskStatuses = [
  "queued",
  "running",
  "waiting_approval",
  "judging",
] as const satisfies readonly TaskStatus[];

const open: ReadonlySet<TaskStatus> = new Set(openTaskStatuses);

export function isOpenTask(status: TaskStatus) {
  return open.has(status);
}

/**
 * Every move a task can make. Only a task that has not started or that is being tried again can
 * go back to the queue, and nothing leaves an end, so each task has exactly one terminal event.
 */
const moves: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  queued: ["running", "failed", "cancelled"],
  running: ["queued", "waiting_approval", "judging", "failed", "cancelled"],
  waiting_approval: ["running", "failed", "cancelled"],
  judging: ["running", "done", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
};

export function mayMove(from: TaskStatus, to: TaskStatus) {
  return moves[from].includes(to);
}

/** The statuses a task can reach `to` from, for an update that has to hold under a race. */
export function statusesThatMayMoveTo(to: TaskStatus): readonly TaskStatus[] {
  return taskStatuses.filter((from) => moves[from].includes(to));
}

/**
 * Why a task stopped short of a result. A closed list, because it goes on the ledger and the trace,
 * and it is the only thing either of them ever says about what happened.
 */
export const taskStopReasons = [
  "asked",
  "stopped",
  "erased",
  "crisis",
  "age",
  "deadline",
  "steps",
  "budget",
  "worker_died",
  "worker_failed",
  "unavailable",
  "no_answer",
  "no_report",
  // A code job on a session the content screen found an attack in: no code ran, and none would on
  // a retry, so it is never offered again (GU2, WGD6; the acceptance run's S18).
  "screen_hold",
  // A tool of the same turn already answered what the job was started for, so it ends before its
  // first step, with no card, line or answer of its own (OJ-1; the replay's S03 and S04).
  "answered_in_turn",
  // A code job whose work needed the network, which its machine never has: nothing it found or
  // made stood without it, and a retry would meet the same machine, so it is never offered again
  // (PPR6; the live run of 7 December, "The retry failed at DNS resolution").
  "no_network",
  // A code job whose work needed the web, handed once to a research job that has it (ONP5): the
  // person hears that job's result, and nothing of this one's end, and it is never offered again.
  "handed_on",
] as const;
const taskStopReasonSchema = z.enum(taskStopReasons);
export type TaskStopReason = z.infer<typeof taskStopReasonSchema>;

/**
 * How every job ended, on its `job.background` span (BW24): the row's own stop reason, or
 * `finished` for a job that came to its result, or `unrecorded` for an ending that left none, which
 * should never be counted.
 */
export const jobEndings = [
  ...taskStopReasons,
  "finished",
  "unrecorded",
] as const;

/** The code a job's ending is filed under, from its row's status and stop reason alone. */
export function jobEndingOf(task: {
  readonly status: string;
  readonly stopReason: string | null;
}): (typeof jobEndings)[number] {
  const listed = jobEndings.find((ending) => ending === task.stopReason);
  if (listed !== undefined) return listed;
  return task.status === "done" ? "finished" : "unrecorded";
}

/**
 * A worker's address for the framework, which says nothing about who it works for. A try has one of
 * its own, so starting again does not wait on whatever is left of the last.
 */
export function taskAddress(taskId: string, attempt: number) {
  return `task-run:${taskId}:${String(attempt)}`;
}

/** What a task is called to a model and a person alike. The start of its id is plenty. */
export function shortTaskId(taskId: string) {
  return taskId.slice(0, 8);
}

/**
 * The coordinator's tools whose result is itself an answer over the turn's own file or figures: a
 * bill checked, a bill split, a document or a page made (OJ-1). A job started beside one of them on
 * the same turn is asked whether that result already answers it, and ends if it does. A structural
 * list of our own tools by name, never a reading of anyone's words.
 */
export const answeringTools: ReadonlySet<string> = new Set([
  "check_bill",
  "split_bill",
  "make_document",
  "make_page",
]);

const answeredBesideId = "tool_already_answers_job";
const answeredBesideFrom = 0.7;

/**
 * Asked once, where a tool of the same turn answered over the turn's file and a job was started
 * beside it (OJ-1): whether the tool's result already covers what the person asked, so the job would
 * only redo or re-check it (AR4: a second code job after a complete answer and its file posted a
 * softer, contradicting one). A job for a part the tool could not cover, such as pages on the web,
 * is a clear no.
 */
export function answeredBesideQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(answeredBesideArtifact));
}

/** Its seed (decision PRG70). */
export const answeredBesideArtifact = "question/task.answered-beside";

/** A clear yes only (QQ1): refused, late, failed or unsure lets the job run as before. */
export function answeredBeside(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, answeredBesideId, answeredBesideFrom);
}

/** Stable per question set, never per person (`DecideRequest.promptCacheKey`). */
export const answeredBesideCacheKey = "answered-beside-v2";

/** Words too common to say which message a job answers. */
const commonWords: ReadonlySet<string> = new Set([
  "the",
  "and",
  "you",
  "your",
  "for",
  "what",
  "did",
  "are",
  "can",
  "this",
  "that",
  "with",
  "now",
  "yet",
  "just",
  "checking",
  "looking",
  "into",
]);

/** A word as it is compared: lower case, and its first five letters where it has more. */
function stemsOf(text: string): ReadonlySet<string> {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((word) => word.length >= 3 && !commonWords.has(word))
      .map((word) => word.slice(0, 5))
  );
}

/**
 * Which message of a burst of several a job answers, when the model did not say (S10): the one,
 * counting from 0, that shares the most words with the job's own label and first line. None where
 * the burst is one message, none shares a word, or two share the most, so the turn's own message
 * stands, as before. Only where a result is quoted, never what it may do.
 */
export function messageAskingFor(
  bodies: readonly string[],
  words: readonly string[]
): number | undefined {
  if (bodies.length < 2) return undefined;
  const wanted = stemsOf(words.join(" "));
  const shared = bodies.map(
    (body) => [...stemsOf(body)].filter((stem) => wanted.has(stem)).length
  );
  const most = Math.max(...shared);
  if (most === 0 || shared.filter((count) => count === most).length > 1) {
    return undefined;
  }
  return shared.indexOf(most);
}

/** One message of a burst, as a job's record reads it (SXS2-P1-1). */
interface BurstMessage {
  /** Their own typed and heard words, every chat command line taken out. */
  readonly words: string;
  readonly hasFiles: boolean;
  /**
   * Claimed by the turn the job is started or changed in, so one of the messages `burstNote`
   * numbered for that turn; a message of an open turn it folded in is not (SXS2-P1-10).
   */
  readonly thisTurn: boolean;
  /**
   * Already a message the job answers, or one of the turn it started in: never one a change to it
   * brings (SXS2-P1-13). Left out, none is.
   */
  readonly ofTheJob?: boolean | undefined;
}

/**
 * Which messages of a burst a job answers, by place from 0 in the order they came, as code fixes
 * them when it starts or is changed (SXS2-P1-1): the one the coordinator named; else the burst's one
 * message of theirs with words; else the one that shares the most of the job's label's and first
 * line's words (SJ6); else every one of them, so nothing it makes names one of them alone. Each
 * message of the burst that is only a file joins them, since a file sent with an ask is what it asks
 * about and has no words to be quoted (SXS2-P1-12; on the acceptance run, 39's purchase order, then
 * the question). A message that is only a chat command, a code button's "/start", is no part of an
 * ask (SXS1-2), and is never one of them; nor, for a change, a message the job already answers.
 *
 * The number counts what `burstNote` listed (SXS2-P1-10): the turn's own messages, from 1, and only
 * where it listed them, two or more. A thread mark counts the same (`[[to:n]]`). On a turn of one
 * message no list was shown, so a number there names none, and code goes on as if unnamed; so does
 * a number past the list, or one at a message that is no ask.
 */
export function ownMessagesOf(
  burst: readonly BurstMessage[],
  input: {
    readonly aboutMessage?: number | undefined;
    readonly label: string;
    readonly firstLine?: string | undefined;
  }
): readonly number[] {
  const asks = burst.flatMap((message, at) =>
    message.ofTheJob !== true &&
    (message.words.trim() !== "" || message.hasFiles)
      ? [at]
      : []
  );
  const worded = asks.filter(
    (place) => (burst[place]?.words.trim() ?? "") !== ""
  );
  const filesOnly = asks.filter((place) => !worded.includes(place));
  const listed = burst.flatMap((message, at) => (message.thisTurn ? [at] : []));
  const named =
    input.aboutMessage === undefined || listed.length < 2
      ? undefined
      : listed[input.aboutMessage - 1];
  const picked = (): readonly number[] => {
    if (named !== undefined && asks.includes(named)) return [named];
    if (worded.length <= 1) return worded;
    const at = messageAskingFor(
      worded.map((place) => burst[place]?.words ?? ""),
      [input.label, input.firstLine ?? ""]
    );
    const one = at === undefined ? undefined : worded[at];
    return one === undefined ? worded : [one];
  };
  return [...new Set([...picked(), ...filesOnly])].toSorted(
    (left, right) => left - right
  );
}
