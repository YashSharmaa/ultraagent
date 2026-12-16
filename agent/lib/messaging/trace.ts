/**
 * Per-turn timing, off the critical path. A write here is never awaited by a person
 * and never fails a turn: it holds stage times and closed-set tags, not content.
 */
import { productionComposition } from "@compose/production";
import type { AuditEventInput } from "@core/audit/events";
import type { CallTrace } from "@core/ports/common";
import type {
  SpanAttributes,
  SpanName,
  SpanOutcome,
} from "@core/ports/telemetry";
import { failureCodeOf } from "@core/telemetry/failure-places";
import { failureTagOf } from "@core/telemetry/sanitize";
import { rootSpanIdOf } from "@core/telemetry/trace";
import { db } from "@db";
import { recordTurnProgress } from "@db/services/messaging";
import { currentTrace } from "./trace-scope";

// The scope itself lives beside the registry's tool wrapper, which puts every tool call in its
// trace (BW21); it is the same scope, read and entered the same way from here.
export { currentTrace, toolSpanId, withTrace } from "./trace-scope";

/**
 * Report a problem with a code, never a message, because a message can carry content. It is
 * counted as well (`ops.failure`, by the place's code from `core/telemetry/failure-places.ts`
 * and the cause's tag), so a place that keeps failing pages (AL17), and the line carries the
 * trace's random id, so it can be found beside its spans (observability plan 3.2, 3.11).
 */
export function logFailure(where: string, cause: unknown) {
  // From a closed list (R19): an exception class or a code a person's own code made up never
  // names itself here, as a class name or a code would read as one.
  const tag = failureTagOf(cause);
  const trace = currentTrace();
  console.error(
    `[messaging] ${where} failed: ${cause instanceof Error ? tag : "unknown"}${trace ? ` trace=${trace.traceId}` : ""}`
  );
  try {
    productionComposition.telemetry.metric("ops.failure", 1, {
      type: failureCodeOf(where),
      error_tag: tag,
      population: trace?.population,
    });
  } catch {
    // Counting a failure must never be one, and must never come back here.
  }
}

/** A trace must never be the reason a turn failed. */
function quietly(work: () => void) {
  try {
    work();
  } catch (cause) {
    logFailure("telemetry", cause);
  }
}

/** One per inbound message, made where the webhook arrives. */
export function newTraceId() {
  return productionComposition.telemetry.newTraceId();
}

/** A span that has already finished. It carries no words: names and codes only. */
export function traceSpan(
  name: SpanName,
  input: {
    readonly startedAt: number;
    readonly endedAt?: number | undefined;
    readonly outcome?: SpanOutcome | undefined;
    readonly errorTag?: string | undefined;
    readonly spanId?: string | undefined;
    readonly parentSpanId?: string | undefined;
    readonly attributes?: SpanAttributes | undefined;
    readonly trace?: CallTrace | undefined;
  }
) {
  const trace = input.trace ?? currentTrace();
  if (!trace) return;
  quietly(() => {
    productionComposition.telemetry.span({
      traceId: trace.traceId,
      spanId: input.spanId,
      parentSpanId:
        input.parentSpanId ??
        trace.parentSpanId ??
        (name === "turn" ? undefined : rootSpanIdOf(trace.traceId)),
      name,
      startedAt: input.startedAt,
      durationMs: (input.endedAt ?? Date.now()) - input.startedAt,
      outcome: input.outcome ?? "ok",
      errorTag: input.errorTag,
      // Every span inside a trace carries its population (OV26), and never the person (OV27).
      attributes: {
        turn_key: trace.turnKey,
        population: trace.population,
        // Inside a tool's call, the call it was part of, so a step is found beside its call.
        tool_call_id: trace.toolCallId,
        ...input.attributes,
      },
    });
  });
}

/** How long this took and how it ended, whichever that was. */
export async function during<T>(
  name: SpanName,
  attributes: SpanAttributes,
  work: () => Promise<T>
) {
  const startedAt = Date.now();
  try {
    const result = await work();
    traceSpan(name, { startedAt, attributes });
    return result;
  } catch (cause) {
    traceSpan(name, {
      startedAt,
      attributes,
      outcome: "failed",
      // A span of our own work, so the same closed list as a log line (R19).
      errorTag: failureTagOf(cause),
    });
    throw cause;
  }
}

/** Traces whose root span is a turn's to write, when that turn ends on whichever replica. */
const heldForTurn = new WeakSet<CallTrace>();

