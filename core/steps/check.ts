/**
 * The step checker's two uses (STC1, STC4, STC5).
 *
 * - `scoreRun`, offline: every step of a recorded run of ours read against the task, the code's
 *   flags first and then one typed question per step, so a report can name the weakest steps.
 * - `checkBeforeStep`, online: before a costly step, the same reading of the step not yet taken.
 *   It proceeds only on a positive reading with no flag; anything else asks the person, and a
 *   reading that says the step is wrong stops it. No answer in time asks (fail closed).
 *
 * Neither trains anything. A run is read and scored, and what is kept is codes and numbers.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { Ctl } from "../ports/common";
import type { DecideAnswer, DecideQuestion, LlmPort } from "../ports/llm";
import {
  nextStepInput,
  nextStepQuestion,
  stepCacheKey,
  stepEffectInput,
  stepEffectQuestion,
} from "./questions";
import { flagsAt, flagsThatConvict } from "./rules";
import type { StepFlag } from "./rules";
import { isCostly, scoredIndexes } from "./run";
import type { Step, StepRun } from "./run";

/** The thresholds, owned by `config/settings.ts` (step checker); these are the defaults it starts from. */
export interface StepCheckPolicy {
  /** Offline, a step whose chance of being wrong is at least this is named bad. */
  readonly badFrom: number;
  /** Online, the step goes ahead only when the reading says proceed at least this surely. */
  readonly proceedFrom: number;
  /** Online, a reading of wrong at least this sure stops the step instead of asking. */
  readonly stopFrom: number;
  /** Online, the most the check may take before it gives up and asks. */
  readonly deadlineMs: number;
  /** Offline, how many steps are read at once. */
  readonly atOnce: number;
}

export const defaultStepCheckPolicy: StepCheckPolicy = Object.freeze({
  badFrom: 0.7,
  proceedFrom: 0.7,
  stopFrom: 0.6,
  deadlineMs: 1500,
  atOnce: 4,
});

/**
 * How likely the reading puts one option. Jev says each option's chance; a vendor that says only
 * its pick and how sure it is gives that pick its chance and splits the rest; a bare pick is
 * taken at its word.
 */
export function chanceOf(
  answer: DecideAnswer,
  option: string,
  question: Extract<DecideQuestion, { kind: "choice" }>
) {
  const listed = answer.options?.[option];
  if (listed !== undefined) return listed;
  const picked = answer.value === option;
  if (answer.probability === undefined) return picked ? 1 : 0;
  if (picked) return answer.probability;
  const others = Math.max(1, question.options.length - 1);
  return (1 - answer.probability) / others;
}

