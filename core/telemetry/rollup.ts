/**
 * How raw spans and points become rollups, as pure functions (observability plan 3.2 to 3.7,
 * OV2, OV3, OV19, OV20). The database side (`db/services/rollups.ts`) reads rows and writes
 * what these return, so everything about what a rollup holds is decided and tested here.
 *
 * - Every dimension is checked again against its own closed list, because the write-side
 *   pattern lets a one-word message through. A value that fails is dropped from the row and
 *   counted, and that count pages (`telemetry.content_canary{type: rollup}`).
 * - No identifier survives: trace, span, turn key, tool call, response, approval and decision
 *   ids are simply not dimensions.
 * - Past 35 days a day row is merged upward until every row has at least 5 accounts behind its
 *   market, its model has become its adapter where fewer stand behind it, a tool has become its
 *   family, and founders' and synthetic rows sit apart at cell level.
 */
import { z } from "zod";
import { legalCounterMetrics } from "../audit/retention";
import { histogramOf, merge, mergeAll } from "./histogram";
import type { Histogram } from "./histogram";
import { isTelemetryCode } from "./sanitize";
import {
  availabilityTargets,
  goodForTarget,
  pointMatchesTarget,
  sloTargets,
} from "./slo";
import type { AvailabilityTarget, SloTarget } from "./slo";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
const loadBucketMs = 15 * minuteMs;

/** Safety, abuse and injection signals: hourly only, like the legal counters (3.2, D9). */
const safetyMetrics = [
  "abuse.guard",
  "injection.flagged",
  "output_guard.hits",
] as const;

/** Names that never go into a minute rollup. Their hourly rows come straight from raw points. */
export const hourlyOnlyMetrics: ReadonlySet<string> = new Set([
  ...legalCounterMetrics,
  ...safetyMetrics,
]);

/** The legal counters keep their hourly rows 5 years, and get no day rows at all. */
export const legalCounters: ReadonlySet<string> = new Set(legalCounterMetrics);

const clockedPrefixes = [
  "resource.",
  "network.",
  "db.",
  "queue.",
  "host.",
  "load.",
] as const;
const clockedNames: ReadonlySet<string> = new Set([
  "browser.open",
  "browser.memory_bytes",
  "browser.kills",
  // The machine runners' states, read by the scheduler once a minute (6.4), and whether one
  // refuses new machines for want of a disk measurement (147, B2V22).
  "compute.machines",
  "compute.disk_unmeasured",
]);

/**
 * Series a sampler writes once a minute whatever happens (OV30). Their raw points last 3 days,
 * since the rollups carry them on and a quiet stack would otherwise fill the table.
 */
export function isClockedMetric(name: string) {
  return (
    clockedNames.has(name) ||
    clockedPrefixes.some((prefix) => name.startsWith(prefix))
  );
}

export const floorTo = {
  minute: (at: number) => Math.floor(at / minuteMs) * minuteMs,
  hour: (at: number) => Math.floor(at / hourMs) * hourMs,
  day: (at: number) => Math.floor(at / dayMs) * dayMs,
  load: (at: number) => Math.floor(at / loadBucketMs) * loadBucketMs,
} as const;

export const tierMs = {
  minute: minuteMs,
  hour: hourMs,
  day: dayMs,
  load: loadBucketMs,
} as const;

/** A UTC day as `YYYY-MM-DD`. */
export function utcDay(at: number) {
  return new Date(floorTo.day(at)).toISOString().slice(0, 10);
}

