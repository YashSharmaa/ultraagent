/**
 * The accounting seam with join J2 and the workspace's machines (observability plan 6.3 and 6.4):
 * a cost row carries what it served, its population and the person's ref; the `model.call` span
 * carries the first two and never the third; a machine's CPU- and GiB-seconds land on its row; a
 * machine that reported no use is an unknown that counts against a ceiling, never zero; and a cost
 * row a full buffer lets go is counted on `telemetry.dropped`.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { costs } from "@config/costs";
import { contentScreenConfig, costLimits } from "@config/settings";
import type { CallUsage, Ctl } from "@core/ports/common";
import type { TelemetryFields } from "@core/ports/telemetry";
import { seedPrompts } from "@tests/helpers/prompts";
import { openaiGuardDefinition } from "@adapters/content-screen/openai-guard/definition";
import { isSpendGuardedPort } from "../gate";
import { billedToUs, createMeter } from "../metering";
import type { CostLedgerRow } from "../metering";
import { closedListsFor } from "../observability";
import { adapterRegistry } from "../registry";
import type { TelemetryHub } from "../telemetry";

function hub() {
  const metrics: { name: string; value: number; labels: TelemetryFields }[] =
    [];
  const spans: { name: string; attributes: TelemetryFields }[] = [];
  const telemetry: TelemetryHub = {
    newTraceId: () => "0".repeat(32),
    newSpanId: () => "0".repeat(16),
    span: (input) => {
      spans.push({ name: input.name, attributes: { ...input.attributes } });
    },
    metric: (name, value, labels = {}) => {
      metrics.push({ name, value, labels: { ...labels } });
    },
    flush: () => Promise.resolve(),
  };
  return { telemetry, metrics, spans };
}

const trace = {
  traceId: "a".repeat(32),
  turnKey: "turn-1",
  work: "job.code",
  population: "founder",
  personRef: "b".repeat(32),
};
const ctl: Ctl = {
  market: "in",
  signal: new AbortController().signal,
  correlationHash: "c".repeat(32),
  trace,
};

function meterWith(options: {
  readonly write?: (row: CostLedgerRow) => Promise<void>;
  readonly pricing?: (usage: CallUsage) => number | undefined;
}) {
  const seen = hub();
  const rows: CostLedgerRow[] = [];
  const refused: string[] = [];
  const errors: unknown[] = [];
  const meter = createMeter({
    now: () => 1_700_000_000_000,
    telemetry: seen.telemetry,
    pricing: () => options.pricing,
    write:
      options.write ??
      ((row) => {
        rows.push(row);
        return Promise.resolve();
      }),
    onError: (cause) => {
      errors.push(cause);
    },
    onRefused: (reason) => {
      refused.push(reason);
    },
    spendConfig: () => undefined,
  });
  return { meter, rows, refused, errors, ...seen };
}

describe("a cost row and its span (J2)", () => {
  it("carry what the call served and for which group; only the row carries the person", async () => {
    const { meter, rows, spans } = meterWith({ pricing: () => 1234 });
    meter.account(
      {
        kind: "model",
        state: "finished",
        model: "m",
        inputTokens: 10,
        outputTokens: 2,
        startedAt: 1_699_999_999_000,
      },
      { port: "llm", adapter: "openai", ctl }
    );
    await meter.flush();
    expect(rows[0]).toMatchObject({
      work: "job.code",
      population: "founder",
      personRef: "b".repeat(32),
      costMicros: 1234,
    });
    const call = spans.find((span) => span.name === "model.call");
    expect(call?.attributes).toMatchObject({
      work: "job.code",
      population: "founder",
    });
    expect(Object.keys(call?.attributes ?? {})).not.toContain("person_ref");
    expect(JSON.stringify(call?.attributes)).not.toContain("b".repeat(32));
  });
});

describe("the prompt registry's version set (design 7)", () => {
  const set = "ps-0123456789abcdef";

  it("is on the row and the span, from the trace or from the set the turn pinned", async () => {
    const pinned = hub();
    const rows: CostLedgerRow[] = [];
    const meter = createMeter({
      now: () => 1_700_000_000_000,
      telemetry: pinned.telemetry,
      pricing: () => () => 5,
      write: (row) => {
        rows.push(row);
        return Promise.resolve();
      },
      onError: () => undefined,
      onRefused: () => undefined,
      spendConfig: () => undefined,
      artifactSetOf: (turnKey) => (turnKey === "turn-1" ? set : undefined),
    });
    const usage = { kind: "model", state: "finished", model: "m" } as const;
    meter.account(usage, { port: "llm", adapter: "openai", ctl });
    meter.account(usage, {
      port: "llm",
      adapter: "openai",
      ctl: {
        ...ctl,
        trace: {
          ...trace,
          turnKey: "turn-2",
          artifactSet: "ps-fedcba9876543210",
        },
      },
    });
    meter.account(usage, {
      port: "llm",
      adapter: "openai",
      ctl: { ...ctl, trace: { ...trace, turnKey: "turn-3" } },
    });
    await meter.flush();
    expect(rows.map((row) => row.artifactSet)).toEqual([
      set,
      "ps-fedcba9876543210",
      undefined,
    ]);
    expect(
      pinned.spans
        .filter((span) => span.name === "model.call")
        .map((span) => span.attributes.artifact_set)
    ).toEqual([set, "ps-fedcba9876543210", undefined]);
  });
});

describe("a summary of the conversation (CS2)", () => {
  it("is billed as compaction on its row and its span, on the person's window as before", async () => {
    const { meter, rows, spans } = meterWith({ pricing: () => 900 });
    meter.account(
      {
        kind: "model",
        state: "finished",
        model: "m",
        route: "reply",
        attempt: "first",
        work: "compaction",
        inputTokens: 10_500,
        outputTokens: 800,
        startedAt: 1_699_999_990_000,
      },
      { port: "llm", adapter: "openai", ctl }
    );
    await meter.flush();
    expect(rows[0]).toMatchObject({
      work: "compaction",
      route: "reply",
      subjectRef: "c".repeat(32),
      population: "founder",
    });
    expect(
      spans.find((span) => span.name === "model.call")?.attributes
    ).toMatchObject({ work: "compaction", route: "reply", stage: "first" });
  });
});

describe("what a model call carried (CX-COUNT, SENTINEL-RECALL, CS5)", () => {
  it("puts its cache writes, fixed part, unsent tools and tool list's fingerprint on its span", async () => {
    const { meter, spans } = meterWith({ pricing: () => 10 });
    meter.account(
      {
        kind: "model",
        state: "finished",
        model: "m",
        route: "coordinator",
        inputTokens: 60_000,
        cachedInputTokens: 50_000,
        cacheWriteTokens: 9000,
        fixedTokens: 55_600,
        unsentToolTokens: 0,
        toolsFingerprint: "0a1b2c3d",
        outputTokens: 20,
      },
      { port: "llm", adapter: "openai", ctl }
    );
    await meter.flush();
    expect(
      spans.find((span) => span.name === "model.call")?.attributes
    ).toMatchObject({
      cache_write_tokens: 9000,
      fixed_tokens: 55_600,
      unsent_tool_tokens: 0,
      tools_fingerprint: "0a1b2c3d",
    });
  });

  it("counts the work sentinel by the route it was written on, and not a kept claim's re-run", async () => {
    const { meter, metrics } = meterWith({ pricing: () => 10 });
    for (const sentinel of ["work", "kept"] as const) {
      meter.account(
        {
          kind: "model",
          state: "finished",
          model: "m",
          route: "reply",
          attempt: "sentinel",
          sentinel,
          inputTokens: 10,
          outputTokens: 2,
        },
        { port: "llm", adapter: "openai", ctl }
      );
    }
    await meter.flush();
    expect(metrics.filter((point) => point.name === "model.sentinel")).toEqual([
      {
        name: "model.sentinel",
        value: 1,
        labels: { market: "in", route: "reply", population: "founder" },
      },
    ]);
  });
});

describe("a machine on the ledger (6.4)", () => {
  it("is a row of kind compute with its CPU- and GiB-seconds, priced at the cell's rate", async () => {
    const { meter, rows, metrics } = meterWith({
      pricing: (usage) =>
        Math.round(
          (usage.cpuSeconds ?? 0) * 10 + (usage.memoryGbSeconds ?? 0) * 2
        ),
    });
    meter.account(
      {
        kind: "compute",
        state: "finished",
        cpuSeconds: 60,
        memoryGbSeconds: 120,
      },
      { port: "compute", adapter: "compute-pod", ctl }
    );
    await meter.flush();
    expect(rows[0]).toMatchObject({
      kind: "compute",
      port: "compute",
      cpuSeconds: 60,
      memoryGbSeconds: 120,
      costMicros: 840,
      work: "job.code",
    });
    expect(
      metrics.some(
        (point) => point.name === "cost.spend_micros" && point.value === 840
      )
    ).toBe(true);
  });

  it("is an unknown, never zero, when it could not be priced or reported nothing", async () => {
    const { meter, rows, metrics } = meterWith({ pricing: () => undefined });
    meter.account(
      { kind: "compute", state: "finished", cpuSeconds: 30 },
      { port: "compute", adapter: "compute-pod", ctl }
    );
    meter.account(
      { kind: "compute", state: "finished" },
      { port: "compute", adapter: "compute-pod", ctl }
    );
    await meter.flush();
    expect(rows.map((row) => [row.costMicros, row.unknownReason])).toEqual([
      [undefined, "unpriced"],
      [undefined, "usage_not_reported"],
    ]);
    expect(
      metrics.filter((point) => point.name === "cost.unknown_count")
    ).toHaveLength(2);
  });
});

describe("a full buffer", () => {
  it("counts every cost row it had to let go", async () => {
    const stuck = Promise.withResolvers<undefined>();
    const { meter, metrics } = meterWith({
      write: () => stuck.promise,
      pricing: () => 1,
    });
    for (let index = 0; index < 5003; index += 1) {
      meter.account(
        { kind: "search", state: "finished", calls: 1 },
        { port: "search", adapter: "brave", ctl }
      );
    }
    const dropped = metrics.filter(
      (point) => point.name === "telemetry.dropped"
    );
    expect(dropped.reduce((sum, point) => sum + point.value, 0)).toBe(2);
    expect(dropped.every((point) => point.labels.type === "cost_row")).toBe(
      true
    );
    stuck.resolve(undefined);
    await meter.flush();
  });
});

// Finding 262 (cold audit, 2026-11-18): a failed write put the whole batch back, so the rows
// already written before the failure were written again, and a founder's cost counted twice.
describe("a write that fails part way", () => {
  it("writes each row once: only the rows not written yet wait for the next try", async () => {
    const written: (number | undefined)[] = [];
    let tries = 0;
    const { meter } = meterWith({
      write: (row) => {
        tries += 1;
        if (tries === 3) return Promise.reject(new Error("database away"));
        written.push(row.calls);
        return Promise.resolve();
      },
      pricing: () => 1,
    });
    for (const calls of [1, 2, 3]) {
      meter.account(
        { kind: "search", state: "finished", calls },
        { port: "search", adapter: "brave", ctl }
      );
    }
    await meter.flush();
    await meter.flush();
    expect(written).toEqual([1, 2, 3]);
  });
});

/** One app call through the connection service, on a route. */
function app(route: string) {
  return { kind: "app-call", state: "finished", calls: 1, route } as const;
}