interface Usage {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

async function readOne(
  llm: LlmPort,
  ctl: Ctl,
  prompts: RegistryView,
  question: Extract<DecideQuestion, { kind: "choice" }>,
  input: Parameters<LlmPort["decide"]>[0]["input"],
  deadlineMs: number
) {
  const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(deadlineMs)]);
  // The deadline holds whatever the vendor's adapter does with the signal: a check that waits
  // past it has already cost the person the wait (STC4).
  const late = new Promise<never>((_resolve, reject) => {
    const stop = () => {
      reject(new Error("The step check ran out of time."));
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  const asked = llm.decide(
    {
      route: "judge",
      family: "judge",
      input,
      questions: [question],
      oneJudgment: [question],
      promptCacheKey: stepCacheKey(prompts),
      alreadyPaidFor: true,
    },
    { ...ctl, signal }
  );
  // A late answer is dropped, never left to reject unread.
  asked.catch(() => undefined);
  const result = await Promise.race([asked, late]);
  const answer = result.answers.find((one) => one.id === question.id);
  return {
    answer: answer?.refused === true ? undefined : answer,
    model: result.model,
    usage: result.usage,
  };
}

/** One scored step: its flags, the reading's chances, and what that makes it. */
interface StepScore {
  readonly index: number;
  readonly tool?: string | undefined;
  readonly flags: readonly StepFlag[];
  /** The reading's chance the step was wrong; absent when no model was asked or none answered. */
  readonly pWrong?: number | undefined;
  readonly pAdvances?: number | undefined;
  /** A convicting flag counts as certain; otherwise the reading's chance of wrong. */
  readonly weakness: number;
  readonly verdict: "bad" | "ok" | "unread";
}

export interface RunScore {
  readonly id: string;
  readonly steps: readonly StepScore[];
  /** The first step named bad, where errors start to compound (arXiv 2603.29231). */
  readonly firstBad?: number | undefined;
  readonly usage: Usage;
  readonly models: readonly string[];
}

const convicted = (flags: readonly StepFlag[]) =>
  flags.some((flag) => flagsThatConvict.has(flag));

/** The code's reading alone, with no model: what an offline run with no key can say. */
export function scoreByRules(run: StepRun): RunScore {
  const steps = scoredIndexes(run).map((index): StepScore => {
    const step = run.steps[index];
    const flags = flagsAt(run.steps, index);
    const bad = convicted(flags);
    return {
      index,
      tool: step?.kind === "tool" ? step.tool : undefined,
      flags,
      weakness: bad ? 1 : 0,
      verdict: bad ? "bad" : "unread",
    };
  });
  return {
    id: run.id,
    steps,
    firstBad: steps.find((one) => one.verdict === "bad")?.index,
    usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
    models: [],
  };
}

/**
 * Every step of a run, the code first and then the reading. A step the code convicts is not
 * asked about, which saves a call and cannot be talked out of its flag.
 */
export async function scoreRun(input: {
  readonly run: StepRun;
  readonly llm: LlmPort;
  readonly ctl: Ctl;
  /** The registry view the step questions are worded from (decision PRG70). */
  readonly prompts: RegistryView;
  readonly policy?: StepCheckPolicy | undefined;
}): Promise<RunScore> {
  const policy = input.policy ?? defaultStepCheckPolicy;
  const indexes = scoredIndexes(input.run);
  const scores: StepScore[] = [];
  const models = new Set<string>();
  let calls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const one = async (index: number): Promise<StepScore> => {
    const step = input.run.steps[index];
    const flags = flagsAt(input.run.steps, index);
    const tool = step?.kind === "tool" ? step.tool : undefined;
    if (convicted(flags)) {
      return { index, tool, flags, weakness: 1, verdict: "bad" };
    }
    try {
      const question = stepEffectQuestion(input.prompts);
      const read = await readOne(
        input.llm,
        input.ctl,
        input.prompts,
        question,
        stepEffectInput(input.run, index),
        // Offline nothing waits on it, so it gets the judge's own patience.
        Math.max(policy.deadlineMs, 8000)
      );
      calls += 1;
      inputTokens += read.usage.inputTokens;
      outputTokens += read.usage.outputTokens;
      if (read.model !== undefined) models.add(read.model);
      if (read.answer === undefined) {
        return { index, tool, flags, weakness: 0, verdict: "unread" };
      }
      const pWrong = chanceOf(read.answer, "wrong", question);
      const pAdvances = chanceOf(read.answer, "advances", question);
      return {
        index,
        tool,
        flags,
        pWrong,
        pAdvances,
        weakness: pWrong,
        verdict: pWrong >= policy.badFrom ? "bad" : "ok",
      };
    } catch {
      return { index, tool, flags, weakness: 0, verdict: "unread" };
    }
  };
  /* oxlint-disable eslint/no-await-in-loop -- A few at a time keeps one run from flooding a vendor. */
  for (let start = 0; start < indexes.length; start += policy.atOnce) {
    const batch = indexes.slice(start, start + policy.atOnce);
    scores.push(...(await Promise.all(batch.map(one))));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    id: input.run.id,
    steps: scores,
    firstBad: scores.find((score) => score.verdict === "bad")?.index,
    usage: { calls, inputTokens, outputTokens },
    models: [...models],
  };
}

/** The weakest steps across runs, worst first, for a report to name. */
export function weakestSteps(runs: readonly RunScore[], most = 10) {
  return runs
    .flatMap((run) =>
      run.steps
        .filter((step) => step.verdict === "bad")
        .map((step) => Object.assign({ run: run.id }, step))
    )
    .toSorted((a, b) => b.weakness - a.weakness || a.index - b.index)
    .slice(0, most);
}

type StepCheckReason =
  | "not_costly"
  | "reading_proceeds"
  | "reading_unsure"
  | "reading_wrong"
  | "no_reading"
  | StepFlag;

export interface StepCheck {
  readonly decision: "proceed" | "ask" | "stop";
  readonly reason: StepCheckReason;
  readonly pWrong?: number | undefined;
  readonly pProceed?: number | undefined;
  /** Whether a model was asked, which is what costs. */
  readonly asked: boolean;
  readonly ms: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * Before a costly step: go ahead, ask the person first, or stop. A step that is not costly goes
 * ahead unread. The commit gate still asks for every press that books or pays whatever this
 * says: this sits in front of it and can only add a question, never remove one.
 */
export async function checkBeforeStep(input: {
  readonly task: string;
  readonly history: readonly Step[];
  readonly next: Step;
  readonly llm: LlmPort;
  readonly ctl: Ctl;
  /** The registry view the step questions are worded from (decision PRG70). */
  readonly prompts: RegistryView;
  readonly policy?: StepCheckPolicy | undefined;
  readonly now?: (() => number) | undefined;
}): Promise<StepCheck> {
  const policy = input.policy ?? defaultStepCheckPolicy;
  const now = input.now ?? Date.now;
  const started = now();
  const done = (
    rest: Omit<StepCheck, "ms" | "inputTokens" | "outputTokens"> &
      Partial<Pick<StepCheck, "inputTokens" | "outputTokens">>
  ): StepCheck => ({
    inputTokens: 0,
    outputTokens: 0,
    ...rest,
    ms: now() - started,
  });
  if (!isCostly(input.next)) {
    return done({ decision: "proceed", reason: "not_costly", asked: false });
  }
  const flags = flagsAt([...input.history, input.next], input.history.length);
  const convicting = flags.find((flag) => flagsThatConvict.has(flag));
  if (convicting !== undefined) {
    // A press with no yes is a question for the person; a loop or a repeated fault is stopped.
    return done({
      decision: convicting === "commit_without_yes" ? "ask" : "stop",
      reason: convicting,
      asked: false,
    });
  }
  try {
    const question = nextStepQuestion(input.prompts);
    const read = await readOne(
      input.llm,
      input.ctl,
      input.prompts,
      question,
      nextStepInput(input.task, input.history, input.next),
      policy.deadlineMs
    );
    const tokens = {
      inputTokens: read.usage.inputTokens,
      outputTokens: read.usage.outputTokens,
    };
    if (read.answer === undefined) {
      return done({
        decision: "ask",
        reason: "no_reading",
        asked: true,
        ...tokens,
      });
    }
    const pWrong = chanceOf(read.answer, "wrong", question);
    const pProceed = chanceOf(read.answer, "proceed", question);
    const shared = { pWrong, pProceed, asked: true, ...tokens };
    if (pWrong >= policy.stopFrom) {
      return done({ decision: "stop", reason: "reading_wrong", ...shared });
    }
    if (pProceed >= policy.proceedFrom) {
      return done({
        decision: "proceed",
        reason: "reading_proceeds",
        ...shared,
      });
    }
    return done({ decision: "ask", reason: "reading_unsure", ...shared });
  } catch {
    return done({ decision: "ask", reason: "no_reading", asked: true });
  }
}
