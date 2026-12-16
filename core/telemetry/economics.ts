/**
 * The margin model of plan §4, pure: what a plan nets once tax and fees are taken, what a person
 * costs once a ceiling cuts their month, how a fixed bill spreads over people, and the margin
 * left. The modelled tables come from the cost assumptions in config; the live ones from what
 * people really cost, which is what replaces them (plan 4.4).
 *
 * Every amount is in millionths of a US dollar unless it says otherwise. Nothing here reads a
 * person's words, and no model is ever asked about these figures (decision OV25).
 */
import type {
  Allocation,
  CandidatePlan,
  CostAssumptions,
  FixedCostBasis,
  MarketMoney,
} from "../control-plane/costs";
import { exactInterval } from "./binomial";

const micros = 1_000_000;

/**
 * What one month of a plan nets us, in US dollars: N = P ÷ (1 + t) − f × P − c, at the rate
 * stored with the market. A tax added on top, as US sales tax is, was never ours to keep.
 */
export function netPriceUsd(price: number, money: MarketMoney) {
  const beforeTax = money.taxInside ? price / (1 + money.taxRate) : price;
  const local = beforeTax - money.feeRate * price - money.feeFixed;
  return local * money.usdPerUnit;
}

/** Rounded to the cent, half up, as a person reads a price. */
export function toCents(usd: number) {
  return Math.round((usd + Number.EPSILON) * 100) / 100;
}

/** A share as a whole percent, half away from zero, as the tables print it. */
export function toPercent(share: number) {
  const scaled = share * 100;
  return Math.sign(scaled) * Math.round(Math.abs(scaled) + Number.EPSILON);
}

/** The margin left on a net price once a cost is paid, as a share of the net price. */
export function marginOf(netUsd: number, costMicros: number) {
  return netUsd === 0 ? undefined : (netUsd - costMicros / micros) / netUsd;
}

/** How many times over a month at the ceiling is the plan's net price. */
export function ceilingToPrice(ceilingMonthMicros: number, netUsd: number) {
  return netUsd <= 0 ? undefined : ceilingMonthMicros / micros / netUsd;
}

/** A daily ceiling held for a whole month, as the beta's ceilings are. */
export function monthOfDailyCeiling(dailyMicros: number) {
  return dailyMicros * 30;
}

/**
 * What a subscriber costs a month on the modelled mix: the variable part after the market's
 * daily ceiling, cut again at the plan's own monthly ceiling where it has one, plus hosting and
 * the iMessage line's share at the market's iMessage share.
 */
export function modelledCostMicros(input: {
  readonly market: string;
  readonly assumptions: CostAssumptions;
  readonly monthlyCeilingMicros?: number | undefined;
  readonly high?: boolean | undefined;
}) {
  const { assumptions } = input;
  const table = input.high
    ? assumptions.monthMicrosHigh
    : assumptions.monthMicros;
  const month = Object.hasOwn(table, input.market)
    ? table[input.market]
    : undefined;
  if (!month) return undefined;
  const cut = (value: number) =>
    input.monthlyCeilingMicros === undefined
      ? value
      : Math.min(value, input.monthlyCeilingMicros);
  const { mix } = assumptions;
  const variable =
    mix.light * cut(month.light) +
    mix.typical * cut(month.typical) +
    mix.heavy * cut(month.heavy);
  const share = Object.hasOwn(assumptions.imessageShare, input.market)
    ? (assumptions.imessageShare[input.market] ?? 0)
    : 0;
  return (
    variable + assumptions.hostingMicros + share * assumptions.imessageMicros
  );
}

/** One candidate plan on the modelled mix: what it nets, what it costs, and the margin left. */
export function modelledPlan(input: {
  readonly plan: CandidatePlan;
  readonly money: MarketMoney;
  readonly assumptions: CostAssumptions;
  readonly withPlanCeiling: boolean;
  readonly high?: boolean | undefined;
}) {
  const net = netPriceUsd(input.plan.price, input.money);
  const cost = modelledCostMicros({
    market: input.plan.market,
    assumptions: input.assumptions,
    monthlyCeilingMicros: input.withPlanCeiling
      ? input.plan.monthlyCeilingMicros
      : undefined,
    high: input.high,
  });
  return {
    netUsd: net,
    costMicros: cost,
    margin: cost === undefined ? undefined : marginOf(net, cost),
  };
}

