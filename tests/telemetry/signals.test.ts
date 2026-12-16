/**
 * Nothing is dropped in silence (observability plan 3.2): a full buffer counts what it lets go,
 * a refused batch is counted as well as said, every vendor 4xx is counted by its status from a
 * closed list, and only our own key's 401, 402 or 403 opens the vendor-account incident (OV12).
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import { adapterRegistry } from "@compose/registry";
import { BackgroundRows } from "@compose/telemetry";
import { createCallWatches, refusalTag, watchedFetch } from "@compose/watch";
import type { Meter } from "@compose/metering";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import { searchFoundNothing } from "@core/ports/search";
import { notHandled } from "@core/ports/video-links";
import controlPlane from "@config/control-plane";
import type { MetricPoint, TelemetryFields } from "@core/ports/telemetry";

function hubWithSink(fail: { metrics: number }) {
  const written: MetricPoint[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: () => undefined,
    production: false,
    onObservabilityError: () => undefined,
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (points) => {
        if (fail.metrics > 0) {
          fail.metrics -= 1;
          return Promise.reject(new Error("down"));
        }
        written.push(...points);
        return Promise.resolve();
      },
    },
  });
  return { telemetry: composition.telemetry, written };
}

describe("the hub", () => {
  it("counts what a full buffer lets go, and sends the count with the next batch", async () => {
    const { telemetry, written } = hubWithSink({ metrics: 0 });
    for (let i = 0; i < 20_005; i += 1) telemetry.metric("turn.delivered", i);
    await telemetry.flush();
    const dropped = written.filter(
      (point) => point.name === "telemetry.dropped"
    );
    expect(dropped).toEqual([
      expect.objectContaining({ value: 5, labels: { type: "point" } }),
    ]);
    expect(
      written.filter((point) => point.name === "turn.delivered")
    ).toHaveLength(20_000);
  });

  it("counts a batch our own database refused, and keeps the batch to try again", async () => {
    const fail = { metrics: 1 };
    const { telemetry, written } = hubWithSink(fail);
    telemetry.metric("turn.delivered", 1);
    await telemetry.flush();
    expect(written).toHaveLength(0);
    await telemetry.flush();
    expect(written.map((point) => point.name).toSorted()).toEqual([
      "telemetry.export_failed",
      "turn.delivered",
    ]);
    expect(
      written.find((point) => point.name === "telemetry.export_failed")?.labels
    ).toEqual({ adapter: "db" });
  });
});

describe("a bounded buffer of rows", () => {
  it("says how many it let go", async () => {
    let dropped = 0;
    const gate = Promise.withResolvers<undefined>();
    const rows = new BackgroundRows<number>(
      async () => {
        await gate.promise;
      },
      () => undefined,
      3,
      (count) => {
        dropped += count;
      }
    );
    rows.add([1]);
    rows.add([2, 3, 4, 5]);
    expect(dropped).toBe(1);
    gate.resolve(undefined);
    await rows.flush();
  });
});

/** A hub that keeps each metric's name and labels, for the wire watch to write to. */
function telemetryRecorder() {
  const points: { name: string; labels: TelemetryFields }[] = [];
  return {
    points,
    telemetry: () => ({
      newTraceId: () => "a".repeat(32),
      newSpanId: () => "b".repeat(16),
      span: () => undefined,
      flush: () => Promise.resolve(),
      metric: (name: string, _value: number, labels: TelemetryFields = {}) => {
        points.push({ name, labels });
      },
    }),
  };
}

/** A vendor answering this status, with words in its body that must never reach a label. */
function answering(status: number) {
  return () =>
    Promise.resolve(
      new Response('{"error":"words a vendor sent"}', { status })
    );
}

describe("the wire watch", () => {
  it("names every 4xx by its status from a closed list, and never its body", async () => {
    expect(refusalTag(404)).toBe("status_404");
    expect(refusalTag(413)).toBe("status_413");
    expect(refusalTag(418)).toBe("status_4xx");
    const { points, telemetry } = telemetryRecorder();
    for (const status of [400, 404, 418, 429, 500]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One status at a time.
      await watchedFetch({
        fetch: answering(status),
        adapter: "openai",
        telemetry,
      })("https://api.vendor.example/v1");
    }
    expect(
      points
        .filter((point) => point.name === "vendor.refusals")
        .map((point) => point.labels.error_tag)
    ).toEqual(["status_400", "status_404", "status_4xx", "status_429"]);
    expect(
      points.filter((point) => point.name === "vendor.errors")
    ).toHaveLength(1);
    expect(JSON.stringify(points)).not.toContain("words a vendor sent");
  });

  // RAP11: a 403 opens it only where the adapter's own mapper reads a 403 as our key refused.
  it("opens the account path on our own key's 401 or 402, a 403 only where the adapter reads it as the key's, and only there", async () => {
    const refused: string[] = [];
    const { telemetry } = telemetryRecorder();
    for (const forbiddenIsTheKey of [false, true]) {
      for (const status of [401, 402, 403, 404]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One status at a time.
        await watchedFetch({
          fetch: answering(status),
          adapter: "brave",
          telemetry,
          onAccountRefused: (market) => {
            refused.push(
              `${String(status)}:${market}${forbiddenIsTheKey ? ":key" : ""}`
            );
          },
          forbiddenIsTheKey,
        })("https://api.vendor.example/v1");
      }
    }
    expect(refused).toEqual([
      "401:deployment",
      "402:deployment",
      "401:deployment:key",
      "402:deployment:key",
      "403:deployment:key",
    ]);
  });

  it("counts nothing for our own code reading a page someone named", async () => {
    const { points, telemetry } = telemetryRecorder();
    await watchedFetch({
      fetch: answering(404),
      adapter: "own-reader",
      telemetry,
      countRefusals: false,
    })("https://site.example/missing");
    expect(points).toHaveLength(0);
  });
});

