/**
 * A send stopped by its own time limit is named as that (2026-11-30). On a live bot a reply
 * whose send ran out of time read as `unexpected` on its `delivery.say` span and was dropped from
 * the counters: the Bot API adapter's `telegram.aborted` was on no namespace, and a timeout and a
 * cancel said the same. Through the gate's watch and the real hub: a send its timer stopped is
 * `channel.timeout`, one stopped before that is `channel.aborted`, each on the span and on
 * `vendor.errors`, and the operator API shows both by name. Made-up values only.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { CodeTally } from "@app/ops/api/v1/answers/codes";
import type { Meter } from "@compose/metering";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { createCallWatches } from "@compose/watch";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";

const meter: Meter = {
  account: () => undefined,
  spendState: () => Promise.reject(new Error("Not read here.")),
  aheadMicros: () => {
    throw new Error("Not read here.");
  },
  flush: () => Promise.resolve(),
};

async function sendThrough(ctl: Ctl, cause: unknown) {
  const points: MetricPoint[] = [];
  const spans: SpanRecord[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: () => undefined,
    production: false,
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
  const { telemetry } = composition;
  const watch = createCallWatches({
    telemetry,
    meter,
    now: Date.now,
    cell: () => undefined,
  }).watch({
    span: "delivery.say",
    port: "channel",
    adapter: "telegram",
    ctl,
    policyVersion: "test",
    billed: false,
  });
  watch.fail(cause);
  await telemetry.flush();
  return {
    span: spans.find((span) => span.name === "delivery.say"),
    errors: points.filter((point) => point.name === "vendor.errors"),
    canaries: points.filter(
      (point) => point.name === "telemetry.content_canary"
    ),
  };
}

const trace = { traceId: "a".repeat(32) };

describe("a send that was stopped", () => {
  it("names a send its own timer stopped as a timeout, on the span and the counter", async () => {
    const signal = AbortSignal.timeout(0);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    const { span, errors, canaries } = await sendThrough(
      { market: "au", signal, trace },
      new PortError("telegram.aborted", "The call was cancelled.")
    );
    expect(span?.errorTag).toBe("channel.timeout");
    expect(errors.map((point) => point.labels.error_tag)).toEqual([
      "channel.timeout",
    ]);
    expect(canaries).toEqual([]);
  });

  it("names a send stopped before its time ran out as aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { span, errors } = await sendThrough(
      { market: "au", signal: controller.signal, trace },
      new PortError("telegram.aborted", "The call was cancelled.")
    );
    expect(span?.errorTag).toBe("channel.aborted");
    expect(errors.map((point) => point.labels.error_tag)).toEqual([
      "channel.aborted",
    ]);
  });

  it("names a send past its deadline as a timeout", async () => {
    const { span } = await sendThrough(
      {
        market: "au",
        signal: new AbortController().signal,
        deadlineAt: Date.now() - 1,
        trace,
      },
      new PortError("linq.aborted", "The send was cancelled.")
    );
    expect(span?.errorTag).toBe("channel.timeout");
  });

  it("keeps the vendor's own tag on every other failure, now on its list", async () => {
    const { span, canaries } = await sendThrough(
      { market: "au", signal: new AbortController().signal, trace },
      new PortError("telegram.forbidden", "The bot was blocked.")
    );
    expect(span?.errorTag).toBe("telegram.forbidden");
    expect(canaries).toEqual([]);
  });

  it("shows both codes by name on the console", () => {
    const tally = new CodeTally();
    expect(tally.shown("error_tag", "channel.timeout", controlPlane)).toBe(
      "channel.timeout"
    );
    expect(tally.shown("error_tag", "channel.aborted", controlPlane)).toBe(
      "channel.aborted"
    );
    expect(tally.suppressed).toBe(0);
  });
});