/** A refusal as drizzle hands it on: its own error, with the driver's beneath carrying the SQLSTATE. */
function refusedBy(code: string) {
  return new Error("Failed query", {
    cause: Object.assign(new Error("refused"), { code }),
  });
}

// The 2026-11-28 fault (v0.33.19, decisions CMC1 and CMC4): one relayed call's row was refused by
// `cost_daily`'s route check, and since only the rows not written yet wait for the next try
// (finding 262), it stood first in every try after, so no cost row was written again.
describe("a row that can never be written (CMC4, CMC5)", () => {
  it("is set aside once the database refuses it for its own data, and the rows behind it are written", async () => {
    const tried: (number | undefined)[] = [];
    const written: (number | undefined)[] = [];
    const { meter, refused, errors } = meterWith({
      write: (row) => {
        tried.push(row.calls);
        if (row.calls === 2) return Promise.reject(refusedBy("23514"));
        if (row.calls === 3) return Promise.reject(refusedBy("22003"));
        written.push(row.calls);
        return Promise.resolve();
      },
      pricing: () => 1,
    });
    for (const calls of [1, 2, 3, 4]) {
      meter.account(
        { kind: "search", state: "finished", calls },
        { port: "search", adapter: "brave", ctl }
      );
    }
    await meter.flush();
    await meter.flush();
    expect(written).toEqual([1, 4]);
    // Each refused row was tried once, and is never tried again.
    expect(tried).toEqual([1, 2, 3, 4]);
    expect(refused).toEqual(["23514", "22003"]);
    expect(errors).toEqual([]);
  });

  it("is never sent when the database's checks would refuse one of its codes, and the rest go", async () => {
    const { meter, rows, refused } = meterWith({ pricing: () => 1 });
    const apps = { port: "apps", adapter: "composio", ctl } as const;
    // The relayed call's route as v0.33.19 wrote it, and as it is now.
    meter.account(app("managed-other+proxy"), apps);
    meter.account(app("managed-other.proxy"), apps);
    meter.account(
      { kind: "model", state: "finished", model: "family/a model", calls: 1 },
      { port: "llm", adapter: "openai", ctl }
    );
    meter.account(
      { kind: "model", state: "abandoned", reason: "timed out" },
      { port: "llm", adapter: "openai", ctl }
    );
    meter.account(app("own"), {
      ...apps,
      ctl: { ...ctl, market: "__default__" },
    });
    meter.account(app("own"), { ...apps, adapter: "a b" });
    meter.account({ ...app("own"), endedAt: Number.NaN }, apps);
    meter.account(app("own"), apps);
    await meter.flush();
    expect(refused).toEqual([
      "route",
      "model",
      "unknownReason",
      "market",
      "adapter",
      "at",
    ]);
    expect(rows.map((row) => row.route)).toEqual([
      "managed-other.proxy",
      "own",
    ]);
  });

  it("keeps every row for the next try when the failure is not the row's own", async () => {
    let failing: string | undefined = "57P01";
    const written: (number | undefined)[] = [];
    const { meter, refused, errors } = meterWith({
      write: (row) => {
        if (failing !== undefined) {
          return Promise.reject(
            Object.assign(new Error("away"), { code: failing })
          );
        }
        written.push(row.calls);
        return Promise.resolve();
      },
      pricing: () => 1,
    });
    for (const calls of [1, 2]) {
      meter.account(
        { kind: "search", state: "finished", calls },
        { port: "search", adapter: "brave", ctl }
      );
    }
    // A server shutting down, then a serialization failure: each the next try mends.
    await meter.flush();
    failing = "40001";
    await meter.flush();
    expect(written).toEqual([]);
    failing = undefined;
    await meter.flush();
    expect(written).toEqual([1, 2]);
    expect(refused).toEqual([]);
    expect(errors).toHaveLength(2);
  });
});

