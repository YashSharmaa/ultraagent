/**
 * BW25, through the real meter and telemetry hub with the production closed lists: a content
 * screen's guard call, metered under its own route `screen`, keeps that route on its `model.call`
 * span and on its cost points, and trips no content canary or unknown attribute (each pages, AL8).
 * On 4 December one chat made 1,749 such calls.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { screenRoute } from "@core/ports/content-screen";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import { readEverySignoff } from "@tests/helpers/compliance";

describe("a content screen's guard call on the meter (BW25)", () => {
  it("keeps its route on the span and the points, and pages nobody", async () => {
    const spans: SpanRecord[] = [];
    const points: MetricPoint[] = [];
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      readSignoffs: readEverySignoff,
      now: Date.now,
      readEnv: () => undefined,
      onObservabilityError: () => undefined,
      telemetrySink: {
        writeSpans: (written) => {
          spans.push(...written);
          return Promise.resolve();
        },
        writeMetrics: (written) => {
          points.push(...written);
          return Promise.resolve();
        },
      },
    });
    const startedAt = Date.now() - 400;
    composition.meter.account(
      {
        kind: "model",
        route: screenRoute,
        model: "gpt-6-luna",
        attempt: "first",
        startedAt,
        endedAt: Date.now(),
        state: "finished",
        inputTokens: 900,
        outputTokens: 1,
      },
      {
        port: "content-screen",
        adapter: "openai-guard",
        ctl: {
          market: "us",
          signal: new AbortController().signal,
          trace: { traceId: "d".repeat(32), turnKey: "task:job-1" },
        },
      }
    );
    await composition.flushObservability();
    const call = spans.find(({ name }) => name === "model.call");
    expect(call?.attributes.route).toBe(screenRoute);
    expect(
      points
        .filter(({ name }) => name === "cost.spend_micros")
        .map(({ labels }) => labels.route)
    ).toEqual([screenRoute]);
    expect(
      points
        .filter(
          ({ name }) =>
            name === "telemetry.content_canary" ||
            name === "telemetry.unknown_attribute"
        )
        .map(({ name, labels }) => [name, labels.type])
    ).toEqual([]);
  });
});
