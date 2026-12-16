/**
 * A turn that has put a question to the person starts nothing irreversible until they have answered
 * it (LPA4, the founder's erase of 2026-11-21). A model that asks "only your reminders, or
 * everything?" and calls the erase in the same step has chosen before hearing them.
 *
 * Read by structure, never by what was asked: a call to the framework's question tool, a question
 * the session opened, or words of the model's that reached them in the same turn carrying a
 * question mark. Each is noted as it happens, from the framework's own events, which a turn waits
 * on before it goes on, so it is here before the call's approval is decided. The root agent's
 * approval policy then refuses an irreversible call with a note to wait; anything the person sends
 * starts a turn of its own, and a question they answered stands no longer.
 *
 * Kept in this process only: a turn's steps run where its events do. What is lost on a restart is a
 * refusal, never a run: the call goes on to its own approval, which always asks.
 */
import type { ApprovalContext } from "eve/tools/approval";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { turnAttributes } from "./attributes";

/** The framework's own question tool, which this agent offers by that name. */
const questionTool = "ask_question";

/**
 * A question mark in any script that has its own. The Latin one counts where it closes a sentence:
 * at the end, or before a space or a closing mark, so the one inside a link's address is not one.
 */
const questionMark = /[?;](?=$|[\s"'”’)\]*_])|[？؟՞፧⁇-⁉﹖]/u;

/**
 * Whether words put a question to them, read as LPA4 reads them: a line before a tool that asks is
 * kept as the turn's one message where one reply holds (ONR3), since dropping it would hide the
 * very question that holds back what cannot be undone.
 */
export function wordsAsk(text: string) {
  return questionMark.test(text);
}

interface TurnAsked {
  /** The model steps (the framework's runs) that put a question to them. */
  readonly runs: Set<string>;
  /** Questions the session opened in this turn that have no answer yet. */
  readonly open: Set<string>;
  /** Whether words of the model's that reached them in this turn asked them something. */
  inWords: boolean;
}

/** At most this many turns are remembered, oldest out first: a turn lasts minutes, not hours. */
const turnsKept = 500;
const asked = new Map<string, TurnAsked>();
/** Each call's step, as it was requested. */
const callRuns = new Map<string, string>();
const callsKept = 5000;

function turnOf(turnKey: string): TurnAsked {
  const known = asked.get(turnKey);
  if (known) return known;
  const fresh: TurnAsked = { runs: new Set(), open: new Set(), inWords: false };
  asked.set(turnKey, fresh);
  if (asked.size > turnsKept) {
    const oldest = asked.keys().next().value;
    if (oldest !== undefined) asked.delete(oldest);
  }
  return fresh;
}

/** Each call of the question tool, by its call, so one that put no question can be told apart. */
const questionCalls = new Set<string>();

/** A call the model made, in the step it made it. */
export function noteCallAsked(input: {
  readonly turnKey: string;
  readonly callId: string;
  readonly toolName: string;
  readonly runId: string | undefined;
}) {
  if (input.runId === undefined) return;
  callRuns.set(input.callId, input.runId);
  if (callRuns.size > callsKept) {
    const oldest = callRuns.keys().next().value;
    if (oldest !== undefined) {
      callRuns.delete(oldest);
      questionCalls.delete(oldest);
    }
  }
  if (input.toolName === questionTool) {
    questionCalls.add(input.callId);
    turnOf(input.turnKey).runs.add(input.runId);
  }
}

/**
 * A call of the question tool that put no question to them: it went ahead with its own recommended
 * choice (C3, `recommended.ts`). Its step asked nothing, unless another call of the same step put a
 * question, so it holds back nothing irreversible on its account.
 */
export function noteQuestionNotPut(turnKey: string, callId: string) {
  const run = callRuns.get(callId);
  questionCalls.delete(callId);
  const turn = asked.get(turnKey);
  if (run === undefined || !turn) return;
  const another = [...questionCalls].some(
    (other) => callRuns.get(other) === run
  );
  if (!another) turn.runs.delete(run);
}

/** Words of the model's that went to them in this turn, before or between its calls. */
export function noteWordsSaid(input: {
  readonly turnKey: string;
  readonly runId: string | undefined;
  readonly text: string;
}) {
  if (!questionMark.test(input.text)) return;
  const turn = turnOf(input.turnKey);
  turn.inWords = true;
  if (input.runId !== undefined) turn.runs.add(input.runId);
}

/** A question the session put to them, open until it settles. */
export function noteQuestionOpened(turnKey: string, interactionId: string) {
  turnOf(turnKey).open.add(interactionId);
}

/** An answer of theirs closes it. Withdrawn, interrupted or run out, it was never answered. */
export function noteQuestionSettled(
  turnKey: string,
  interactionId: string,
  outcome: string
) {
  const turn = asked.get(turnKey);
  if (!turn || !answeredOutcomes.has(outcome)) return;
  turn.open.delete(interactionId);
}

const answeredOutcomes: ReadonlySet<string> = new Set(["accepted", "declined"]);

/** The turn is over: what it asked goes with it. */
export function forgetTurnAsked(turnKey: string) {
  asked.delete(turnKey);
}

/** Whether this call waits on an answer the person has not given (LPA4). */
function waitsOnTheirAnswer(turnKey: string, callId: string) {
  const turn = asked.get(turnKey);
  if (!turn) return false;
  const run = callRuns.get(callId);
  return (
    (run !== undefined && turn.runs.has(run)) ||
    turn.open.size > 0 ||
    turn.inWords
  );
}

const waitRefusal = {
  type: "denied",
  reason:
    "You asked them a question in this turn, so this did not run. Wait for their answer, then do what it says.",
} as const;

/**
 * The root agent's approval policy for it: an irreversible call in a turn that asked and has not
 * heard back is refused. It can only add a refusal, never lift a gate.
 */
export function askedFirst(
  context: Pick<ApprovalContext, "session" | "toolName" | "callId">
) {
  if (context.session.parent) return undefined;
  if (
    toolEntryOf(controlPlane, context.toolName)?.effectClass !== "irreversible"
  ) {
    return undefined;
  }
  const turn = turnAttributes(context.session.auth);
  if (!turn) return undefined;
  return waitsOnTheirAnswer(turn.turnKey, context.callId)
    ? waitRefusal
    : undefined;
}