// Found with the fault (CMC6): a cost point's `route` is held to the model routes (`callLabels`), so
// every app call's price class went off its list and counted a content canary, which pages AL8.
describe("a cost point's labels", () => {
  it("carry a route only for a model call, so an app call's point holds nothing off its lists", async () => {
    const lists = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
    });
    const { meter, rows, metrics } = meterWith({ pricing: () => 700 });
    meter.account(
      {
        kind: "app-call",
        state: "finished",
        calls: 1,
        route: "managed-other.proxy",
      },
      { port: "apps", adapter: "composio", ctl }
    );
    meter.account(
      { kind: "model", state: "finished", route: "reply", inputTokens: 10 },
      { port: "llm", adapter: "openai", ctl }
    );
    await meter.flush();
    const points = metrics.filter((point) => point.name.startsWith("cost."));
    expect(points.map((point) => point.labels.route)).toEqual([
      undefined,
      "reply",
    ]);
    const offList = points.flatMap((point) =>
      Object.entries(point.labels).filter(([label, value]) => {
        const code = z.string().safeParse(value);
        return (
          code.success &&
          lists.label(point.name, label)?.has(code.data) === false
        );
      })
    );
    expect(offList).toEqual([]);
    // The ledger keeps the class.
    expect(rows.map((row) => row.route)).toEqual([
      "managed-other.proxy",
      "reply",
    ]);
  });
});

