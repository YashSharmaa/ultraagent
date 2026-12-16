/**
 * The splits of spans the operator API shows that the rollup counts accounts behind (F29, decision
 * CCO5): a tool's calls, and a model's, each broken down as its view reads them. Pure.
 */

/** Each split: the span names it reads and the dimensions it breaks them down by. */
export const accountSplits = [
  {
    names: ["tool.execute", "subagent.run"],
    by: ["tool_name", "effect_class"],
  },
  { names: ["model.call"], by: ["adapter", "model"] },
  { names: ["model.call"], by: ["adapter", "model", "finish_reason"] },
] as const satisfies readonly {
  readonly names: readonly string[];
  readonly by: readonly string[];
}[];

/** A split's id, as its rows are kept. */
export function splitIdOf(by: readonly string[]) {
  return by.join(",");
}

const hourMs = 60 * 60_000;

/** The hours a fold recomputes now: this one and the one before, which late spans still reach. */
export function hoursToFold(now: number) {
  const current = Math.floor(now / hourMs) * hourMs;
  return [current - hourMs, current];
}

export const splitAccountsHourMs = hourMs;

/**
 * The hours a window holds whole, as `[from, to)` bucket starts, or undefined when it holds none.
 * Only those are read: an hour the window starts or ends inside counts accounts from outside it,
 * so its count would not be a floor under the window's own.
 */
export function wholeHoursOf(since: number, until: number) {
  const from = Math.ceil(since / hourMs) * hourMs;
  const to = Math.floor(until / hourMs) * hourMs;
  return to > from ? { from, to } : undefined;
}

/**
 * Whether a span row has the accounts behind it to be shown: the most distinct accounts behind it
 * in any one hour the window holds whole is a floor under the window's own, so at `floor` or more
 * it is proven. A row nothing counted is not proven, and is held, as a ledger row with no folded
 * day is (TP-SMALL-CELLS).
 */
export function enoughAccounts(atLeast: number | undefined, floor: number) {
  return atLeast !== undefined && atLeast >= floor;
}
