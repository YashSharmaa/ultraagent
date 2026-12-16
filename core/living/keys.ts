/**
 * What a button under our own message says when it comes back (decision LM9). A callback carries at
 * most 62 bytes of ours (`buttonLimits.callbackBytes`), so it names work by short handles and never
 * by words: `t:<task>:<ask>:<option>` answers one job's question, `t:<task>:stop` and `t:<task>:left`
 * stop a job or ask what it has left, and `o:<pick>` takes a pick from the offer on the very message
 * that was tapped. A tap is input, never proof: whoever reads one checks the task is theirs, open,
 * and still asking that question. Pure.
 */
import { shortTaskId } from "../orchestration/task";
import type { ButtonRows } from "../ports/channel";

/** Eight characters of a task's id, as a person and a model see it. */
const taskHandle = /^[0-9a-f-]{8}$/u;
/** A short tag of an interaction's id, so a tap on an old question never answers a new one. */
const askHandle = /^[0-9a-z]{1,8}$/u;

/**
 * A 32-bit FNV-1a of the interaction id, in base 36. Two open questions of one job never share a
 * tag in practice, and a stale tap whose tag happens to match still has to be the question the job
 * is waiting on, by its kind and its options.
 */
export function askTag(interactionId: string) {
  let hash = 0x81_1c_9d_c5;
  for (const unit of new TextEncoder().encode(interactionId)) {
    hash ^= unit;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(36);
}

/** An answer to a job's question: yes, no, or the option at this place in its list. */
export type AnswerOption = "y" | "n" | number;

export type WorkKey =
  | {
      readonly kind: "answer";
      readonly task: string;
      readonly ask: string;
      readonly option: AnswerOption;
    }
  | { readonly kind: "stop"; readonly task: string }
  | { readonly kind: "left"; readonly task: string };

export function answerKey(
  taskId: string,
  interactionId: string,
  option: AnswerOption
) {
  return `t:${shortTaskId(taskId)}:${askTag(interactionId)}:${String(option)}`;
}

export function stopKey(taskId: string) {
  return `t:${shortTaskId(taskId)}:stop`;
}

export function leftKey(taskId: string) {
  return `t:${shortTaskId(taskId)}:left`;
}

/** A key read back, or nothing when it is not one of ours. */
export function readWorkKey(value: string): WorkKey | undefined {
  const parts = value.split(":");
  if (parts[0] !== "t") return undefined;
  const [, task, second, third] = parts;
  if (task === undefined || !taskHandle.test(task)) return undefined;
  if (parts.length === 3) {
    if (second === "stop") return { kind: "stop", task };
    if (second === "left") return { kind: "left", task };
    return undefined;
  }
  if (
    parts.length !== 4 ||
    second === undefined ||
    !askHandle.test(second) ||
    third === undefined
  ) {
    return undefined;
  }
  if (third === "y" || third === "n") {
    return { kind: "answer", task, ask: second, option: third };
  }
  if (!/^(?:0|[1-9]\d?)$/u.test(third)) return undefined;
  return { kind: "answer", task, ask: second, option: Number(third) };
}

/** The most picks an offer can hold, as a card holds at most six. */
const mostPicks = 6;

/** A tap that takes this pick from the offer on the message it is under (LM10). */
export function offerKey(pick: number) {
  return `o:${String(pick)}`;
}

export function readOfferKey(value: string): number | undefined {
  const match = /^o:([1-9])$/u.exec(value);
  const pick = match?.[1] === undefined ? undefined : Number(match[1]);
  return pick !== undefined && pick <= mostPicks ? pick : undefined;
}

/**
 * The buttons under an offer of picks (LM10): the pick a plain yes takes first, on its own row, then
 * each other pick by its number. A tap says what its button says ("Take #1", "#2"), which the offer
 * reads in code as it reads the same words typed. `label` is the copy for the first ("Take #{{number}}").
 */
export function offerPickButtons(input: {
  readonly picks: readonly number[];
  readonly pick: number;
  readonly label: string;
}): ButtonRows {
  const others = input.picks
    .filter(
      (number) => number !== input.pick && number >= 1 && number <= mostPicks
    )
    .slice(0, 5)
    .map((number) => ({
      kind: "callback" as const,
      label: `#${String(number)}`,
      value: offerKey(number),
    }));
  const first = {
    kind: "callback" as const,
    label: input.label.replaceAll("{{number}}", String(input.pick)),
    value: offerKey(input.pick),
  };
  return others.length === 0 ? [[first]] : [[first], others];
}