describe("a hedged call (HEDGE, decision SS3)", () => {
  it("counts each copy as fired and how it ended, by route, and its row says hedge", async () => {
    const { meter, metrics, rows } = meterWith({ pricing: () => 10 });
    for (const hedge of ["won", "lost", "both_hung", undefined] as const) {
      meter.account(
        {
          kind: "model",
          state: hedge === "won" ? "finished" : "abandoned",
          model: "m",
          route: "deep",
          attempt: "hedge",
          hedge,
          inputTokens: 10,
          outputTokens: 2,
        },
        { port: "llm", adapter: "openai", ctl }
      );
    }
    // A first try and a retry are not copies.
    for (const attempt of ["first", "retry"] as const) {
      meter.account(
        {
          kind: "model",
          state: "finished",
          model: "m",
          route: "deep",
          attempt,
          inputTokens: 10,
          outputTokens: 2,
        },
        { port: "llm", adapter: "openai", ctl }
      );
    }
    await meter.flush();
    const hedges = metrics.filter((point) => point.name === "model.hedge");
    const by = (outcome: string) =>
      hedges.filter((point) => point.labels.outcome === outcome).length;
    expect(by("fired")).toBe(4);
    expect(by("won")).toBe(1);
    expect(by("lost")).toBe(1);
    expect(by("both_hung")).toBe(1);
    expect(hedges).toHaveLength(7);
    expect(
      hedges.every(
        (point) =>
          point.labels.route === "deep" &&
          point.labels.market === "in" &&
          point.labels.population === "founder"
      )
    ).toBe(true);
    expect(rows.filter((row) => row.attempt === "hedge")).toHaveLength(4);
  });

  it("counts the screen's hedge on its own route, on the closed lists, from the guard's own rows (GHD)", async () => {
    const lists = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
    });
    const { meter, metrics, rows } = meterWith({ pricing: () => 10 });
    // The real adapter, whose first copy never answers and whose hedge does.
    let calls = 0;
    const send: typeof fetch = (_input, init) => {
      calls += 1;
      if (calls === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: "Safety: Safe\nCategories: None",
                  },
                ],
              },
            ],
            usage: { input_tokens: 900, output_tokens: 9 },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );
    };
    const port = openaiGuardDefinition.create({
      env: { OPENAI_API_KEY: ["sk", "test", "x".repeat(24)].join("-") },
      fetch: send,
      routeFor: () => ({ model: "not-the-guard" }),
      now: () => 0,
      contentScreen: {
        ...contentScreenConfig,
        timeoutMs: 400,
        hedgeAfterMs: 50,
      },
      prompts: () => Promise.resolve(seedPrompts),
    });
    const screened = await port.screen(
      { text: "The museum opens at 9 am.", source: "web_page" },
      {
        ...ctl,
        account: (usage) => {
          meter.account(usage, {
            port: "content-screen",
            adapter: "openai-guard",
            ctl,
          });
        },
      }
    );
    expect(screened.verdict).toBe("clean");
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    await meter.flush();
    const hedges = metrics.filter((point) => point.name === "model.hedge");
    expect(
      hedges.map((point) => [point.labels.outcome, point.labels.route])
    ).toEqual([
      ["fired", "screen"],
      ["won", "screen"],
    ]);
    expect(lists.label("model.hedge", "route")?.has("screen")).toBe(true);
    // Both copies are on the ledger: the hedge that answered, and the first, cancelled, unknown.
    expect(
      rows
        .map((row) => [row.route, row.attempt, row.inputTokens ?? "unknown"])
        .toSorted((a, b) => String(a[1]).localeCompare(String(b[1])))
    ).toEqual([
      ["screen", "first", "unknown"],
      ["screen", "hedge", 900],
    ]);
  });

  it("times each try to the vendor's headers, and a try with none has no point", async () => {
    const { meter, metrics } = meterWith({ pricing: () => 10 });
    meter.account(
      {
        kind: "model",
        state: "finished",
        model: "m",
        route: "reply",
        attempt: "first",
        startedAt: 1000,
        responseStartAt: 1412,
        inputTokens: 10,
        outputTokens: 2,
      },
      { port: "llm", adapter: "openai", ctl }
    );
    meter.account(
      {
        kind: "model",
        state: "abandoned",
        model: "m",
        route: "reply",
        attempt: "first",
        startedAt: 1000,
      },
      { port: "llm", adapter: "openai", ctl }
    );
    await meter.flush();
    expect(
      metrics.filter((point) => point.name === "model.headers_ms")
    ).toEqual([
      {
        name: "model.headers_ms",
        value: 412,
        labels: {
          market: "in",
          route: "reply",
          adapter: "openai",
          population: "founder",
        },
      },
    ]);
  });
});

