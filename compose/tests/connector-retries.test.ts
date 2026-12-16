/**
 * What a connector call's span says after the Google rate-limit fix (GRL3, GRL5), through the real
 * hub and its sanitizer: `retry_count` is the retries made, `wire_calls` every request, and
 * `vendor_reason` Google's reason as a closed code, with no word of a vendor's body anywhere. The
 * founders' trace of 2026-11-17 read `retry_count 10` for ten message reads and no retry at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createComposition } from "@compose/stack";
import { adapterRegistry } from "@compose/registry";
import { createCallWatches, watchedFetch } from "@compose/watch";
import type { Meter } from "@compose/metering";
import { vendorCallDefaults } from "@core/ports/pacing";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import controlPlane from "@config/control-plane";
import { vendorCalls } from "@config/settings";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { fakeGmailWithLimits, limited } from "@tests/helpers/fake-gmail-limits";
import type { FakeGmailOptions } from "@tests/helpers/fake-gmail-limits";

const meter: Meter = {
  account: () => undefined,
  spendState: () => Promise.reject(new Error("Not read here.")),
  aheadMicros: () => {
    throw new Error("Not read here.");
  },
  flush: () => Promise.resolve(),
};

function hub() {
  const spans: SpanRecord[] = [];
  const points: MetricPoint[] = [];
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
  return { telemetry: composition.telemetry, spans, points };
}

/** One inbox read through the gate's watch and wire watch, on a fake Gmail that limits. */
async function inboxRead(options: FakeGmailOptions, maxResults: number) {
  const { telemetry, spans, points } = hub();
  const fake = fakeGmailWithLimits(options);
  const watch = createCallWatches({
    telemetry,
    meter,
    now: Date.now,
    cell: () => undefined,
  }).watch({
    span: "connector.call",
    port: "mail",
    adapter: "google-mail",
    ctl: {
      market: "us",
      signal: new AbortController().signal,
      trace: { traceId: "c".repeat(32), population: "founder" },
    },
    policyVersion: "test",
    billed: false,
  });
  const port = mailGoogleDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: watchedFetch({
      fetch: fake.fetch,
      adapter: "google-mail",
      telemetry: () => telemetry,
    }),
    vendorCalls,
  });
  const read = watch
    .run(() =>
      port.search(
        { access: { accessToken: "ya29.fake" }, text: "in:inbox", maxResults },
        watch.ctl
      )
    )
    .then(
      (found) => {
        watch.finish();
        return found;
      },
      (cause: unknown) => {
        watch.fail(cause);
        return undefined;
      }
    );
  await vi.runAllTimersAsync();
  const found = await read;
  await telemetry.flush();
  const span = spans.find((each) => each.name === "connector.call");
  return { fake, found, span, spans, points };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse("2026-11-17T09:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a connector call's span (pass line e)", () => {
  it("counts the retries it made as retry_count, and every request as wire_calls", async () => {
    const { fake, found, span } = await inboxRead(
      { messages: 10, concurrent: 4, perWindow: 6 },
      10
    );
    expect(found).toHaveLength(10);
    const limitedCount = fake.limitedCount();
    expect(limitedCount).toBeGreaterThanOrEqual(2);
    expect(span?.outcome).toBe("ok");
    expect(span?.attributes.retry_count).toBe(limitedCount);
    expect(span?.attributes.wire_calls).toBe(fake.seen.length);
    expect(span?.attributes.wire_calls).toBe(11 + limitedCount);
    expect(span?.attributes.vendor_reason).toBe("rate_user");
  });

  it("has no retry_count for ten reads that were never turned away", async () => {
    const { span } = await inboxRead({ messages: 10, concurrent: 10 }, 10);
    expect(span?.attributes.retry_count).toBeUndefined();
    expect(span?.attributes.wire_calls).toBe(11);
  });
});

describe("Google's reason and nothing it said (pass line d, telemetry)", () => {
  it("puts the reason on a failed span as a closed code, and the planted words nowhere", async () => {
    const { span, spans, points } = await inboxRead(
      {
        messages: 1,
        script: () => limited("userRateLimitExceeded", 1),
      },
      1
    );
    expect(span?.outcome).toBe("failed");
    expect(span?.errorTag).toBe("connector.rate_limited");
    expect(span?.attributes.vendor_reason).toBe("rate_user");
    expect(span?.attributes.retry_count).toBe(vendorCallDefaults.attempts - 1);
    const written = JSON.stringify({ spans, points });
    expect(written).not.toContain("heron");
    expect(written).not.toContain("PLANTED");
  });
});

describe("the settings file and the adapters' own fallback", () => {
  it("are the same pacing", () => {
    expect({
      inFlight: vendorCalls.inFlight,
      attempts: vendorCalls.attempts,
      firstWaitMs: vendorCalls.firstWaitMs,
      longestWaitMs: vendorCalls.longestWaitMs,
    }).toEqual(vendorCallDefaults);
  });
});
