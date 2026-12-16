/**
 * Two asks in one message are two errands (decision ER7), and each answers only its own. What they
 * asked stays their whole words on each, because the gates read those (RC3), so a worker and the
 * words of its result are told which part is theirs: the LLC errand of "plan a Tokyo trip, and find
 * the cheapest US LLC" says nothing about Tokyo, which they may have stopped (acceptance test 5).
 */
import {
  framedFromRecord,
  framedJoined,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { joinRegistered } from "@core/control-plane/registry/join";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { db } from "@db";
import {
  errandOfSource,
  planKindsOfJob,
  stepsOfErrands,
} from "@db/services/errands";
import { siblingRootsOf } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";

type TaskWhere = Pick<
  TaskRow,
  "conversationId" | "originTurnKey" | "rootId" | "label"
>;

async function siblingsOf(task: TaskWhere) {
  const rows = await siblingRootsOf(db, task).catch((cause: unknown) => {
    logFailure("errand siblings", cause);
    return [];
  });
  return rows.map(({ label }) => label);
}

/**
 * The siblings that were already under way when this one began: their workers started before this
 * errand existed, so they hear of it now, at their next step, in a seed's words with this errand's
 * label (registry batch 7, PRG221). Never throws.
 */
export async function tellSiblingsOf(
  prompts: RegistryView,
  task: TaskWhere,
  steer: (siblingRootId: string, message: RegisteredText) => Promise<void>
) {
  const rows = await siblingRootsOf(db, task).catch((cause: unknown) => {
    logFailure("errand siblings", cause);
    return [];
  });
  // This errand's label, as its row keeps it: the record's words (registry batch 7b, PRG243).
  const label = framedFromRecord(task.label);
  await Promise.all(
    rows.map((row) =>
      steer(row.id, siblingBegan(prompts, label)).catch((cause: unknown) => {
        logFailure("errand siblings", cause);
      })
    )
  );
}

/** What a running worker is told of a sibling that began after it, by that one's label. */
export function siblingBegan(
  prompts: RegistryView,
  label: FramedWords<"record">
) {
  return prompts.text("message/job.sibling-began", { label });
}

/** What a worker is told of the rest of its message, by its siblings' labels, as their rows keep them. */
export function siblingsNote(
  prompts: RegistryView,
  others: readonly [FramedWords<"record">, ...FramedWords<"record">[]]
) {
  return prompts.text("message/job.siblings", {
    others: framedJoined(others, "; "),
  });
}

/**
 * What a part of one plan is told (decision SXS2-P3b-1): the plan's other parts, by their labels,
 * are worked on beside it and answered with it, once, so it does only its own. A seed's words, the
 * other parts' labels as its errand's steps keep them, the record's words, read here (PRG243,
 * PRG297). Undefined for a worker that is no plan's part, or where the plan cannot be read: it is
 * told as any part is.
 */
async function planPartNoteOf(
  prompts: RegistryView,
  task: TaskWhere & Pick<TaskRow, "id" | "parentId">
) {
  if (task.parentId === null) return undefined;
  const kinds = await planKindsOfJob(db, task.rootId);
  if (kinds === undefined) return undefined;
  const errand = await errandOfSource(db, {
    kind: "job",
    sourceId: task.rootId,
  });
  const steps =
    errand === undefined ? [] : await stepsOfErrands(db, [errand.id]);
  const [first, ...rest] = steps
    .filter((step) => step.taskId !== task.id)
    .map((step) => framedFromRecord(step.label));
  if (first === undefined) return undefined;
  return prompts.text("message/job.plan-part", {
    others: framedJoined([first, ...rest], "; "),
  });
}

/**
 * What a worker is told when its message asked for more than its job: a seed's words with its
 * siblings' labels (registry batch 7, PRG221), after what a part of one plan is told
 * (SXS2-P3b-1), a blank line apart.
 */
export async function siblingsNoteOf(
  prompts: RegistryView,
  task: TaskWhere & Pick<TaskRow, "id" | "parentId">
): Promise<RegisteredText | undefined> {
  const plan = await planPartNoteOf(prompts, task).catch((cause: unknown) => {
    logFailure("errand siblings", cause);
    return undefined;
  });
  // The siblings' labels as their rows keep them: the record's words, read here (PRG243).
  const [first, ...rest] = (await siblingsOf(task)).map((label) =>
    framedFromRecord(label)
  );
  if (first === undefined) return plan;
  const siblings = siblingsNote(prompts, [first, ...rest]);
  return plan === undefined
    ? siblings
    : joinRegistered([plan, siblings], "\n\n");
}

/** What the words of a result are written against: their ask, and which part of it this is. */
export async function requestForAnswer(
  task: TaskWhere & Pick<TaskRow, "request">
) {
  const others = await siblingsOf(task);
  if (others.length === 0) return task.request;
  return `${task.request}\n(This answer is only for ${task.label}. ${others.join("; ")} ${others.length === 1 ? "is" : "are"} answered on ${others.length === 1 ? "its" : "their"} own: say nothing about ${others.length === 1 ? "it" : "them"} here.)`;
}