describe("a port whose calls are billed on our key (AFB1)", () => {
  // A machine reports what it held on each answer and writes its own unknown when one is lost
  // (HX36), so the gate's guess at an unreported call would count it twice. It still stops at the
  // ceiling.
  const ownUnknownPath = new Set(["compute"]);
  const billedOnOurKey = [
    ...new Set(
      adapterRegistry
        .filter((definition) => {
          const cost = costs.adapters[definition.id];
          return cost?.basis === "metered" && cost.credential === "deployment";
        })
        .map((definition) => definition.port)
    ),
  ];

  it("stops at a person's ceiling", () => {
    expect(billedOnOurKey.filter((port) => !isSpendGuardedPort(port))).toEqual(
      []
    );
  });

  // Metered, or with no published price yet, which `config/costs.ts` says stays unknown (OV7;
  // cold audit 89): weather, tickets, rides and the rest wrote no row at all.
  it("counts a call nobody reported as an unknown, priced or not yet", () => {
    expect(
      adapterRegistry
        .filter((definition) => {
          const cost = costs.adapters[definition.id];
          return (
            definition.handling.vendor.kind === "third-party" &&
            cost?.credential === "deployment" &&
            (cost.basis === "metered" || cost.basis === "unknown") &&
            !ownUnknownPath.has(definition.port) &&
            !billedToUs(
              definition.port,
              definition.id,
              definition.handling.vendor.kind
            )
          );
        })
        .map((definition) => definition.id)
    ).toEqual([]);
  });
});

