/**
 * The calls a day to someone's own mailbox, by consumer (round 7, R7-7): the gate's watch, the one
 * place that sees every request an adapter puts on the wire, counts each call's requests as one
 * `mail.calls` point labelled with the consumer the call served (`ctl.consumer`), `turn` where a
 * person's turn made it, and `other` where nothing said. This is the counter round 7's measure is
 * read from (about 950 background calls a person a day before, about 150 after). Through the real
 * hub and its sanitizer, on a fake Gmail; every message is made up, and nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import { adapterRegistry } from "@compose/registry";
import { createCallWatches, watchedFetch } from "@compose/watch";
import type { Meter } from "@compose/metering";
import type { Ctl } from "@core/ports/common";
import type { PortId } from "@core/control-plane/types";
import type { MetricPoint } from "@core/ports/telemetry";
import controlPlane from "@config/control-plane";
import { vendorCalls } from "@config/settings";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { fakeGmailWithLimits } from "@tests/helpers/fake-gmail-limits";

const meter: Meter = {
  account: () => undefined,
  spendState: () => Promise.reject(new Error("Not read here.")),
  aheadMicros: () => {
    throw new Error("Not read here.");
  },
  flush: () => Promise.resolve(),
};

function hub() {
  const points: MetricPoint[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: () => undefined,
    production: false,
    onObservabilityError: () => undefined,
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  return { telemetry: composition.telemetry, points };
}

/** One search of `messages` through the gate's watch, as a gated call makes it. */
async function searchThrough(input: {
  readonly ctl: Ctl;
  readonly port?: PortId;
  readonly messages?: number;
  readonly failAfter?: number;
}) {
  const { telemetry, points } = hub();
  let served = 0;
  const fake = fakeGmailWithLimits({
    messages: input.messages ?? 3,
    script: () => {
      served += 1;
      return input.failAfter !== undefined && served > input.failAfter
        ? new Response(null, { status: 500 })
        : undefined;
    },
  });
  const watch = createCallWatches({
    telemetry,
    meter,
    now: Date.now,
    cell: () => undefined,
  }).watch({
    span: "connector.call",
    port: input.port ?? "mail",
    adapter: "google-mail",
    ctl: input.ctl,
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
    // No tries again: a failed request fails the call, with no wait.
    vendorCalls: { ...vendorCalls, attempts: 1 },
  });
  await watch
    .run(() =>
      port.search(
        {
          access: { accessToken: "ya29.fake" },
          text: "in:inbox",
          maxResults: input.messages ?? 3,
        },
        watch.ctl
      )
    )
    .then(
      () => {
        watch.finish();
        return undefined;
      },
      (cause: unknown) => {
        watch.fail(cause);
        return undefined;
      }
    );
  await telemetry.flush();
  return {
    calls: points.filter(({ name }) => name === "mail.calls"),
    wire: fake.seen.length,
  };
}

const base = { market: "us", signal: new AbortController().signal };

describe("the calls to someone's own mailbox, by consumer (R7-7)", () => {
  it("counts every request a reply watch's search put on the wire, as the reply watch's", async () => {
    const { calls, wire } = await searchThrough({
      ctl: { ...base, consumer: "reply" },
      messages: 3,
    });
    // One list and one read of each message.
    expect(wire).toBe(4);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.value).toBe(4);
    expect(calls[0]?.labels.kind).toBe("reply");
    expect(calls[0]?.labels.market).toBe("us");
  });

  it("names a person's turn's call `turn`, and a call nothing named `other`", async () => {
    const turn = await searchThrough({
      ctl: {
        ...base,
        trace: { traceId: "c".repeat(32), population: "founder" },
      },
    });
    expect(turn.calls[0]?.labels.kind).toBe("turn");
    const unnamed = await searchThrough({ ctl: base });
    expect(unnamed.calls[0]?.labels.kind).toBe("other");
  });

  it("counts the requests of a call that failed part way", async () => {
    const { calls, wire } = await searchThrough({
      ctl: { ...base, consumer: "help" },
      messages: 3,
      failAfter: 2,
    });
    expect(wire).toBeGreaterThanOrEqual(3);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.value).toBe(wire);
    expect(calls[0]?.labels.kind).toBe("help");
  });

  it("counts nothing for a call on another port", async () => {
    const { calls } = await searchThrough({
      ctl: { ...base, consumer: "reply" },
      port: "calendar",
    });
    expect(calls).toEqual([]);
  });
});
