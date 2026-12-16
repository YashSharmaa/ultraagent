/**
 * One model's scorecard over a fixed scenario set (`pnpm eval:providers`, decision ORA9): the route
 * eval's own cases and pass line, how often it chose the tool a case asked for, how many of its tool
 * calls were well formed, its time to a finished reply at p50 and p95, and what it cost, with the
 * calls where the vendor's own figure differed from the list counted. Numbers and closed codes only.
 *
 * The full scorecard (decisions LS5 to LS9) adds what the bake-off needs to trust a number: the
 * time to the first text, failovers, retries and hedges; the spread of each case across its runs;
 * what went on the wire (each parameter the calls carried, `require_parameters`, the pin and the
 * precision filter, cache breakpoints and their life, cached and written tokens); which providers
 * served the calls, against each call's pin; the price checks, matched, above and below the list;
 * and a flag when a call on a route under test was answered by another vendor, so a card never
 * passes off one model's answers as another's. Every rate prints through `evals/stats/rate.ts`.
 */
import { routeEvalPassRate } from "@core/control-plane/route-evals";
import { quantileShown, sampleQuantile } from "../stats/quantile";
import { rate, shown } from "../stats/rate";
import { heldCases, openCases } from "../routes/cases";
import type { RouteReport } from "../routes/run";

/** What the ledger wrote for one call, as far as a scorecard reads it. */
export interface CostRow {
  readonly model?: string | undefined;
  readonly costMicros?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
}

/** Two prices this close are the same price, after each side's rounding (as `charges.ts` reads it). */
const toleranceMicros = 2;
const toleranceShare = 0.01;

const expectsTool = new Set(
  [...heldCases, ...openCases].flatMap((testCase) =>
    testCase.tool === undefined ? [] : [testCase.id]
  )
);

/** Runs that ended in an error, which made no choice of tool at all. */
function errored(failures: RouteReport["cases"][number]["failures"]) {
  return failures.filter((failure) => failure.check === "error").length;
}

/** What the port said about the calls while they ran: timings and closed tags (no words). */
export interface CallTally {
  /** Calls the route sent. */
  readonly requests: number;
  /** From each call's request to its first text, where it wrote any. */
  readonly firstTextMs: readonly number[];
  readonly failovers: number;
  readonly retries: number;
  readonly hedges: number;
  /** Settings a call went out without, by the setting's name. */
  readonly degraded: Readonly<Record<string, number>>;
}

/** What went over the wire below the adapter's guard, counted at the egress (LS9). */
export interface WireTally {
  readonly calls: number;
  /** Calls carrying each parameter, by the vendor's name for it. */
  readonly parameters: Readonly<Record<string, number>>;
  readonly withTools: number;
  /** Calls with tools that asked for every parameter to be taken. */
  readonly requireParameters: number;
  /** Calls that named the providers they may go to, and that filtered by precision. */
  readonly pinned: number;
  readonly precisionFiltered: number;
  /** Calls that asked for a cache breakpoint, and those that asked one to live past five minutes. */
  readonly cacheBreakpoints: number;
  readonly cacheLongLived: number;
  readonly promptTokens: number;
  readonly cachedTokens: number;
  readonly cacheWriteTokens: number;
}

/** Which providers served the calls, against each call's pin, as the adapter counted them (LS8). */
export interface RoutingTally {
  readonly answered: number;
  readonly servedBy: Readonly<Record<string, number>>;
  readonly outsidePin: number;
  readonly unnamed: number;
  readonly failedOver: number;
}

/** The vendor's own figure against the list, call by call, as the adapter counted it (ORA4). */
export interface PriceTally {
  readonly compared: number;
  readonly matched: number;
  readonly above: number;
  readonly below: number;
}

export function scorecardOf(input: {
  readonly model: string;
  readonly reports: readonly RouteReport[];
  /** Tool calls the route layer reported as naming a tool not offered, or not fitting its schema. */
  readonly toolFaults: number;
  readonly costRows: readonly CostRow[];
  /** The list price of one row, in millionths of a dollar, where the adapter has one. */
  readonly listPrice: (row: CostRow) => number | undefined;
  readonly stoppedAtCap: boolean;
  readonly calls?: CallTally | undefined;
  readonly wire?: WireTally | undefined;
  readonly routing?: RoutingTally | undefined;
  readonly prices?: PriceTally | undefined;
  /** Ledger rows on the routes under test that another adapter answered. */
  readonly answeredElsewhere?: number | undefined;
}) {
  const cases = input.reports.flatMap((report) => report.cases);
  const chose = cases
    .filter((result) => expectsTool.has(result.id))
    .reduce(
      (sum, result) => {
        const ran = result.total - errored(result.failures);
        const wrong = result.failures.filter(
          (failure) => failure.check === "tool"
        ).length;
        return { right: sum.right + ran - wrong, of: sum.of + ran };
      },
      { right: 0, of: 0 }
    );
  const calls = cases.reduce((sum, result) => sum + (result.toolCalls ?? 0), 0);
  const latencies = cases.flatMap((result) => result.latencyMs);
  const priced = input.costRows.filter((row) => row.costMicros !== undefined);
  const differed = priced.filter((row) => {
    const listed = input.listPrice(row);
    const charged = row.costMicros ?? 0;
    return (
      listed !== undefined &&
      Math.abs(charged - listed) >
        Math.max(toleranceMicros, listed * toleranceShare)
    );
  }).length;
  // A case that both passed and missed across its runs: the model is not settled on it.
  const repeated = cases.filter((result) => result.total >= 2);
  const mixed = repeated.filter(
    (result) => result.passed > 0 && result.passed < result.total
  ).length;
  const firstText = input.calls?.firstTextMs ?? [];
  return {
    model: input.model,
    routes: input.reports.map((report) => ({
      route: report.route,
      passed: report.passed,
      total: report.total,
      verdict: report.verdict,
    })),
    toolChoice: chose,
    toolCalls: { wellFormed: Math.max(0, calls - input.toolFaults), of: calls },
    latencyMs: {
      n: latencies.length,
      p50: sampleQuantile(latencies, 0.5),
      p95: sampleQuantile(latencies, 0.95),
    },
    cost: {
      usd:
        priced.reduce((sum, row) => sum + (row.costMicros ?? 0), 0) / 1_000_000,
      calls: input.costRows.length,
      unknown: input.costRows.length - priced.length,
      differedFromList: differed,
    },
    stoppedAtCap: input.stoppedAtCap,
    spread: { mixed, of: repeated.length },
    firstTextMs: {
      n: firstText.length,
      p50: sampleQuantile(firstText, 0.5),
      p95: sampleQuantile(firstText, 0.95),
    },
    calls: input.calls,
    wire: input.wire,
    routing: input.routing,
    prices: input.prices,
    // Every row the ledger wrote for a route under test, this adapter's and any other's.
    fellBack: {
      calls: input.answeredElsewhere ?? 0,
      of: input.costRows.length + (input.answeredElsewhere ?? 0),
    },
  };
}