describe("a read done ahead on the ledger (SXS2-S1-2, SXS2-S1-3)", () => {
  const ahead: Ctl = {
    ...ctl,
    trace: { ...trace, work: "speculation" },
  };

  it("is written as speculation's first try, a retry of one staying a retry, and nobody else's as one", async () => {
    const { meter, rows, spans } = meterWith({ pricing: () => 5000 });
    const usage = { kind: "search", state: "finished", calls: 1 } as const;
    meter.account(usage, { port: "search", adapter: "brave", ctl: ahead });
    meter.account(
      { ...usage, attempt: "retry" },
      { port: "search", adapter: "brave", ctl: ahead }
    );
    meter.account(usage, { port: "search", adapter: "brave", ctl });
    meter.account(
      { kind: "model", state: "finished", model: "m", inputTokens: 1 },
      { port: "llm", adapter: "openai", ctl: ahead }
    );
    await meter.flush();
    expect(rows.map(({ work, attempt }) => [work, attempt])).toEqual([
      ["speculation", "speculative"],
      ["speculation", "retry"],
      ["job.code", undefined],
      ["speculation", "speculative"],
    ]);
    expect(
      spans.find((span) => span.name === "model.call")?.attributes.stage
    ).toBe("speculative");
  });

  it("counts what the day's reads ahead cost a person, an unknown one at the stand-in, and nobody else's", () => {
    const { meter } = meterWith({ pricing: () => undefined });
    meter.account(
      { kind: "search", state: "finished", calls: 1, costMicros: 5000 },
      { port: "search", adapter: "brave", ctl: ahead }
    );
    // A call nobody could price is never free: the market's stand-in, or ours.
    meter.account(
      { kind: "search", state: "abandoned", reason: "no_response" },
      { port: "search", adapter: "brave", ctl: ahead }
    );
    meter.account(
      { kind: "search", state: "finished", calls: 1, costMicros: 7000 },
      { port: "search", adapter: "brave", ctl }
    );
    expect(meter.aheadMicros("in", "c".repeat(32))).toBe(
      5000 + costLimits.unknownCallMicros
    );
    expect(meter.aheadMicros("in", "d".repeat(32))).toBe(0);
    expect(meter.aheadMicros("us", "c".repeat(32))).toBe(0);
  });
});
