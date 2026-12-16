/**
 * Spans and metrics on their way out. Nothing here is ever awaited by a person: a record goes
 * into a bounded buffer and a timer takes it from there, so a telemetry outage costs records
 * and never a turn. What goes out has been through the allow-list, and each adapter only
 * receives what concerns a market whose data policy lets it.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  adapterHoldsUnmarketed,
  adapterServesMarket,
  deploymentAdapters,
} from "@core/telemetry/deployment";
import {
  closeWorkspaceLabels,
  closeWorkspaceSpan,
} from "@core/telemetry/compute";
import { closeCounterLabels, closeCounterSpan } from "@core/telemetry/counters";
import { closeEqLabels } from "@core/telemetry/eq";
import {
  errorTagOf,
  isTelemetryCode,
  sanitizeAttributes,
  sanitizeLabels,
} from "@core/telemetry/sanitize";
import { ownEntry } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import type { ClosedLists, SpanRollupDimension } from "@core/telemetry/rollup";
import type { Ctl } from "@core/ports/common";
import type {
  MetricLabels,
  MetricName,
  MetricPoint,
  SpanName,
  SpanAttributes,
  SpanOutcome,
  SpanRecord,
  TelemetryFields,
  TelemetryPort,
} from "@core/ports/telemetry";

const maxBufferedSpans = 5000;
const maxBufferedPoints = 20_000;
const flushAfterMs = 1000;
/** A kill changes the policy version, so it applies at once. This is for what time changes. */
const adapterCacheMs = 60_000;

interface SpanInput {
  readonly traceId: string;
  readonly spanId?: string | undefined;
  readonly parentSpanId?: string | undefined;
  readonly name: SpanName;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: SpanOutcome;
  readonly errorTag?: string | undefined;
  /** Dropped and counted if it is not on the allow-list, or could hold someone's words. */
  readonly attributes?: TelemetryFields | undefined;
}

export interface TelemetryHub {
  newTraceId(): string;
  newSpanId(): string;
  span(input: SpanInput): void;
  metric(
    name: MetricName,
    value: number,
    labels?: TelemetryFields,
    at?: number
  ): void;
  /** Wait until what has been recorded so far has been offered to every adapter. */
  flush(): Promise<void>;
}

export interface TelemetryOptions {
  /** Nowhere to write, as in a test about something else: nothing here costs anything. */
  readonly discard?: boolean | undefined;
  readonly now: () => number;
  readonly world: () => Promise<PolicyWorld>;
  readonly port: (adapter: string) => TelemetryPort;
  /**
   * Every label's and every span dimension's closed list (`closedListsFor`, decision LA6): a value
   * off its list is dropped where it is written and counted, as the rollups would drop it later.
   */
  readonly lists?: ClosedLists | undefined;
  /** The code only. A message can carry anything. */
  readonly onExportError?:
    | ((adapter: string, code: string) => void)
    | undefined;
}

/**
 * A point's labels against their lists (decision LA6). A label with no list of its own here is one
 * a family's own closer above has already held to its list.
 */
function closeListedLabels(
  name: string,
  labels: MetricLabels,
  lists: ClosedLists | undefined
) {
  if (!lists) return { clean: labels, offList: 0 };
  let offList = 0;
  const kept: [string, string][] = [];
  for (const [label, given] of Object.entries(labels)) {
    // A label left out is not a label at all.
    const value = z.string().safeParse(given);
    if (!value.success) continue;
    if (lists.label(name, label)?.has(value.data) === false) {
      offList += 1;
      continue;
    }
    kept.push([label, value.data]);
  }
  return { clean: Object.fromEntries(kept), offList };
}

/** The span attributes a rollup reads as one of its dimensions, by the dimension they are. */
const dimensionOfAttribute = {
  market: "market",
  population: "population",
  channel: "channel",
  port: "port",
  adapter: "adapter",
  model: "model",
  route: "route",
  stage: "stage",
  work: "work",
  tool_name: "toolName",
  effect_class: "effectClass",
  finish_reason: "finishReason",
} as const satisfies Readonly<Record<string, SpanRollupDimension>>;

/**
 * A span's dimensions against their lists (decision LA6): an attribute off its dimension's list is
 * dropped, and an error tag off its own becomes `unexpected`, each counted.
 */