/** The parts variable cost is split into on `/economics` (plan 3.3.6, F15). */
export const variableParts = [
  "model",
  "search",
  "voice",
  "browser",
  "compute",
  "other",
] as const;
export type VariablePart = (typeof variableParts)[number];

/** Which part a ledger row's port and kind fall in. */
export function variablePartOf(port: string, kind: string): VariablePart {
  if (kind === "compute" || port === "compute") return "compute";
  if (kind === "transcribe" || kind === "speech" || port === "voice") {
    return "voice";
  }
  if (port === "search" || port === "page-read" || kind === "search") {
    return "search";
  }
  if (port === "browser" || kind === "browser") return "browser";
  if (port === "llm" || port === "image" || kind === "model") return "model";
  return "other";
}

/** A fixed bill that is never spread over people: metered elsewhere, or our own testing (OV5, OV6). */
function spreadsOverPeople(basis: FixedCostBasis, allocation: Allocation) {
  return (
    basis !== "metered_elsewhere" &&
    basis !== "development" &&
    allocation !== "none"
  );
}

/** What each person carries of the month's fixed bills, by how each bill spreads. */
export interface SpreadInput {
  readonly rows: readonly {
    readonly amountUsdMicros: number;
    readonly basis: FixedCostBasis;
    readonly allocation: Allocation;
    /** A market's id, or `shared` for the whole cell. */
    readonly market: string;
  }[];
  readonly people: readonly {
    readonly ref: string;
    readonly market: string;
    readonly onImessage: boolean;
    readonly browserSeconds: number;
  }[];
}

/**
 * Each person's share of the month's fixed bills, in micros. A bill for one market spreads over
 * that market's people, a shared one over the cell's; a Linq line only over its iMessage people;
 * the browser host by browser-seconds. What has nobody to spread over is left unspread and said.
 */
export function spreadFixedCosts(input: SpreadInput) {
  const shares = new Map<string, number>(
    input.people.map((person) => [person.ref, 0])
  );
  let unspreadMicros = 0;
  let notPerPersonMicros = 0;
  for (const row of input.rows) {
    if (!spreadsOverPeople(row.basis, row.allocation)) {
      notPerPersonMicros += row.amountUsdMicros;
      continue;
    }
    const inScope = input.people.filter(
      (person) => row.market === "shared" || person.market === row.market
    );
    const carriers =
      row.allocation === "imessage_accounts"
        ? inScope.filter((person) => person.onImessage)
        : inScope;
    const weights = carriers.map((person) =>
      row.allocation === "browser_seconds" ? person.browserSeconds : 1
    );
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0) {
      unspreadMicros += row.amountUsdMicros;
      continue;
    }
    for (const [index, person] of carriers.entries()) {
      const weight = weights[index] ?? 0;
      shares.set(
        person.ref,
        (shares.get(person.ref) ?? 0) + (row.amountUsdMicros * weight) / total
      );
    }
  }
  return { shares, unspreadMicros, notPerPersonMicros };
}

/** The floors for a distribution across people (OV2): 20 people for a p90, 100 for a p99. */
const peopleFloors = { p50: 5, p90: 20, p99: 100 } as const;

/** Nearest rank. Undefined below the floor, which a view says as "too few". */
export function percentileAcross(
  values: readonly number[],
  quantile: 0.5 | 0.9 | 0.99
) {
  const floor =
    quantile === 0.5
      ? peopleFloors.p50
      : quantile === 0.9
        ? peopleFloors.p90
        : peopleFloors.p99;
  if (values.length < floor) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(quantile * sorted.length));
  return sorted[rank - 1];
}

// Intervals (telemetry-privacy I6, decision SS5) ----------------------------------------------

/** A mean with how far off it could be at 95%, and how that was worked out. */
export interface MeanInterval {
  readonly point: number;
  readonly lower: number;
  readonly upper: number;
  /**
   * `betting`: a confidence sequence, valid however often it is read, as a daily page is.
   * `hoeffding`: the closed form, valid for one look at one n.
   */
  readonly method: "betting" | "hoeffding";
}

/** One part in a thousand of the bound: the grid a betting interval is searched on. */
const bettingGrid = 1000;
/** Waudby-Smith and Ramdas' hedge between betting up and down, and their truncation of a bet. */
const hedgeTheta = 0.5;
const betTruncation = 0.5;

