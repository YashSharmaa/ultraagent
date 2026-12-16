/**
 * Trace ids and how a turn's recorded stage times become spans and metrics. Any replica can
 * finish a turn, so nothing here depends on state in a process: the root span's id comes
 * from the trace id, and the times come from the turn's own row.
 */
import type { MetricLabels, MetricName, SpanName } from "../ports/telemetry";

/** Every process can name a trace's root without being told. */
export function rootSpanIdOf(traceId: string) {
  return traceId.slice(16);
}

/** A stage this code marks on a turn, and the span each pair of marks stands for. */
const stageSpans: readonly {
  readonly name: SpanName;
  readonly stage: string;
  readonly from: string;
  readonly to: string;
}[] = [
  {
    name: "triage.decide",
    stage: "decide",
    from: "triage_started",
    to: "triage_done",
  },
  {
    name: "triage.decide",
    stage: "race",
    from: "triage_started",
    to: "triage_race",
  },
  {
    name: "burst.wait",
    stage: "window",
    from: "burst_started",
    to: "burst_closed",
  },
  {
    name: "disclosure.decide",
    stage: "first_bubble",
    from: "burst_closed",
    to: "disclosure",
  },
  {
    name: "media.normalize",
    stage: "burst",
    from: "disclosure",
    to: "media_ready",
  },
  { name: "turn.dispatch", stage: "send", from: "dispatched", to: "accepted" },
];

export interface StageSpan {
  readonly name: SpanName;
  readonly stage: string;
  readonly startedAt: number;
  readonly durationMs: number;
}

/** Every stage this turn reached. A stage it never reached has nothing to say. */
export function stageSpansOf(
  stages: Readonly<Record<string, number>>
): readonly StageSpan[] {
  return stageSpans.flatMap(
    ({ name, stage, from, to }): readonly StageSpan[] => {
      const startedAt = stages[from];
      const endedAt = stages[to];
      if (startedAt === undefined || endedAt === undefined) return [];
      return endedAt < startedAt
        ? []
        : [{ name, stage, startedAt, durationMs: endedAt - startedAt }];
    }
  );
}

/** What kind of turn this was, for the targets in section 6. */
export type TurnKind = "tool_free" | "one_tool" | "tools" | "voice";

export interface TurnMetric {
  readonly name: MetricName;
  readonly value: number;
  readonly labels: MetricLabels;
}

function since(
  stages: Readonly<Record<string, number>>,
  from: string,
  to: string
) {
  const start = stages[from];
  const end = stages[to];
  return start === undefined || end === undefined || end < start
    ? undefined
    : end - start;
}

/**
 * Section 6's numbers for one turn, in milliseconds from the webhook arriving. The first
 * text a model produced is the framework's own mark when there is one, because that is what
 * the framework took and so what a person could have seen.
 */
export function turnMetricsOf(input: {
  readonly stages: Readonly<Record<string, number>>;
  readonly kind: TurnKind;
  readonly labels: MetricLabels;
  /** What the turn's own tools took, which section 6's target for a tool turn leaves out. */
  readonly toolMs?: number | undefined;
}): readonly TurnMetric[] {
  const { stages, kind, labels, toolMs = 0 } = input;
  const metrics: TurnMetric[] = [];
  const add = (
    name: MetricName,
    value: number | undefined,
    extra: MetricLabels = {}
  ) => {
    if (value !== undefined) {
      metrics.push({ name, value, labels: { ...labels, ...extra } });
    }
  };
  const webhookAt = stages.webhook;
  if (webhookAt !== undefined) {
    for (const [stage, at] of Object.entries(stages)) {
      if (stage !== "webhook" && at >= webhookAt) {
        add("turn.stage.duration", at - webhookAt, { stage });
      }
    }
  }
  add("presence.latency", since(stages, "webhook", "typing"));
  add("reaction.latency", since(stages, "webhook", "reaction"));
  add(
    "turn.ttft",
    since(stages, "webhook", "eve_first_text") ??
      since(stages, "webhook", "model_first_text"),
    { kind }
  );
  const delivered = since(stages, "webhook", "delivered");
  add("turn.delivered", delivered, { kind });
  if (delivered !== undefined && (kind === "one_tool" || kind === "tools")) {
    // A search done ahead of the model is a tool too, and shows only in these two stages.
    const lookup = since(stages, "lookup_started", "lookup_done") ?? 0;
    add(
      "turn.delivered_beside_tools",
      Math.max(0, delivered - toolMs - lookup),
      { kind }
    );
  }
  return metrics;
}

/** One or more tool calls make it tool work. A voice note's target is its own. */
export function turnKindOf(input: {
  readonly toolCalls: number;
  readonly voice: boolean;
}): TurnKind {
  if (input.voice && input.toolCalls === 0) return "voice";
  if (input.toolCalls === 0) return "tool_free";
  return input.toolCalls === 1 ? "one_tool" : "tools";
}