function closeListedSpan(
  attributes: SpanAttributes,
  errorTag: string | undefined,
  lists: ClosedLists | undefined
) {
  if (!lists) return { clean: attributes, errorTag, offList: 0 };
  let offList = 0;
  const kept: [string, string | number | boolean | undefined][] = [];
  for (const [name, value] of Object.entries(attributes)) {
    const dimension = ownEntry<SpanRollupDimension>(dimensionOfAttribute, name);
    const list =
      dimension === undefined ? undefined : lists.dimension(dimension);
    // A dimension holds a code: a number or a flag where one belongs is off its list too.
    const code = z.string().safeParse(value);
    if (list !== undefined && !(code.success && list.has(code.data))) {
      offList += 1;
      continue;
    }
    kept.push([name, value]);
  }
  const tagList = lists.dimension("errorTag");
  const tagOff =
    errorTag !== undefined && tagList !== undefined && !tagList.has(errorTag);
  return {
    clean: Object.fromEntries(kept),
    errorTag: tagOff ? "unexpected" : errorTag,
    offList: offList + (tagOff ? 1 : 0),
  };
}

function marketOf(record: {
  readonly attributes?: TelemetryFields | undefined;
  readonly labels?: MetricLabels | undefined;
}) {
  const parsed = z
    .string()
    .safeParse(record.attributes?.market ?? record.labels?.market);
  return parsed.success ? parsed.data : undefined;
}

/** Which of what is buffered this adapter may have, and the deadline for sending it. */
function exportScope(adapter: string, world: PolicyWorld) {
  const allowed = new Map<string, boolean>();
  const may = (market: string | undefined) => {
    if (market === undefined) return adapterHoldsUnmarketed(world, adapter);
    const known = allowed.get(market);
    if (known !== undefined) return known;
    const answer =
      adapterServesMarket(world, "telemetry", adapter, market) ||
      adapterHoldsUnmarketed(world, adapter);
    allowed.set(market, answer);
    return answer;
  };
  const ctl: Ctl = {
    market: "deployment",
    signal: AbortSignal.timeout(15_000),
  };
  return { may, ctl };
}