/**
 * A 95% confidence sequence for the mean of values in [0, bound], by betting (Waudby-Smith and
 * Ramdas, JRSS-B 86(1), 2024): the hedged capital process, θ = 1/2, with predictable plug-in bets
 * λₜ = √(2 ln(2/α) / (σ̂²ₜ₋₁ t ln(1 + t))) truncated at c = 1/2, and the running intersection. A
 * mean m is ruled out once the wealth of betting against it passes 1/α, which by Ville's inequality
 * happens to the true mean at most α of the time however often anyone looks. In the order given,
 * which must not depend on the values (by person, never sorted by cost). Searched on a grid of a
 * thousandth of the bound and widened by one step each side, so it is never narrower than the set.
 */
export function bettingMeanInterval(
  values: readonly number[],
  bound: number,
  alpha = 0.05
): MeanInterval | undefined {
  if (values.length === 0 || !(bound > 0)) return undefined;
  if (values.some((value) => !(value >= 0 && value <= bound))) {
    throw new RangeError(
      "Every value sits between 0 and the bound it is read against."
    );
  }
  const xs = values.map((value) => value / bound);
  const grid = Array.from(
    { length: bettingGrid + 1 },
    (_, j) => j / bettingGrid
  );
  const up = new Float64Array(grid.length);
  const down = new Float64Array(grid.length);
  const out = new Uint8Array(grid.length);
  const threshold = Math.log(1 / alpha);
  const logHedge = { up: Math.log(hedgeTheta), down: Math.log(1 - hedgeTheta) };
  let sum = 0;
  let squares = 0.25;
  for (const [index, x] of xs.entries()) {
    const t = index + 1;
    // σ̂² from what came before this value, so each bet is placed before it is seen.
    const variance = squares / t;
    const lambda = Math.sqrt(
      (2 * Math.log(2 / alpha)) / (variance * t * Math.log(1 + t))
    );
    for (const [j, m] of grid.entries()) {
      if (out[j] === 1) continue;
      const lambdaUp = m === 0 ? lambda : Math.min(lambda, betTruncation / m);
      const lambdaDown =
        m === 1 ? lambda : Math.min(lambda, betTruncation / (1 - m));
      up[j] = (up[j] ?? 0) + Math.log1p(lambdaUp * (x - m));
      down[j] = (down[j] ?? 0) + Math.log1p(-lambdaDown * (x - m));
      const wealth = Math.max(
        logHedge.up + (up[j] ?? 0),
        logHedge.down + (down[j] ?? 0)
      );
      if (wealth >= threshold) out[j] = 1;
    }
    sum += x;
    const mean = (0.5 + sum) / (t + 1);
    squares += (x - mean) ** 2;
  }
  const kept = grid.filter((_, j) => out[j] === 0);
  const point = (xs.reduce((total, x) => total + x, 0) / xs.length) * bound;
  if (kept.length === 0) {
    // Nothing survived on the grid: the mean sits between two points. Say the point, widened a step.
    return {
      point,
      lower: Math.max(0, point - bound / bettingGrid),
      upper: Math.min(bound, point + bound / bettingGrid),
      method: "betting",
    };
  }
  const low = Math.max(0, (kept[0] ?? 0) - 1 / bettingGrid);
  const high = Math.min(1, (kept.at(-1) ?? 1) + 1 / bettingGrid);
  return {
    point,
    lower: Math.min(point, low * bound),
    upper: Math.max(point, high * bound),
    method: "betting",
  };
}

/** Hoeffding's interval for the same mean: closed form, for one look at one n. */
export function hoeffdingMeanInterval(
  values: readonly number[],
  bound: number,
  alpha = 0.05
): MeanInterval | undefined {
  if (values.length === 0 || !(bound > 0)) return undefined;
  const point =
    values.reduce((total, value) => total + value, 0) / values.length;
  const half = bound * Math.sqrt(Math.log(2 / alpha) / (2 * values.length));
  return {
    point,
    lower: Math.max(0, point - half),
    upper: Math.min(bound, point + half),
    method: "hoeffding",
  };
}

/**
 * What a share of people or days is, with its exact interval (Clopper and Pearson): how many of
 * how many, so a reader never sees a bare share.
 */
export function shareInterval(hits: number, total: number) {
  if (total === 0) return undefined;
  const { low, high } = exactInterval(hits, total);
  return { hits, total, share: hits / total, lower: low, upper: high };
}

