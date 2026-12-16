/**
 * Which earlier code job a job continues, as our code wrote it on the job's assignment and nobody
 * else could (HX40, AD10): `start_task` takes any such mark out of the words a model wrote, then
 * adds its own after them, with the earlier job's id once it has checked that job is theirs, in this
 * conversation, and a code job. The machine's project starts from what that job left (HX-D).
 */
const markPattern = /\[continues ([0-9a-f-]{36})\]/giu;

/** The words a model wrote, with any mark that only our code may write taken out. */
export function withoutContinuesMark(text: string) {
  return text.replaceAll(markPattern, "");
}

/** Our mark for an earlier job, written once after the assignment. */
export function continuesMark(taskId: string) {
  return `[continues ${taskId}]`;
}

/** The earlier job a job's assignment says it continues, as our code marked it, or none. */
export function continuedTaskOf(assignment: string) {
  const marks = [...assignment.matchAll(markPattern)];
  return marks.length === 1 ? marks[0]?.[1] : undefined;
}
