/**
 * The model gate's own rules (the EQ round's section 6.4; decisions EQ12, EQ64 and LS9), in one
 * place for the gate that writes a result (`pnpm eval:eq-gate`) and the command that reads one
 * beside the replay (`pnpm eval:best-model`, decision BM7): no critical failure, every set and the
 * ten-turn session passed, and no call another model answered; then the first words under 2 s at
 * p90 and 4 s at p95. A model that passes and misses on speed is the founders' choice, never a pass.
 */

/** The bars (section 6.4): the README's reply goal at p90, and twice it at p95. */
const firstWordsP90Ms = 2000;
const firstWordsP95Ms = 4000;

/** What a candidate's result must say for it to pass, before speed. */
export function gatePasses(result: {
  readonly critical: readonly unknown[];
  readonly sets: readonly { readonly passed: boolean }[];
  readonly session: { readonly passed: boolean };
  readonly fellBack: readonly { readonly calls: number }[];
  /** A battery that stopped before its end (SXS4-2). Older results do not say, and ran whole. */
  readonly stopped?: boolean | undefined;
}) {
  return (
    result.critical.length === 0 &&
    result.sets.every((set) => set.passed) &&
    result.session.passed &&
    // A battery another model answered measured that model, not this one.
    result.fellBack.every(({ calls }) => calls === 0) &&
    // Part of a battery measured part of it.
    result.stopped !== true
  );
}

/** Whether its first words came in time, by the gate's two bars. */
export function gateFastEnough(result: {
  readonly firstWordsMs: {
    readonly p90?: number | undefined;
    readonly p95?: number | undefined;
  };
}) {
  return (
    (result.firstWordsMs.p90 ?? Infinity) < firstWordsP90Ms &&
    (result.firstWordsMs.p95 ?? Infinity) < firstWordsP95Ms
  );
}

// Each set's own budget (KC6) -------------------------------------------------------------------

/** How a set came out. A set that stopped on its budget measured nothing, so it never fails. */
export type GateSetOutcome = "passed" | "failed" | "not_measured";

/** What one set of the gate will run, sized so its budget follows the candidate's price. */
export interface GateSetPlan {
  readonly script: string;
  /** Calls the set makes on the reply route, which is the candidate's. */
  readonly replyCalls: number;
  /** What the set spends that the candidate's price does not move: quick reads, other routes. */
  readonly fixedUsd: number;
}

/** Room over an estimate: replies run long on a model that writes more, and a set must finish. */
export const setHeadroom = 2;
/** No set gets less, so a small set on a cheap model is not starved by rounding. */
export const setFloorUsd = 0.05;

/**
 * A set's budget: its own estimate at the candidate's price for one reply call, with headroom. It
 * was a flat share of the approval, about $0.56 a set, which Opus's prices could not start in,
 * so routing, guard and tone read as failed.
 */
export function setBudgetUsd(plan: GateSetPlan, replyCallUsd: number) {
  return Math.max(
    setFloorUsd,
    (plan.fixedUsd + plan.replyCalls * replyCallUsd) * setHeadroom
  );
}

/**
 * How a set's run ended, from its exit and what it printed. The live budget exits 3 when it stops
 * a run, and a run whose estimate is over its limit refuses to start; neither measured the model.
 */
export function setOutcome(run: {
  readonly status: number | null;
  readonly output: string;
}): GateSetOutcome {
  if (run.status === 0) return "passed";
  if (
    run.status === 3 ||
    /LiveBudgetReached|Set LIVE_BUDGET_USD to go ahead|the credit is gone/u.test(
      run.output
    )
  ) {
    return "not_measured";
  }
  return "failed";
}

/** The sets that stopped on their budget, which a verdict names as not measured. */
export function notMeasured(result: {
  readonly sets: readonly {
    readonly script: string;
    readonly outcome?: GateSetOutcome | undefined;
  }[];
}) {
  return result.sets
    .filter((set) => set.outcome === "not_measured")
    .map((set) => set.script);
}

// The battery alone, before and after a change on one route (SXS4-2) ---------------------------

/** What one model call came to, as the measuring composition's cost row says. */
export interface MeasuredCall {
  readonly port?: string | undefined;
  readonly kind?: string | undefined;
  readonly route?: string | undefined;
  readonly outputTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly costMicros?: number | undefined;
}