describe("a vendor's error, counted once (AL5)", () => {
  const meter: Meter = {
    account: () => undefined,
    spendState: () => Promise.reject(new Error("Not read here.")),
    aheadMicros: () => {
      throw new Error("Not read here.");
    },
    flush: () => Promise.resolve(),
  };

  /** One call through the gate's watch, on a wire that answers as `wire` says. */
  async function oneCall(
    wire: typeof fetch,
    after: (response: Response) => never | Response
  ) {
    const { points, telemetry } = telemetryRecorder();
    const hub = telemetry();
    const watches = createCallWatches({
      telemetry: hub,
      meter,
      now: Date.now,
      cell: () => undefined,
    });
    const watch = watches.watch({
      span: "search.query",
      port: "search",
      adapter: "brave",
      ctl: { market: "in", signal: new AbortController().signal },
      policyVersion: "test",
      billed: true,
    });
    const watched = watchedFetch({ fetch: wire, adapter: "brave", telemetry });
    try {
      await watch.run(async () =>
        after(await watched("https://api.search.example/v1"))
      );
      watch.finish();
    } catch (cause) {
      watch.fail(cause);
    }
    return points.filter((point) => point.name === "vendor.errors");
  }

  it("counts a call that timed out on the wire once, with its market", async () => {
    const errors = await oneCall(
      () => Promise.reject(new DOMException("timed out", "TimeoutError")),
      (response) => response
    );
    expect(errors).toEqual([
      {
        name: "vendor.errors",
        labels: { market: "in", adapter: "brave", error_tag: "TimeoutError" },
      },
    ]);
  });

  it("counts a 5xx once, by its status", async () => {
    const errors = await oneCall(answering(503), () => {
      throw new PortError("search.unreachable", "The vendor failed.");
    });
    expect(errors.map((point) => point.labels.error_tag)).toEqual([
      "status_503",
    ]);
  });

  it("counts a failure after a good answer once, at the port", async () => {
    const errors = await oneCall(answering(200), () => {
      throw new PortError("search.unparsed", "The answer did not parse.");
    });
    expect(errors.map((point) => point.labels.error_tag)).toEqual([
      "search.unparsed",
    ]);
  });

  it("counts nothing for a search that found nothing, which is an answer (RS5)", async () => {
    const errors = await oneCall(answering(200), () => {
      throw new PortError(searchFoundNothing, "Search found nothing.", {
        retryable: true,
      });
    });
    expect(errors).toEqual([]);
  });

  /** One call through the gate's watch that ends with `cause` and makes no request at all. */
  function noCall(cause: Error) {
    const { points, telemetry } = telemetryRecorder();
    const watch = createCallWatches({
      telemetry: telemetry(),
      meter,
      now: Date.now,
      cell: () => undefined,
    }).watch({
      span: "search.query",
      port: "search",
      adapter: "simulated",
      ctl: { market: "in", signal: new AbortController().signal },
      policyVersion: "test",
      billed: false,
    });
    watch.fail(cause);
    return points.filter((point) => point.name === "vendor.errors");
  }

  // Found by the soak (decision LS16): neither reaches a vendor, and each paged AL5 on its own.
  it("counts nothing for a video link an adapter does not read, so the next is asked", () => {
    expect(noCall(notHandled("https://shop.example/list"))).toEqual([]);
  });

  it("counts nothing for an operation an adapter does not have, refused before any call", () => {
    expect(noCall(new PortUnsupportedError("simulated", "drawing"))).toEqual(
      []
    );
  });

  it("still counts an adapter's own failure that made no call", () => {
    expect(
      noCall(new PortError("search.unparsed", "Nothing could be read."))
    ).toEqual([
      {
        name: "vendor.errors",
        labels: {
          market: "in",
          adapter: "simulated",
          error_tag: "search.unparsed",
        },
      },
    ]);
  });
});
