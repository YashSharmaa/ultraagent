/**
 * What a person has cost and what that means for their next turn, pure. Unknown cost is
 * never counted as zero: each call nobody could price counts against the ceiling at the
 * market's stated figure, so a vendor that reports nothing cannot be a way past the limit.
 */
import type { LlmRoute, SpendConfig } from "../control-plane/types";
import { noResponseReason } from "../ports/common";

export interface SpendTotal {
  readonly knownMicros: number;
  /** Calls nobody could price, other than ones that came back with nothing. */
  readonly unknownCalls: number;
}

export type SpendState = "ok" | "degrade" | "ceiling";

function spendCountedMicros(total: SpendTotal, config: SpendConfig) {
  return total.knownMicros + total.unknownCalls * config.unknownCallMicros;
}

export function decideSpend(
  total: SpendTotal,
  config: SpendConfig | undefined
): SpendState {
  if (!config) return "ok";
  const counted = spendCountedMicros(total, config);
  if (counted >= config.ceilingMicros) return "ceiling";
  return counted >= config.ceilingMicros * config.degradeAt ? "degrade" : "ok";
}

/** The start of the window this moment falls in, in UTC. */
export function spendWindowStart(at: number, window: SpendConfig["window"]) {
  const date = new Date(at);
  return window === "day"
    ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
    : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/** Where this window ends, which is when a person at their ceiling can be served again. */
export function spendWindowEnd(at: number, window: SpendConfig["window"]) {
  const date = new Date(at);
  return window === "day"
    ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
    : Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

export function countsAgainstCeiling(unknownReason: string | undefined) {
  return unknownReason !== noResponseReason;
}

/** Where a route goes when a person is near their ceiling. */
export function degradedRoute(
  route: LlmRoute,
  config: SpendConfig | undefined
): LlmRoute {
  return config?.degradeRoutes[route] ?? route;
}

/** What an operator is told about money: a floor, and how much of it nobody can price. */
export function describeSpend(total: SpendTotal) {
  const dollars = (total.knownMicros / 1_000_000).toFixed(4);
  return total.unknownCalls === 0
    ? `$${dollars}`
    : `at least $${dollars}, plus ${String(total.unknownCalls)} ${total.unknownCalls === 1 ? "call" : "calls"} of unknown cost`;
}
