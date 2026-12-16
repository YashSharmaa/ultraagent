/**
 * What a gated call makes hangs off a span that is written (WSS12). The gate's watch writes a span
 * for a port that has one (`search.query`, `connector.call`) and hands the call a control whose
 * trace names that span as the parent. A port with none of its own (the content screen, whose guard
 * checks are each a `model.call`) used to be handed a parent too, a fresh id nobody ever wrote, so
 * every guard check of a search's results screened inside `web_search` hung off nothing in the
 * v0.33.33 gate's trace. Now such a call's spans hang off the caller's own parent, the tool's span,
 * as the search beside them does.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { createMeter } from "../metering";
import type { TelemetryHub } from "../telemetry";
import { createCallWatches } from "../watch";

interface Written {
  readonly name: string;
  readonly spanId: string | undefined;
  readonly parentSpanId: string | undefined;
}

const toolSpan = "7".repeat(16);

function watching() {
  const spans: Written[] = [];
  let ids = 0;
  const telemetry: TelemetryHub = {
    newTraceId: () => "0".repeat(32),
    newSpanId: () => {
      ids += 1;
      return String(ids).padStart(16, "0");
    },
    span: (input) => {
      spans.push({
        name: input.name,
        spanId: input.spanId,
        parentSpanId: input.parentSpanId,
      });
    },
    metric: () => undefined,
    flush: () => Promise.resolve(),
  };
  const meter = createMeter({
    now: () => 1_700_000_000_000,
    telemetry,
    pricing: () => undefined,
    write: () => Promise.resolve(),
    onError: () => undefined,
    onRefused: () => undefined,
    spendConfig: () => undefined,
  });
  const watches = createCallWatches({
    telemetry,
    meter,
    now: () => 1_700_000_000_000,
    cell: () => undefined,
  });
  return { spans, watches, meter };
}

/** A tool's call inside a person's turn, as `turnStack` hands it to a port. */
const ctl: Ctl = {
  market: "us",
  signal: new AbortController().signal,
  trace: {
    traceId: "a".repeat(32),
    turnKey: "turn-1",
    toolCallId: "call_1",
    parentSpanId: toolSpan,
  },
};

/** One guard check, as the guard's adapter accounts it on the control it was handed. */
function guardCheck(on: Ctl) {
  on.account?.({
    kind: "model",
    state: "finished",
    model: "guard",
    route: "screen",
    attempt: "first",
    inputTokens: 10,
    outputTokens: 1,
    startedAt: 1_699_999_999_000,
  });
}

describe("what a gated call makes hangs off a written span (WSS12)", () => {
  it("a port with no span of its own: its guard checks hang off the tool's span, not off nothing", async () => {
    const { spans, watches, meter } = watching();
    const watch = watches.watch({
      span: undefined,
      port: "content-screen",
      adapter: "openai-guard",
      ctl,
      policyVersion: "test",
      billed: true,
    });
    expect(watch.ctl.trace?.parentSpanId).toBe(toolSpan);
    await watch.run(() => {
      guardCheck(watch.ctl);
      return Promise.resolve();
    });
    watch.finish();
    await meter.flush();
    const checks = spans.filter((span) => span.name === "model.call");
    expect(checks).toHaveLength(1);
    expect(checks.map((span) => span.parentSpanId)).toEqual([toolSpan]);
    // No span of the watch's own, so nothing else was written.
    expect(spans.map((span) => span.name)).toEqual(["model.call"]);
  });

  it("a port with a span: what it makes hangs off that span, which is written, off the tool's", async () => {
    const { spans, watches, meter } = watching();
    const watch = watches.watch({
      span: "search.query",
      port: "search",
      adapter: "brave",
      ctl,
      policyVersion: "test",
      billed: true,
    });
    await watch.run(() => {
      guardCheck(watch.ctl);
      return Promise.resolve();
    });
    watch.finish();
    await meter.flush();
    const search = spans.find((span) => span.name === "search.query");
    const call = spans.find((span) => span.name === "model.call");
    expect(search?.parentSpanId).toBe(toolSpan);
    expect(search?.spanId).toBeDefined();
    expect(call?.parentSpanId).toBe(search?.spanId);
    // Every parent is the tool's span or a span written here: nothing hangs off nothing.
    const written = new Set([toolSpan, ...spans.map((span) => span.spanId)]);
    expect(spans.filter((span) => !written.has(span.parentSpanId))).toEqual([]);
  });
});