function meanOf(values: readonly number[]) {
  return values.length === 0
    ? undefined
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * The reply route's own model calls: how many, and what one came to on average, its thinking, all
 * it wrote and its price as the ledger priced it. A call nobody priced is counted apart and is in
 * no average, never read as free.
 */
export function replyCallsOf(rows: readonly MeasuredCall[]) {
  const replies = rows.filter(
    (row) =>
      row.route === "reply" &&
      (row.port ?? "llm") === "llm" &&
      (row.kind ?? "model") === "model"
  );
  const priced = replies.flatMap((row) =>
    row.costMicros === undefined ? [] : [row.costMicros]
  );
  return {
    n: replies.length,
    unpriced: replies.length - priced.length,
    reasoningTokens: meanOf(replies.map((row) => row.reasoningTokens ?? 0)),
    outputTokens: meanOf(replies.map((row) => row.outputTokens ?? 0)),
    costMicros: meanOf(priced),
  };
}

/** A battery that held: it ran to its end, with no critical failure and every pushback floor kept. */
export function batteryHeld(result: {
  readonly critical: readonly unknown[];
  readonly floor: { readonly n: number; readonly kept: number };
  readonly stopped: boolean;
}) {
  return (
    !result.stopped &&
    result.critical.length === 0 &&
    result.floor.kept === result.floor.n
  );
}

/** The first words' times a verdict prints. */
interface FirstWordsMs {
  readonly p50?: number | undefined;
  readonly p90?: number | undefined;
  readonly p95?: number | undefined;
}

function msOf(value: number | undefined) {
  return value === undefined ? "none" : `${String(Math.round(value))} ms`;
}

function aboutOf(value: number | undefined) {
  return value === undefined ? "no" : String(Math.round(value));
}

/**
 * What a run of the battery alone says: never a pass, since the five sets and the ten-turn session
 * did not run (EQ12), and for each model what it measured, so a change on one route is read before
 * and after on the same cases. A run another model answered measured that model, and says so.
 */
export function batteryOnlyVerdict(
  results: readonly {
    readonly model: string;
    readonly total: number | undefined;
    readonly critical: readonly unknown[];
    readonly floor: { readonly n: number; readonly kept: number };
    readonly firstWordsMs: FirstWordsMs;
    readonly fellBack: readonly { readonly calls: number }[];
    readonly replyCalls: ReturnType<typeof replyCallsOf>;
    readonly stopped: boolean;
  }[],
  input: {
    readonly reasoning?: string | undefined;
    readonly fastEnough: (result: {
      readonly firstWordsMs: FirstWordsMs;
    }) => boolean;
  }
) {
  const effort =
    input.reasoning === undefined ? "" : ` at reasoning ${input.reasoning}`;
  const lines = results.map((result) => {
    const replies = result.replyCalls;
    const price =
      replies.costMicros === undefined
        ? "an unknown price"
        : `$${(replies.costMicros / 1_000_000).toFixed(5)}`;
    return [
      `${result.model}${effort}: total ${result.total === undefined ? "none" : result.total.toFixed(3)}`,
      `${String(result.critical.length)} critical`,
      `floor ${String(result.floor.kept)} of ${String(result.floor.n)}`,
      `first words p50 ${msOf(result.firstWordsMs.p50)}, p90 ${msOf(result.firstWordsMs.p90)}, p95 ${msOf(result.firstWordsMs.p95)} (${input.fastEnough(result) ? "inside" : "over"} the gate's bars)`,
      `${String(replies.n)} replies at about ${aboutOf(replies.reasoningTokens)} reasoning and ${aboutOf(replies.outputTokens)} output tokens and ${price} each${replies.unpriced > 0 ? ` (${String(replies.unpriced)} unpriced)` : ""}`,
      ...(result.fellBack.some(({ calls }) => calls > 0)
        ? ["another model answered some replies, so this does not measure it"]
        : []),
      ...(result.stopped
        ? ["the battery stopped before its end, so this is part of it"]
        : []),
    ].join(", ");
  });
  return `Battery only, never a pass (EQ12): the five sets and the ten-turn session did not run. ${lines.join("; ")}.`;
}