export function createTelemetryHub(options: TelemetryOptions): TelemetryHub {
  const { now } = options;
  let spans: SpanRecord[] = [];
  let points: MetricPoint[] = [];
  /**
   * What a full buffer had to let go since the last batch (3.2). They are counted, and the counts
   * ride on the next batch, because a point added to a full buffer would only push out another.
   */
  const dropped = { span: 0, point: 0 };
  /**
   * Batches an adapter refused, since the last drain began. They go out at the start of the next
   * one and never inside the loop that saw them, so an adapter that refuses every batch costs
   * one point a drain and can never keep a drain going by itself.
   */
  const refusedBy = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let draining: Promise<void> | undefined;
  /** Asking every market about every adapter is too much for each flush on a busy process. */
  let known:
    | {
        readonly policyVersion: string;
        readonly until: number;
        readonly adapters: readonly string[];
      }
    | undefined;

  const adaptersFor = (world: PolicyWorld) => {
    if (known?.policyVersion === world.policyVersion && now() < known.until) {
      return known.adapters;
    }
    const adapters = deploymentAdapters(world, "telemetry");
    known = {
      policyVersion: world.policyVersion,
      until: now() + adapterCacheMs,
      adapters,
    };
    return adapters;
  };

  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, flushAfterMs);
    // Nothing should stay alive just for this.
    timer.unref();
  };

  const metric: TelemetryHub["metric"] = (name, value, labels = {}, at) => {
    if (options.discard) return;
    const sanitized = sanitizeLabels(labels);
    // The workspace's own names take only values from their lists: a file's or a package's name
    // reads as a code to the pattern (HX140).
    const closed = closeWorkspaceLabels(name, sanitized.clean);
    // The EQ round's names likewise: a mode or a reason someone gave must never ride on a point
    // (EQ17), so each `eq.*` label takes only a value from its list.
    const eq = closeEqLabels(name, closed.clean);
    // And the beta-gate round's (IN12): each label of its names takes only a value from its list.
    const counter = closeCounterLabels(name, eq.clean);
    // And every other name's labels, against the lists the rollups hold them to (LA6).
    const listed = closeListedLabels(name, counter.clean, options.lists);
    const unknownNames =
      sanitized.unknownNames +
      closed.notAllowed +
      eq.notAllowed +
      counter.notAllowed;
    const suspectValues =
      sanitized.suspectValues +
      closed.offList +
      eq.offList +
      counter.offList +
      listed.offList;
    points.push({ name, value, labels: listed.clean, at: at ?? now() });
    if (unknownNames > 0) {
      points.push({
        name: "telemetry.unknown_attribute",
        value: unknownNames,
        labels: { type: name },
        at: now(),
      });
    }
    if (suspectValues > 0) {
      points.push({
        name: "telemetry.content_canary",
        value: suspectValues,
        labels: { type: name },
        at: now(),
      });
    }
    if (points.length > maxBufferedPoints) {
      dropped.point += points.length - maxBufferedPoints;
      points = points.slice(-maxBufferedPoints);
    }
    schedule();
  };

  /** The drops since the last batch, as points of their own, and the counts back to zero. */
  const dropCounts = (): MetricPoint[] => {
    const counted = (["span", "point"] as const).flatMap((type) =>
      dropped[type] > 0
        ? [
            {
              name: "telemetry.dropped" as const,
              value: dropped[type],
              labels: { type },
              at: now(),
            },
          ]
        : []
    );
    dropped.span = 0;
    dropped.point = 0;
    return counted;
  };

  async function drain() {
    for (const [adapter, count] of refusedBy) {
      points.push({
        name: "telemetry.export_failed",
        value: count,
        labels: { adapter },
        at: now(),
      });
    }
    refusedBy.clear();
    /* oxlint-disable eslint/no-await-in-loop -- Spans and metrics go in order, one batch at a time. */
    while (
      spans.length > 0 ||
      points.length > 0 ||
      dropped.span > 0 ||
      dropped.point > 0
    ) {
      const spanBatch = spans;
      const pointBatch = [...points, ...dropCounts()];
      spans = [];
      points = [];
      const world = await options.world();
      const adapters = adaptersFor(world);
      const failures = await Promise.all(
        adapters.map(async (adapter) => {
          const { may, ctl } = exportScope(adapter, world);
          const port = options.port(adapter);
          try {
            await port.exportSpans(
              spanBatch.filter((span) => may(marketOf(span))),
              ctl
            );
            await port.exportMetrics(
              pointBatch.filter((point) => may(marketOf(point))),
              ctl
            );
            return false;
          } catch (cause) {
            options.onExportError?.(adapter, errorTagOf(cause));
            // Counted as well as said (3.2): a line in a log pages nobody, a count does (AL14).
            refusedBy.set(adapter, (refusedBy.get(adapter) ?? 0) + 1);
            return adapterHoldsUnmarketed(world, adapter);
          }
        })
      );
      // Our own database is the record, so what it could not take goes round again. A
      // collector that is down loses what it missed, and a bound keeps memory flat, and
      // whatever the bound lets go is counted.
      if (failures.some(Boolean)) {
        const retrySpans = [...spanBatch, ...spans];
        const retryPoints = [...pointBatch, ...points];
        dropped.span += Math.max(0, retrySpans.length - maxBufferedSpans);
        dropped.point += Math.max(0, retryPoints.length - maxBufferedPoints);
        spans = retrySpans.slice(-maxBufferedSpans);
        points = retryPoints.slice(-maxBufferedPoints);
        schedule();
        return;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  function flush(): Promise<void> {
    draining ??= drain()
      .catch((cause: unknown) => {
        options.onExportError?.("all", errorTagOf(cause));
      })
      .finally(() => {
        draining = undefined;
      });
    return draining;
  }

  return {
    newTraceId: () => randomBytes(16).toString("hex"),
    newSpanId: () => randomBytes(8).toString("hex"),
    span(input) {
      if (options.discard) return;
      const sanitized = sanitizeAttributes(input.attributes ?? {});
      // A tag is a code or `unexpected` (HX141): the database refuses anything else, and with it
      // the whole batch, and a workspace span's tag is from its own list.
      const coded =
        input.errorTag === undefined || isTelemetryCode(input.errorTag);
      const workspace = closeWorkspaceSpan(
        input.name,
        sanitized.clean,
        coded ? input.errorTag : "unexpected"
      );
      // The beta-gate round's attributes, each on its own spans and closed by list or shape (IN13).
      const counted = closeCounterSpan(input.name, workspace.clean);
      // And every dimension a rollup reads, the model, stage, finish reason and error tag among
      // them, against its list (LA6).
      const closed = closeListedSpan(
        counted.clean,
        workspace.errorTag,
        options.lists
      );
      const unknownNames =
        sanitized.unknownNames + workspace.notAllowed + counted.notAllowed;
      const suspectValues =
        sanitized.suspectValues +
        workspace.offList +
        counted.offList +
        closed.offList +
        (coded ? 0 : 1);
      spans.push({
        traceId: input.traceId,
        spanId: input.spanId ?? randomBytes(8).toString("hex"),
        parentSpanId: input.parentSpanId,
        name: input.name,
        startedAt: input.startedAt,
        durationMs: Math.max(0, input.durationMs),
        outcome: input.outcome,
        errorTag: closed.errorTag,
        attributes: closed.clean,
      });
      if (spans.length > maxBufferedSpans) {
        dropped.span += spans.length - maxBufferedSpans;
        spans = spans.slice(-maxBufferedSpans);
      }
      if (unknownNames > 0) {
        metric("telemetry.unknown_attribute", unknownNames, {
          type: input.name,
        });
      }
      if (suspectValues > 0) {
        metric("telemetry.content_canary", suspectValues, { type: input.name });
      }
      schedule();
    },
    metric,
    flush,
  };
}

/**
 * A batch writer that wrote some rows and then failed: `left` holds the rows not written yet, so
 * only they wait for the next try and no row is written twice (finding 262).
 */
export class PartialWrite<TRow> extends Error {
  readonly left: readonly TRow[];

  constructor(left: readonly TRow[], cause: unknown) {
    super("A batch was written in part.", { cause });
    this.name = "PartialWrite";
    this.left = left;
  }
}

/**
 * Rows that must not hold anything up: a bounded buffer that drains in the background. Past its
 * bound it lets the oldest go, and says how many through `onDrop`, so a cost or delivery row is
 * never lost in silence (`telemetry.dropped`, observability plan 3.2).
 */
export class BackgroundRows<TRow> {
  readonly #write: (rows: readonly TRow[]) => Promise<void>;
  readonly #onError: (cause: unknown) => void;
  readonly #limit: number;
  readonly #onDrop: ((count: number) => void) | undefined;
  #buffer: TRow[] = [];
  #draining: Promise<void> | undefined;

  constructor(
    write: (rows: readonly TRow[]) => Promise<void>,
    onError: (cause: unknown) => void,
    limit = 5000,
    onDrop?: (count: number) => void
  ) {
    this.#write = write;
    this.#onError = onError;
    this.#limit = limit;
    this.#onDrop = onDrop;
  }

  #bound() {
    const over = this.#buffer.length - this.#limit;
    if (over <= 0) return;
    this.#buffer = this.#buffer.slice(-this.#limit);
    this.#onDrop?.(over);
  }

  add(rows: readonly TRow[]) {
    if (rows.length === 0) return;
    this.#buffer.push(...rows);
    this.#bound();
    void this.flush();
  }

  flush(): Promise<void> {
    this.#draining ??= this.#drain().finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #drain() {
    /* oxlint-disable eslint/no-await-in-loop -- One batch at a time, so a failure keeps its place. */
    while (this.#buffer.length > 0) {
      const batch = this.#buffer;
      this.#buffer = [];
      try {
        await this.#write(batch);
      } catch (cause) {
        // A writer that says how far it got puts back only what it did not write.
        const partial = cause instanceof PartialWrite ? cause : undefined;
        const left = partial ? new Set<unknown>(partial.left) : undefined;
        const unwritten = left ? batch.filter((row) => left.has(row)) : batch;
        this.#buffer = [...unwritten, ...this.#buffer];
        this.#bound();
        this.#onError(partial ? partial.cause : cause);
        return;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }
}