/**
 * The live margin for one plan, from what each active person really cost this month: their
 * variable cost cut at the plan's ceiling, their share of the fixed bills, and the share of
 * people whose cost passes what the plan nets. Beside each point, its interval
 * (decision SS5): the mean cost per person by betting over [0, the most a person's month can
 * reach], and the margin from its two ends; where nothing bounds a month, none.
 */
export function livePlan(input: {
  readonly netUsd: number;
  readonly monthlyCeilingMicros?: number | undefined;
  /**
   * The most one person's variable month can come to where the plan has no ceiling of its own:
   * 30 times the market's daily ceiling, as the beta's are held (`monthOfDailyCeiling`).
   */
  readonly monthlyBoundMicros?: number | undefined;
  readonly people: readonly {
    readonly variableMicros: number;
    readonly fixedMicros: number;
  }[];
}) {
  const loaded = input.people.map((person) => {
    const variable =
      input.monthlyCeilingMicros === undefined
        ? person.variableMicros
        : Math.min(person.variableMicros, input.monthlyCeilingMicros);
    return variable + person.fixedMicros;
  });
  const count = loaded.length;
  const mean =
    count === 0
      ? undefined
      : loaded.reduce((sum, value) => sum + value, 0) / count;
  const above = loaded.filter((value) => value / micros > input.netUsd).length;
  // What bounds a person's loaded month: the variable cap, plus the largest fixed share, which is
  // an allocation of known bills and not a draw.
  const cap = input.monthlyCeilingMicros ?? input.monthlyBoundMicros;
  const bound =
    cap === undefined || count === 0
      ? undefined
      : cap + Math.max(...input.people.map((person) => person.fixedMicros));
  const bounded =
    bound === undefined || loaded.some((value) => value > bound)
      ? undefined
      : loaded;
  const costInterval =
    bounded === undefined || bound === undefined
      ? undefined
      : (bettingMeanInterval(bounded, bound) ??
        hoeffdingMeanInterval(bounded, bound));
  return {
    n: count,
    meanCostMicros: mean,
    margin: mean === undefined ? undefined : marginOf(input.netUsd, mean),
    // The mean cost with its 95% interval, and the margin it leaves at either end (SS5).
    costInterval,
    marginInterval:
      costInterval === undefined || mean === undefined
        ? undefined
        : {
            point: marginOf(input.netUsd, mean),
            lower: marginOf(input.netUsd, costInterval.upper),
            upper: marginOf(input.netUsd, costInterval.lower),
            method: costInterval.method,
          },
    // A rate needs a denominator of 20 (plan 3.9).
    shareAboveNet: count < 20 ? undefined : above / count,
    shareAboveNetInterval: count < 20 ? undefined : shareInterval(above, count),
    p50: percentileAcross(loaded, 0.5),
    p90: percentileAcross(loaded, 0.9),
    p99: percentileAcross(loaded, 0.99),
  };
}

/**
 * What an active person costs a day against their market's ceiling (B3, N11's evidence; decision
 * SS5). Each person's days are theirs, and one person's days are alike, so the mean is read over
 * people: each one's mean counted spend per active day, by betting over [0, the ceiling]. The days
 * that reached the degrade line and the ceiling are counted over every person-day, each with its
 * exact interval, which treats days as apart and so reads tight where a few people make most of
 * them. A day's spend past the ceiling is what the ceiling let through, counted at the ceiling.
 * Amounts only, never who, in an order that does not depend on them.
 */
export function dailyAgainstCeiling(input: {
  readonly ceilingMicros: number;
  readonly degradeAt: number;
  /** Each active person's counted spend on each of their active days. */
  readonly people: readonly (readonly number[])[];
}) {
  const people = input.people
    .map((days) =>
      days.map((spent) => Math.min(Math.max(0, spent), input.ceilingMicros))
    )
    .filter((days) => days.length > 0);
  const days = people.flat();
  const degradeLine = input.ceilingMicros * input.degradeAt;
  return {
    people: people.length,
    days: days.length,
    ceilingMicros: input.ceilingMicros,
    degradeLineMicros: degradeLine,
    meanMicros: bettingMeanInterval(
      people.map(
        (each) => each.reduce((sum, spent) => sum + spent, 0) / each.length
      ),
      input.ceilingMicros
    ),
    atDegrade: shareInterval(
      days.filter((spent) => spent >= degradeLine).length,
      days.length
    ),
    atCeiling: shareInterval(
      days.filter((spent) => spent >= input.ceilingMicros).length,
      days.length
    ),
  };
}
