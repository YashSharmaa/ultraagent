import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import type { SpanRecord } from "@core/ports/telemetry";
import { otlpTelemetryDefinition } from "./definition";
import { pinnedConventionsCommit } from "./mapping";

const span: SpanRecord = {
  traceId: "0123456789abcdef0123456789abcdef",
  spanId: "0123456789abcdef",
  name: "model.call",
  startedAt: Date.parse("2026-11-05T10:00:00Z"),
  durationMs: 1200,
  outcome: "ok",
  attributes: {
    model: "contract-model",
    adapter: "contract-adapter",
    input_tokens: 100,
    cached_tokens: 40,
    output_tokens: 7,
    market: "us",
  },
};

describeAdapterContract("otlp", {
  definition: otlpTelemetryDefinition,
  env: {
    TELEMETRY_OTLP_ENDPOINT: "https://collector.example",
    TELEMETRY_OTLP_HEADERS: "x-tenant=contract",
  },
  expectedHost: "collector.example",
  respond: () => new Response(null, { status: 200 }),
  exercise: async (port, ctl) => {
    await port.exportSpans([span], ctl);
    await port.exportMetrics(
      [
        {
          name: "turn.ttft",
          value: 800,
          labels: { market: "us" },
          at: span.startedAt,
        },
      ],
      ctl
    );
  },
});

function capture() {
  const bodies: { url: string; body: string }[] = [];
  const port = otlpTelemetryDefinition.create({
    env: {
      TELEMETRY_OTLP_ENDPOINT: "https://collector.example/",
      TELEMETRY_OTLP_HEADERS: "authorization=secret",
    },
    fetch: async (input, init) => {
      bodies.push({
        url: new Request(input).url,
        body: await new Response(init?.body).text(),
      });
      return new Response(null, { status: 200 });
    },
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  return { bodies, port };
}

describe("the OTLP mapping", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("spells our names the conventions' way, only at export, and pins what it read", async () => {
    const { bodies, port } = capture();
    await port.exportSpans([span], ctl);
    const [sent] = bodies;
    expect(sent?.url).toBe("https://collector.example/v1/traces");
    const text = sent?.body ?? "";
    expect(text).toContain('"name":"chat contract-model"');
    expect(text).toContain('"key":"gen_ai.operation.name"');
    expect(text).toContain('"key":"gen_ai.request.model"');
    expect(text).toContain('"key":"gen_ai.usage.input_tokens"');
    expect(text).toContain('"key":"gen_ai.usage.cache_read.input_tokens"');
    expect(text).toContain('"key":"agent.market"');
    expect(text).toContain(pinnedConventionsCommit);
    expect(pinnedConventionsCommit).toMatch(/^[a-f0-9]{40}$/u);
  });

  it("has no way to name a content attribute", async () => {
    const { bodies, port } = capture();
    await port.exportSpans([span], ctl);
    expect(bodies[0]?.body).not.toMatch(
      /gen_ai\.(input\.messages|output\.messages|system_instructions|tool\.call\.arguments|tool\.call\.result|retrieval\.query\.text)/u
    );
  });

  it("reports a collector's refusal with no body in it", async () => {
    const port = otlpTelemetryDefinition.create({
      env: { TELEMETRY_OTLP_ENDPOINT: "https://collector.example" },
      fetch: () => Promise.resolve(new Response("details", { status: 503 })),
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    });
    await expect(port.exportSpans([span], ctl)).rejects.toMatchObject({
      code: "telemetry.otlp_status",
      retryable: true,
    });
  });
});