export type ProviderScorecard = ReturnType<typeof scorecardOf>;

/** The scorecard as a person reads it. */
export function scorecardLines(card: ProviderScorecard): readonly string[] {
  return [
    `${card.model}${card.stoppedAtCap ? " (stopped at the cap: what follows is partial)" : ""}`,
    ...card.routes.map(
      (route) =>
        `  ${route.route}: ${shown(rate(route.passed, route.total))} runs passed, against a pass line of ${String(routeEvalPassRate * 100)}%: ${route.verdict}`
    ),
    `  tool chosen as the case asked: ${shown(rate(card.toolChoice.right, card.toolChoice.of))}`,
    `  tool calls well formed: ${String(card.toolCalls.wellFormed)} of ${String(card.toolCalls.of)}`,
    `  time to a finished reply: p50 ${quantileShown(card.latencyMs.p50, card.latencyMs.n)} ms, p95 ${quantileShown(card.latencyMs.p95, card.latencyMs.n)} ms`,
    `  cost: $${card.cost.usd.toFixed(4)} over ${String(card.cost.calls)} calls${card.cost.unknown > 0 ? `, ${String(card.cost.unknown)} of them unpriced` : ""}; the vendor's own figure differed from the list on ${String(card.cost.differedFromList)}`,
    ...fullLines(card),
  ];
}

/** A tally as "name count, name count", most first, or "none". */
function counted(record: Readonly<Record<string, number>>) {
  const entries = Object.entries(record).toSorted(
    ([nameA, countA], [nameB, countB]) =>
      countB - countA || nameA.localeCompare(nameB)
  );
  return entries.length === 0
    ? "none"
    : entries.map(([name, count]) => `${name} ${String(count)}`).join(", ");
}

/** The full scorecard's lines, each only where its counts were taken. */
function fullLines(card: ProviderScorecard): readonly string[] {
  const elsewhere = shown(rate(card.fellBack.calls, card.fellBack.of));
  const lines: string[] = [
    card.fellBack.calls > 0
      ? `  **answered by another vendor on ${elsewhere} calls: this card does not measure ${card.model} alone**`
      : `  answered by another vendor: ${elsewhere} calls`,
    `  first text: p50 ${quantileShown(card.firstTextMs.p50, card.firstTextMs.n)} ms, p95 ${quantileShown(card.firstTextMs.p95, card.firstTextMs.n)} ms`,
  ];
  if (card.spread.of > 0) {
    lines.push(
      `  spread: ${String(card.spread.mixed)} of ${String(card.spread.of)} cases both passed and missed across their runs`
    );
  }
  if (card.calls) {
    const { calls } = card;
    lines.push(
      `  failed over: ${shown(rate(calls.failovers, calls.requests))} calls; retried ${String(calls.retries)}, hedged ${String(calls.hedges)}; sent without: ${counted(calls.degraded)}`
    );
  }
  if (card.wire) {
    const { wire } = card;
    lines.push(
      `  on the wire: ${String(wire.calls)} calls carried ${counted(wire.parameters)}`,
      `  require_parameters on ${shown(rate(wire.requireParameters, wire.withTools))} calls with tools; pinned to named providers on ${shown(rate(wire.pinned, wire.calls))}; precision filtered on ${String(wire.precisionFiltered)}`,
      `  cache: a breakpoint on ${String(wire.cacheBreakpoints)} calls, ${String(wire.cacheLongLived)} asking it to live past five minutes; ${String(wire.cachedTokens)} of ${String(wire.promptTokens)} prompt tokens read from cache, ${String(wire.cacheWriteTokens)} written`
    );
  }
  if (card.routing) {
    const { routing } = card;
    const unnamed =
      routing.unnamed > 0
        ? `, ${String(routing.unnamed)} with no provider named`
        : "";
    lines.push(
      `  served by: ${counted(routing.servedBy)}; outside the pin ${shown(rate(routing.outsidePin, routing.answered))}${unnamed}; failed over at the router ${shown(rate(routing.failedOver, routing.answered))}`
    );
  }
  if (card.prices) {
    const { prices } = card;
    lines.push(
      `  price against the list: ${String(prices.matched)} matched, ${String(prices.above)} above, ${String(prices.below)} below, of ${String(prices.compared)} compared; differed ${shown(rate(prices.above + prices.below, prices.compared))}`
    );
  }
  return lines;
}