/** A turn's end writes this trace's root now, or whatever dispatched it says otherwise. */
export function holdTraceRootForTurn() {
  const trace = currentTrace();
  if (trace) heldForTurn.add(trace);
}

/**
 * A message answered with no turn still has a root, so no span on it hangs off nothing: a
 * decline, a step of getting in, a refused card, a person at their ceiling.
 */
export function closeTraceWithoutTurn(input: {
  readonly startedAt: number;
  readonly outcome?: SpanOutcome | undefined;
  readonly errorTag?: string | undefined;
  readonly attributes: SpanAttributes;
}) {
  const trace = currentTrace();
  if (!trace || heldForTurn.has(trace)) return;
  traceSpan("turn", { ...input, spanId: rootSpanIdOf(trace.traceId) });
}

type MetricArguments = Parameters<
  typeof productionComposition.telemetry.metric
>;

/**
 * A metric, with nothing about who. Inside a trace it says the trace's population (OV26), a
 * group and never a person, unless the caller said one itself.
 */
export function traceMetric(
  name: MetricArguments[0],
  value: MetricArguments[1],
  labels: MetricArguments[2] = {},
  at?: MetricArguments[3]
) {
  const population = currentTrace()?.population;
  quietly(() => {
    productionComposition.telemetry.metric(
      name,
      value,
      population === undefined || Object.hasOwn(labels, "population")
        ? labels
        : { ...labels, population },
      at
    );
  });
}

/** How long a stop took to hold, from when they say they sent it. A clock can be off. */
export function noteStopHeld(
  channel: string,
  occurredAt: string,
  kind?: "proactive"
) {
  const sentAt = Date.parse(occurredAt);
  if (Number.isNaN(sentAt)) return;
  traceMetric("channel.opt_out_latency", Math.max(0, Date.now() - sentAt), {
    channel,
    kind,
  });
}

/**
 * On the record, for what has happened or only read something. It never holds up a person
 * and never throws: a failure is loud in the logs and counted as a gap by the ledger itself.
 */
export function auditLater(event: AuditEventInput) {
  quietly(() => {
    void productionComposition.ledger
      .record({ traceId: currentTrace()?.traceId, ...event })
      .catch((cause: unknown) => {
        logFailure("audit", cause);
      });
  });
}

/** On a turn whose words turned out to be part of a card, and are gone. */
export const cardTakenTag = "card_taken";

/** On a turn that asked something, and they said no. */
export const deniedTag = "denied";

/**
 * The per-call marks a turn with more than one model call writes again (a held reply's re-run, a
 * step after a tool), whose first write the row keeps as well, under its own name, in the same
 * update (decision BOB5). The later write still wins under the mark's own name, so every reader of
 * today's names reads as before. A row written before these existed has no `first_*` key, which a
 * reader takes as not measured, never as zero (the standing rule, requests-b2 plan additions).
 */
const firstWriteKept: ReadonlyMap<string, string> = new Map([
  ["eve_model_started", "first_eve_model_started"],
  ["model_request", "first_model_request"],
  ["model_first_text", "first_model_first_text"],
  ["model_finished", "first_model_finished"],
]);

export function recordStage(turnKey: string, stage: string, at = Date.now()) {
  const first = firstWriteKept.get(stage);
  const stages = { [stage]: at };
  void recordTurnProgress(
    db,
    turnKey,
    first === undefined ? { stages } : { stages, firstStages: { [first]: at } }
  ).catch((cause: unknown) => {
    logFailure("trace", cause);
  });
}

export function recordTag(turnKey: string, tag: string, value: string) {
  void recordTurnProgress(db, turnKey, { tags: { [tag]: value } }).catch(
    (cause: unknown) => {
      logFailure("trace", cause);
    }
  );
}

/**
 * Stage times for a turn that has no row yet. They are held here until a burst has
 * been claimed and the row exists, and written straight through after that.
 */
export class TurnStages {
  readonly #stages = new Map<string, number>();
  #turnKey: string | undefined;

  constructor(webhookAt: number) {
    this.#stages.set("webhook", webhookAt);
  }

  mark(stage: string) {
    const at = Date.now();
    this.#stages.set(stage, at);
    if (this.#turnKey) recordStage(this.#turnKey, stage, at);
    return at;
  }

  /** Everything so far, for the new row. Later marks write through to it. */
  attach(turnKey: string) {
    this.#turnKey = turnKey;
    return Object.fromEntries(this.#stages);
  }
}