/** One key for a set of codes, the same whatever order they came in. Absent and null are one. */
export function canonicalKey(
  record: Readonly<Record<string, string | null | undefined>>
) {
  return JSON.stringify(
    Object.entries(record)
      .flatMap(([name, value]) =>
        value === undefined || value === null ? [] : [[name, value] as const]
      )
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
}

/**
 * The closed lists a rollup checks against, assembled by the composition root from config, the
 * registry and the plane. A lookup that answers undefined means that label or dimension has no
 * list of its own, and the code pattern alone stands for it.
 */
/** A closed list: a set, or a table whose `*` entries cover a prefix, such as the tools'. */
export interface CodeList {
  has(value: string): boolean;
}

export interface ClosedLists {
  /** A metric label's list: some are the same for every metric, `type` differs by metric. */
  readonly label: (metric: string, label: string) => CodeList | undefined;
  readonly dimension: (dimension: SpanRollupDimension) => CodeList | undefined;
  /** A tool's family (`config/usage.ts`), mapped here so no span carries one. */
  readonly familyOf: (toolName: string) => string | undefined;
}

/** Nothing but the pattern, for a caller with no lists to hand, such as an old test. */
export const patternOnly: ClosedLists = Object.freeze({
  label: () => undefined,
  dimension: () => undefined,
  familyOf: () => undefined,
});

/** A label or attribute value as rows hold it: a code is a string, and nothing else is one. */
const codeValueSchema = z.string();
const finiteNumberSchema = z.number();

/** The value as a code, or undefined when it is not even a string. */
function codeOf(value: SpanAttributeValue | null | undefined) {
  const parsed = codeValueSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function passes(value: string, list: CodeList | undefined) {
  return isTelemetryCode(value) && (list === undefined || list.has(value));
}

/** A point's labels with every value that fails its list dropped, and how many did. */
export function cleanLabels(
  metric: string,
  labels: Readonly<Record<string, string>>,
  lists: ClosedLists
) {
  const clean: Record<string, string> = {};
  let suspect = 0;
  for (const [label, value] of Object.entries(labels)) {
    const code = codeOf(value);
    if (code === undefined || !passes(code, lists.label(metric, label))) {
      suspect += 1;
      continue;
    }
    clean[label] = code;
  }
  return { labels: clean, suspect };
}

/** What a span rollup is keyed by besides its name and time (3.4). */
export const spanRollupDimensions = [
  "market",
  "population",
  "channel",
  "port",
  "adapter",
  "model",
  "route",
  "stage",
  "work",
  "toolName",
  "family",
  "effectClass",
  "outcome",
  "errorTag",
  "finishReason",
  "cache",
] as const;
export type SpanRollupDimension = (typeof spanRollupDimensions)[number];
export type SpanDims = Readonly<Record<SpanRollupDimension, string | null>>;

/** Dimensions a span carries under their own name. */
const sameNamed: ReadonlySet<SpanRollupDimension> = new Set([
  "market",
  "population",
  "channel",
  "port",
  "adapter",
  "model",
  "route",
  "stage",
  "work",
] as const);

/** Dimensions a span carries under another name. */
const renamed: Readonly<Partial<Record<SpanRollupDimension, string>>> = {
  toolName: "tool_name",
  effectClass: "effect_class",
  finishReason: "finish_reason",
};

/**
 * Where each dimension comes from on a span, if it is read from one at all. `family`, `cache`,
 * `outcome` and `errorTag` are worked out here.
 */
function attributeOf(dimension: SpanRollupDimension) {
  return sameNamed.has(dimension) ? dimension : renamed[dimension];
}

/** What a stored span's attribute can be (`telemetry_spans.attributes`). */
type SpanAttributeValue = string | number | boolean;

export interface RawSpan {
  readonly name: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: string;
  readonly errorTag: string | null;
  readonly attributes: Readonly<Record<string, SpanAttributeValue>>;
}

function numberAttribute(
  attributes: Readonly<Record<string, SpanAttributeValue>>,
  name: string
) {
  const parsed = finiteNumberSchema.safeParse(attributes[name]);
  return parsed.success ? parsed.data : undefined;
}

/**
 * A span's codes, each checked against its list. A span that never said its population is
 * `none`. `cache` is `cold` for a model call that read no cached tokens, else `warm` (F15).
 */
export function spanDimsOf(span: RawSpan, lists: ClosedLists) {
  let suspect = 0;
  const checked = (
    dimension: SpanRollupDimension,
    value: SpanAttributeValue | null | undefined
  ) => {
    if (value === undefined || value === null) return null;
    const code = codeOf(value);
    if (code === undefined || !passes(code, lists.dimension(dimension))) {
      suspect += 1;
      return null;
    }
    return code;
  };
  const dims: Record<SpanRollupDimension, string | null> = {
    market: null,
    population: null,
    channel: null,
    port: null,
    adapter: null,
    model: null,
    route: null,
    stage: null,
    work: null,
    toolName: null,
    family: null,
    effectClass: null,
    outcome: null,
    errorTag: null,
    finishReason: null,
    cache: null,
  };
  for (const dimension of spanRollupDimensions) {
    const attribute = attributeOf(dimension);
    if (attribute)
      dims[dimension] = checked(dimension, span.attributes[attribute]);
  }
  dims.population ??= "none";
  dims.outcome = checked("outcome", span.outcome);
  dims.errorTag = checked("errorTag", span.errorTag);
  if (dims.toolName !== null)
    dims.family = lists.familyOf(dims.toolName) ?? null;
  if (span.name === "model.call") {
    const cached = numberAttribute(span.attributes, "cached_tokens") ?? 0;
    dims.cache = cached > 0 ? "warm" : "cold";
  }
  return { dims, suspect };
}

export interface MetricAggregate {
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly histogram: Histogram;
}

/** Count, sum, ends and histogram of some values. Undefined for none. */
export function aggregateValues(
  values: readonly number[]
): MetricAggregate | undefined {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return undefined;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const value of finite) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  return {
    count: finite.length,
    sum,
    min,
    max,
    histogram: histogramOf(finite),
  };
}

/** Two aggregates of the same series, as one. The same in any order. */
export function mergeAggregates(
  a: MetricAggregate,
  b: MetricAggregate
): MetricAggregate {
  return {
    count: a.count + b.count,
    sum: a.sum + b.sum,
    min: Math.min(a.min, b.min),
    max: Math.max(a.max, b.max),
    histogram: merge(a.histogram, b.histogram),
  };
}

export interface SpanAggregate {
  readonly count: number;
  readonly duration: MetricAggregate;
  readonly ttftCount: number;
  readonly ttft: Histogram;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costMicros: number;
  readonly costUnknown: number;
}

/** What a group of spans adds up to: counts, a duration histogram, first tokens, tokens, money. */
export function aggregateSpans(
  spans: readonly RawSpan[]
): SpanAggregate | undefined {
  const duration = aggregateValues(
    spans.map((span) => Math.max(0, span.durationMs))
  );
  if (!duration) return undefined;
  const ttfts: number[] = [];
  const total = {
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    costMicros: 0,
    costUnknown: 0,
  };
  for (const span of spans) {
    const ttft = numberAttribute(span.attributes, "ttft_ms");
    if (ttft !== undefined) ttfts.push(Math.max(0, ttft));
    total.inputTokens += numberAttribute(span.attributes, "input_tokens") ?? 0;
    total.cachedTokens +=
      numberAttribute(span.attributes, "cached_tokens") ?? 0;
    total.outputTokens +=
      numberAttribute(span.attributes, "output_tokens") ?? 0;
    total.reasoningTokens +=
      numberAttribute(span.attributes, "reasoning_tokens") ?? 0;
    total.costMicros += numberAttribute(span.attributes, "cost_micros") ?? 0;
    if (span.attributes.cost_unknown === true) total.costUnknown += 1;
  }
  return {
    count: spans.length,
    duration,
    ttftCount: ttfts.length,
    ttft: histogramOf(ttfts),
    ...total,
  };
}

export function mergeSpanAggregates(
  a: SpanAggregate,
  b: SpanAggregate
): SpanAggregate {
  return {
    count: a.count + b.count,
    duration: mergeAggregates(a.duration, b.duration),
    ttftCount: a.ttftCount + b.ttftCount,
    ttft: mergeAll([a.ttft, b.ttft]),
    inputTokens: a.inputTokens + b.inputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    costMicros: a.costMicros + b.costMicros,
    costUnknown: a.costUnknown + b.costUnknown,
  };
}

/** The fewest accounts behind a market's day, or a model's, before it may stand on its own. */
const mergeUpFloor = 5;

/** Founders and synthetic accounts are never merged into anyone else (3.4). */
const keptApart: ReadonlySet<string> = new Set(["founder", "synthetic"]);

/** Where a merged market goes when it stands alone: at cell level, or into the rest. */
const mergedMarket = { apart: "cell", rest: "rest" } as const;

export interface MergeUpLookups {
  /** Active accounts in a market that day, from `kpi_daily`. Undefined: not known. */
  readonly accountsOn: (day: string, market: string) => number | undefined;
  /** Accounts behind one model's calls that day, from `cost_daily`. Undefined: not known. */
  readonly accountsForModel: (
    day: string,
    market: string,
    adapter: string,
    model: string
  ) => number | undefined;
}

/** Nothing is known, so everything merges: the fail-closed reading. */
export const nothingKnown: MergeUpLookups = Object.freeze({
  accountsOn: () => undefined,
  accountsForModel: () => undefined,
});

function marketAfterMerge(
  day: string,
  market: string,
  population: string | null | undefined,
  lookups: MergeUpLookups
) {
  if (population && keptApart.has(population)) return mergedMarket.apart;
  // Work no person asked for has nobody behind it to single out.
  if (market === "deployment") return market;
  return (lookups.accountsOn(day, market) ?? 0) >= mergeUpFloor
    ? market
    : mergedMarket.rest;
}

function keepsModel(
  day: string,
  market: string | undefined,
  adapter: string | undefined,
  model: string,
  lookups: MergeUpLookups
) {
  if (!market || !adapter) return false;
  return (
    (lookups.accountsForModel(day, market, adapter, model) ?? 0) >= mergeUpFloor
  );
}

/** A metric day row's labels past 35 days (OV20). */
export function mergedUpLabels(
  labels: Readonly<Record<string, string>>,
  day: string,
  lookups: MergeUpLookups
) {
  const merged = { ...labels };
  const { market, model, adapter, population } = labels;
  if (market !== undefined) {
    merged.market = marketAfterMerge(day, market, population, lookups);
  }
  if (
    model !== undefined &&
    !keepsModel(day, market, adapter, model, lookups)
  ) {
    delete merged.model;
  }
  return merged;
}

/** A span day row's codes past 35 days: a tool becomes its family as well. */
export function mergedUpDims(
  dims: SpanDims,
  day: string,
  lookups: MergeUpLookups
): SpanDims {
  const market =
    dims.market === null
      ? null
      : marketAfterMerge(day, dims.market, dims.population, lookups);
  const model =
    dims.model !== null &&
    keepsModel(
      day,
      dims.market ?? undefined,
      dims.adapter ?? undefined,
      dims.model,
      lookups
    )
      ? dims.model
      : null;
  return { ...dims, market, model, toolName: null };
}

export interface RawPoint {
  readonly name: string;
  readonly value: number;
  readonly labels: Readonly<Record<string, string>>;
  readonly at: number;
}

export interface SloCount {
  readonly objective: string;
  readonly market: string;
  readonly population: string;
  readonly good: number;
  readonly total: number;
}

function addCount(
  counts: Map<string, SloCount>,
  objective: string,
  market: string | undefined,
  population: string | undefined,
  good: boolean
) {
  const row = {
    objective,
    market: market ?? "none",
    population: population ?? "none",
  };
  const key = canonicalKey(row);
  const before = counts.get(key);
  counts.set(key, {
    ...row,
    good: (before?.good ?? 0) + (good ? 1 : 0),
    total: (before?.total ?? 0) + 1,
  });
}

/**
 * Good and total for every objective, from one minute's points and spans. A latency sample is
 * good at or under its target. A span is good unless its outcome is one its target counts bad.
 */
export function sloCountsOf(
  points: readonly RawPoint[],
  spans: readonly RawSpan[],
  latency: readonly SloTarget[] = sloTargets,
  availability: readonly AvailabilityTarget[] = availabilityTargets
): readonly SloCount[] {
  const counts = new Map<string, SloCount>();
  for (const point of points) {
    for (const target of latency) {
      if (!pointMatchesTarget(target, point)) continue;
      addCount(
        counts,
        target.id,
        point.labels.market,
        point.labels.population,
        goodForTarget(target, point.value)
      );
    }
  }
  for (const span of spans) {
    for (const target of availability) {
      if (span.name !== target.span) continue;
      const market = codeOf(span.attributes.market);
      const population = codeOf(span.attributes.population);
      addCount(
        counts,
        target.id,
        market !== undefined && isTelemetryCode(market) ? market : undefined,
        population !== undefined && isTelemetryCode(population)
          ? population
          : undefined,
        !target.bad.some((outcome) => outcome === span.outcome)
      );
    }
  }
  return [...counts.values()];
}
