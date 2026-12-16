/**
 * Cross-adapter failover at stream time. Real gate, source, recorder and engine, the real
 * adapters, and fake servers speaking each vendor's real wire format, failing in each
 * position of the chain. A model only fails once it is streaming, so nothing short of
 * driving it can test this.
 */
import { generateText, streamText } from "ai";
import type { LanguageModel } from "ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { frameworkSelection } from "@agent/lib/runtime-model";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { CompositionOptions } from "@compose/stack";
import type { CostLedgerRow } from "@compose/metering";
import controlPlane from "@config/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type {
  DecisionRow,
  JsonValue,
  LlmRoute,
} from "@core/control-plane/types";
import { EmptyChainError } from "@core/ports/common";
import { LlmUnavailableError } from "@core/ports/llm";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import {
  startFakeAnthropic,
  startFakeBedrock,
} from "@tests/helpers/fake-claude";
import type { FakeClaude, FakeClaudeReply } from "@tests/helpers/fake-claude";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { seedPrompts } from "@tests/helpers/prompts";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";

let anthropic: FakeClaude;
let azure: FakeOpenai;
let bedrock: FakeClaude;

beforeAll(async () => {
  [anthropic, azure, bedrock] = await Promise.all([
    startFakeAnthropic(),
    startFakeOpenai(),
    startFakeBedrock(),
  ]);
});

beforeEach(() => {
  anthropic.requests.length = 0;
  azure.requests.length = 0;
  bedrock.requests.length = 0;
  anthropic.script({ kind: "text", text: "from anthropic" });
  azure.script({ kind: "text", text: "from azure" });
  bedrock.script({ kind: "text", text: "from bedrock" });
  bedrock.setRetention({ mode: "none" });
});

afterAll(async () => {
  await Promise.all([anthropic.close(), azure.close(), bedrock.close()]);
});

const toVendors: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname.endsWith(".amazonaws.com")) return bedrock.fetch(input, init);
  if (hostname.endsWith(".azure.com")) return azure.fetch(input, init);
  if (hostname === "api.anthropic.com") return anthropic.fetch(input, init);
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

const secrets = new Map([
  ["ANTHROPIC_API_KEY", "test-anthropic-key"],
  ["AZURE_OPENAI_API_KEY", "test-azure-key"],
  ["AZURE_OPENAI_ENDPOINT", "https://test-resource.openai.azure.com"],
  ["AWS_ACCESS_KEY_ID", "AKIATESTTESTTEST"],
  ["AWS_SECRET_ACCESS_KEY", "test-secret"],
  ["AWS_REGION", "us-east-1"],
]);

function table(model: string): JsonValue {
  const fast = { budgetMs: 2000, firstOutputMs: 500 };
  const held = {
    model,
    reasoning: "low",
    toolChoice: "none",
    contextWindowTokens: 1_000_000,
    ...fast,
  };
  const open = {
    model,
    reasoning: "low",
    contextWindowTokens: 1_000_000,
    ...fast,
  };
  return {
    triage: { model, reasoning: "none", ...fast },
    reply: held,
    coordinator: open,
    deep: open,
    browserWorker: open,
    vision: held,
    transcribe: { model },
    compaction: open,
    memory: open,
    judge: open,
  };
}

const routes: JsonValue = {
  anthropic: table("claude-sonnet-5-5"),
  "azure-openai": table("gpt-6.1-terra"),
  "bedrock-anthropic": table("global.anthropic.claude-sonnet-5-5"),
};

const everywhere = ["US", "GLOBAL"];

function plane(
  adapters: readonly string[],
  extra: Readonly<Record<string, JsonValue>> = {}
) {
  const entries = {
    "stacks.spanning": {
      llm: { adapters: [...adapters], routes },
      channel: {},
    },
    "markets.us.stack": "spanning",
    "markets.us.status": "live",
    "markets.us.dataPolicy": {
      allowProcessingIn: everywhere,
      allowAtRestIn: everywhere,
      allowMetadataIn: everywhere,
      requireNoTraining: true,
      requireZdrFor: [],
      minEnforcement: "none",
      namedExceptions: ["public-web", "abuse-carveout"],
    },
    attestations: {
      "anthropic-org-data-sharing": {
        checked: "Checked for this test",
        value: "Not enrolled",
        by: "The test",
        at: "2026-11-04",
      },
      // The operator's signed acceptance of Anthropic's two-year retention of flagged chats (EQ12).
      "anthropic-flagged-retention": {
        checked: "Checked for this test",
        value: "Signed by the operator",
        by: "The test",
        at: "2026-11-04",
      },
      "bedrock-invocation-logging": {
        checked: "Checked for this test",
        value: "Disabled",
        by: "The test",
        at: "2026-11-04",
      },
    },
    ...extra,
  };
  const tree = Object.entries(entries).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

function composed(
  adapters: readonly string[],
  options: Partial<CompositionOptions> & {
    readonly edits?: Readonly<Record<string, JsonValue>>;
  } = {}
) {
  const rows: DecisionRow[] = [];
  const { edits, ...rest } = options;
  const composition = createComposition({
    file: plane(adapters, edits),
    registry: adapterRegistry,
    production: true,
    now: Date.now,
    fetch: toVendors,
    readSignoffs: readEverySignoff,
    readEnv: (name) => secrets.get(name),
    decisionSink: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
    ...rest,
  });
  return { composition, rows, stack: composition.stackFor("us") };
}

function ctl(signal = new AbortController().signal) {
  return { market: "us", signal };
}

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

const prompt = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
const delta = z.looseObject({
  type: z.literal("text-delta"),
  delta: z.string(),
});
const errorPart = z.looseObject({
  type: z.literal("error"),
  error: z.looseObject({ code: z.string() }),
});

async function run(
  stack: ReturnType<typeof composed>["stack"],
  options: {
    readonly route?: LlmRoute;
    readonly observe?: (observation: ModelObservation) => void;
    readonly signal?: AbortSignal;
    readonly call?: object;
  } = {}
) {
  const binding = await stack.llm.runtimeModel(
    { route: options.route ?? "reply", observe: options.observe },
    ctl()
  );
  const { stream } = await driven(binding.model).doStream({
    prompt,
    abortSignal: options.signal,
    ...options.call,
  });
  let text = "";
  const errors: string[] = [];
  for await (const part of stream) {
    const piece = delta.safeParse(part);
    if (piece.success) text += piece.data.delta;
    const failure = errorPart.safeParse(part);
    if (failure.success) errors.push(failure.data.error.code);
  }
  return { text, errors };
}

const down: FakeClaudeReply = { kind: "http", status: 503 };
const downAzure: FakeReply = { kind: "http", status: 503 };
const three = ["anthropic", "azure-openai", "bedrock-anthropic"];

function serving() {
  return {
    anthropic: anthropic.requests.length,
    azure: azure.requests.length,
    bedrock: bedrock.modelRequests().length,
  };
}

describe("a chain that spans vendors", () => {
  it("serves from the first and never touches the others", async () => {
    const { stack } = composed(three);
    expect((await run(stack)).text).toBe("from anthropic");
    expect(serving()).toEqual({ anthropic: 1, azure: 0, bedrock: 0 });
  });

  it("is a model the framework accepts, on the first adapter's terms", async () => {
    const { stack } = composed(three);
    const binding = await stack.llm.runtimeModel({ route: "reply" }, ctl());
    const selection = frameworkSelection(binding);
    expect(selection.model).toMatchObject({
      provider: "anthropic.messages",
      modelId: "claude-sonnet-5-5",
    });
    expect(selection.modelContextWindowTokens).toBe(1_000_000);
    expect(selection.reasoning).toBe("low");
  });

  it("states the smallest window, because any of them may end up holding the conversation", async () => {
    const { stack } = composed(three, {
      edits: {
        "stacks.spanning.llm.routes.azure-openai.reply.contextWindowTokens": 200_000,
      },
    });
    const binding = await stack.llm.runtimeModel({ route: "reply" }, ctl());
    expect(binding.modelContextWindowTokens).toBe(200_000);
  });

  it("says how much of a call was not the conversation, and the tool list a tools-off route left off (XD5)", async () => {
    // A tool that needs no port, so every stack offers it.
    const tool = {
      type: "function",
      name: "kept_results",
      description: "What their errands kept.".repeat(25),
      inputSchema: { type: "object", properties: {} },
    };
    const call = {
      prompt: [
        { role: "system", content: "You are the agent.".repeat(40) },
        ...prompt,
      ],
      tools: [tool],
    };
    const finishedOn = async (
      edits: Readonly<Record<string, JsonValue>> = {}
    ) => {
      const seen: ModelObservation[] = [];
      const { stack } = composed(three, { edits });
      await run(stack, {
        call,
        observe: (observation) => {
          seen.push(observation);
        },
      });
      const finished = seen.find(
        (observation) => observation.type === "finished"
      );
      return finished?.type === "finished" ? finished : undefined;
    };
    // The tool list went: it is part of what was not the conversation.
    const sent = await finishedOn();
    expect(sent?.fixedTokens).toBeGreaterThan(300);
    expect(sent?.unsentToolTokens).toBe(0);
    // A route that leaves it off (IC1): the system text alone, and the list still counted.
    const off = await finishedOn({
      "stacks.spanning.llm.routes.anthropic.reply.listTools": false,
    });
    expect(off?.fixedTokens).toBeGreaterThan(150);
    expect(off?.fixedTokens).toBeLessThan(260);
    expect(off?.unsentToolTokens).toBeGreaterThan(150);
  });

  it("leaves a lone adapter's model alone, with nothing to fail over to", async () => {
    const { stack } = composed(["azure-openai"]);
    const binding = await stack.llm.runtimeModel({ route: "reply" }, ctl());
    expect(binding.model.provider).toBe("azure.responses");
    azure.script(downAzure);
    await expect(run(stack)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(serving()).toMatchObject({ anthropic: 0, bedrock: 0 });
  });
});

describe("failing in each position", () => {
  it("moves past the first", async () => {
    anthropic.script(down);
    const { stack, composition, rows } = composed(three);
    expect((await run(stack)).text).toBe("from azure");
    expect(serving()).toEqual({ anthropic: 2, azure: 1, bedrock: 0 });
    await composition.flushDecisions();
    expect(rows).toContainEqual(
      expect.objectContaining({
        adapter: "anthropic",
        outcome: "error",
        reason: "llm.unavailable",
      })
    );
  });

  it("moves past the first two", async () => {
    anthropic.script(down);
    azure.script(downAzure);
    const { stack } = composed(three);
    expect((await run(stack)).text).toBe("from bedrock");
    expect(serving()).toEqual({ anthropic: 2, azure: 2, bedrock: 1 });
    expect(bedrock.modelRequests()[0]?.host).toBe(
      "bedrock-runtime.us-east-1.amazonaws.com"
    );
  });

  it("does not reach the last when the second answers", async () => {
    anthropic.script({ kind: "http", status: 500 });
    const { stack } = composed(three);
    await run(stack);
    expect(serving().bedrock).toBe(0);
  });

  it("gives up honestly when all of them fail, with nothing for the framework to retry", async () => {
    anthropic.script(down);
    azure.script(downAzure);
    bedrock.script(down);
    const seen: ModelObservation[] = [];
    const { stack, composition, rows } = composed(three);
    const error = await run(stack, {
      observe: (observation) => {
        seen.push(observation);
      },
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(LlmUnavailableError);
    expect(error).toMatchObject({ code: "llm.unavailable" });
    expect(error).not.toHaveProperty("isRetryable");
    expect(
      seen.flatMap((observation) =>
        observation.type === "failover" ? [observation.reason] : []
      )
    ).toEqual([
      "server_error",
      "server_error",
      "server_error",
      "server_error",
      "server_error",
      "server_error",
    ]);
    await composition.flushDecisions();
    expect(
      rows.filter((row) => row.outcome === "error").map((row) => row.adapter)
    ).toEqual(three);
    expect(JSON.stringify(rows)).not.toContain("hello");
  });

  it.each<[string, FakeClaudeReply]>([
    ["a rate limit", { kind: "http", status: 429 }],
    ["an overloaded vendor", { kind: "http", status: 529 }],
    ["an auth failure", { kind: "http", status: 401 }],
    [
      "an account with no credit, which that vendor says on a 400",
      {
        kind: "http",
        status: 400,
        body: {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "Your credit balance is too low.",
          },
        },
      },
    ],
    ["a missing model", { kind: "http", status: 404 }],
    ["an error event in the stream", { kind: "overloaded_in_stream" }],
    ["a stream that breaks", { kind: "broken_stream", text: "half a" }],
  ])("moves on after %s", async (_name, reply) => {
    anthropic.script(reply);
    const { stack } = composed(three);
    expect((await run(stack)).text).toBe("from azure");
  });

  it("does not send a conversation on to the next vendor after a 400", async () => {
    anthropic.script({ kind: "http", status: 400 });
    const seen: string[] = [];
    const { stack } = composed(three);
    await expect(
      run(stack, {
        observe: (observation) => {
          seen.push(observation.type);
        },
      })
    ).rejects.toThrow(/refused|bad.request|400/iu);
    expect(seen).toContain("vendor_refused");
    expect(seen).not.toContain("failover");
    expect(azure.requests).toEqual([]);
    expect(bedrock.requests).toEqual([]);
  });

  it("moves on after a stall, inside the route's budget, not after it", async () => {
    anthropic.script({ kind: "hang" });
    const { stack } = composed(three);
    const started = Date.now();
    expect((await run(stack)).text).toBe("from azure");
    // Each model of the first adapter stalls out at 500 ms. The route's budget is 2000.
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("cuts a slow first adapter off in time for the others to have a go", async () => {
    // A long first-output limit would otherwise let it use the whole budget.
    anthropic.script({ kind: "hang" });
    const { stack } = composed(three, {
      edits: {
        "stacks.spanning.llm.routes.anthropic.reply.firstOutputMs": 10_000,
        "stacks.spanning.llm.routes.anthropic.reply.budgetMs": 2000,
      },
    });
    const started = Date.now();
    expect((await run(stack)).text).toBe("from azure");
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("gives up at the route's budget when everything stalls", async () => {
    anthropic.script({ kind: "hang" });
    azure.script({ kind: "hang" });
    bedrock.script({ kind: "hang" });
    const { stack } = composed(three, {
      edits: {
        "stacks.spanning.llm.routes.anthropic.reply.firstOutputMs": 10_000,
        "stacks.spanning.llm.routes.azure-openai.reply.firstOutputMs": 10_000,
        "stacks.spanning.llm.routes.bedrock-anthropic.reply.firstOutputMs": 10_000,
      },
    });
    const started = Date.now();
    await expect(run(stack)).rejects.toBeInstanceOf(LlmUnavailableError);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThan(1500);
    expect(elapsed).toBeLessThan(3000);
  });

  it("stops at once when the caller gives up, and asks nobody else", async () => {
    anthropic.script({ kind: "hang" });
    const controller = new AbortController();
    const { stack } = composed(three);
    const attempt = run(stack, { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 50);
    await expect(attempt).rejects.toMatchObject({ name: "AbortError" });
    expect(serving()).toMatchObject({ azure: 0, bedrock: 0 });
  });
});

describe("only before first output", () => {
  // A tools-on reply flows as it is written, so a person could already have seen it.
  it("never fails over once a reply has started", async () => {
    anthropic.script({ kind: "broken_stream", text: "half of a reply" });
    const { stack } = composed(three);
    const { text, errors } = await run(stack, { route: "coordinator" });
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("from azure");
    expect(errors).toEqual(["llm.stream_broken"]);
    expect(serving()).toMatchObject({ azure: 0, bedrock: 0 });
  });

  // A tools-off reply is held until it is whole, so nothing has been seen yet.
  it("can still fail over when a held reply breaks", async () => {
    anthropic.script({ kind: "broken_stream", text: "half of a reply" });
    const { stack } = composed(three);
    const { text, errors } = await run(stack);
    expect(text).toBe("from azure");
    expect(errors).toEqual([]);
  });
});

/** The vendor's real bytes, one event at a time with a gap between them. */
function withGaps(gapMs: number): typeof fetch {
  return async (input, init) => {
    const response = await toVendors(input, init);
    const events = (await response.text()).split(/(?<=\n\n)/u);
    const encoder = new TextEncoder();
    let next = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          // A real response body fails when its request is aborted, so this one does too.
          if (init?.signal?.aborted) {
            controller.error(init.signal.reason);
            return;
          }
          const event = events[next];
          next += 1;
          if (event === undefined) {
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode(event));
          await new Promise((resolve) => {
            setTimeout(resolve, gapMs);
          });
        },
      }),
      { status: response.status, headers: response.headers }
    );
  };
}

describe("a stream that takes longer than an adapter's window", () => {
  // Three adapters on a two second budget give each about 666ms to start. This one starts
  // straight away and takes over a second to finish, and nothing should cut it off.
  it("is left to finish, because the window is only for the first output", async () => {
    anthropic.script({
      kind: "text",
      text: "a slow and steady reply",
      chunks: 4,
      inferenceGeo: "us",
    });
    const { stack } = composed(three, { fetch: withGaps(120) });
    const started = Date.now();
    const { text, errors } = await run(stack, { route: "coordinator" });
    expect(Date.now() - started).toBeGreaterThan(700);
    expect(errors).toEqual([]);
    expect(text).toBe("a slow and steady reply");
    expect(serving()).toEqual({ anthropic: 1, azure: 0, bedrock: 0 });
  });
});

describe("a held answer that takes longer than an adapter's window (BV2)", () => {
  // A tools-off reply and a summary are held until they are whole, so the route hands nothing back
  // until they end. The window is still only for the first output: it stops when that comes.
  it("is left to finish once its first words came, on a reply", async () => {
    anthropic.script({
      kind: "text",
      text: "a slow and steady reply",
      chunks: 4,
      inferenceGeo: "us",
    });
    const { stack } = composed(three, { fetch: withGaps(120) });
    const started = Date.now();
    const { text, errors } = await run(stack);
    expect(Date.now() - started).toBeGreaterThan(700);
    expect(errors).toEqual([]);
    expect(text).toBe("a slow and steady reply");
    expect(serving()).toEqual({ anthropic: 1, azure: 0, bedrock: 0 });
  });

  it("is left to finish once its first words came, on a summary, which says nothing until it ends (CS2)", async () => {
    anthropic.script({
      kind: "text",
      text: "what was said so far",
      chunks: 4,
      inferenceGeo: "us",
    });
    const costs: CostLedgerRow[] = [];
    const { stack, composition } = composed(three, {
      fetch: withGaps(120),
      writeCost: (row) => {
        costs.push(row);
        return Promise.resolve();
      },
    });
    const head = "Summarize the conversation for a handoff.";
    const binding = await stack.llm.runtimeModel(
      { route: "reply", summaryCallHead: head },
      ctl()
    );
    const started = Date.now();
    const { stream } = await driven(binding.model).doStream({
      prompt: [
        { role: "system", content: `${head} Keep it short.` },
        ...prompt,
      ],
    });
    let text = "";
    for await (const part of stream) {
      const piece = delta.safeParse(part);
      if (piece.success) text += piece.data.delta;
    }
    expect(Date.now() - started).toBeGreaterThan(700);
    expect(text).toBe("what was said so far");
    expect(serving()).toEqual({ anthropic: 1, azure: 0, bedrock: 0 });
    // It ran as a summary: one call, billed as compaction (CS2).
    await composition.meter.flush();
    expect(costs.map((row) => [row.adapter, row.work, row.attempt])).toEqual([
      ["anthropic", "compaction", "first"],
    ]);
  });
});

describe("a model that declined", () => {
  it("is not shopped around for a vendor that will say yes", async () => {
    anthropic.script({ kind: "refusal" });
    const { stack } = composed(three);
    await expect(run(stack)).rejects.toMatchObject({
      reason: "refused",
    });
    expect(serving()).toEqual({ anthropic: 1, azure: 0, bedrock: 0 });
  });
});

describe("every entry is filtered by policy", () => {
  it("never contacts an adapter the market cannot use, wherever it is listed", async () => {
    const { stack, composition, rows } = composed(three, {
      edits: { "markets.us.adapters.anthropic.enabled": false },
    });
    expect((await run(stack)).text).toBe("from azure");
    expect(serving().anthropic).toBe(0);
    await composition.flushDecisions();
    expect(rows).toContainEqual(
      expect.objectContaining({
        adapter: "anthropic",
        outcome: "deny",
        reason: "toggle.adapter_off",
      })
    );
  });

  // Exploit: a binding held across a kill must not keep reaching the vendor.
  it("applies a kill to a model already bound, on its next call", async () => {
    let overrides = "";
    const { stack, composition } = composed(three, {
      refreshMs: 0,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? overrides : secrets.get(name),
    });
    const binding = await stack.llm.runtimeModel({ route: "reply" }, ctl());
    overrides = '{"adapters.anthropic.enabled":false}';
    await composition.source.refresh();
    const { stream } = await driven(binding.model).doStream({ prompt });
    let text = "";
    for await (const part of stream) {
      const piece = delta.safeParse(part);
      if (piece.success) text += piece.data.delta;
    }
    expect(text).toBe("from azure");
    expect(serving().anthropic).toBe(0);
  });

  it("is the typed error at bind time when the whole chain is denied", async () => {
    const { stack } = composed(three, {
      edits: {
        "markets.us.dataPolicy.allowProcessingIn": ["country:NZ"],
        "markets.us.dataPolicy.allowAtRestIn": ["US", "country:NZ"],
      },
    });
    const error = await stack.llm
      .runtimeModel({ route: "reply" }, ctl())
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(EmptyChainError);
    expect(serving()).toEqual({ anthropic: 0, azure: 0, bedrock: 0 });
    expect(bedrock.requests).toEqual([]);
  });

  // Nothing has gone out, and the turn has to know why, because the person hears it.
  it("is the typed error at call time when a kill empties the chain mid-flight", async () => {
    let overrides = "";
    const seen: ModelObservation[] = [];
    const { stack, composition } = composed(three, {
      refreshMs: 0,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? overrides : secrets.get(name),
    });
    const binding = await stack.llm.runtimeModel(
      {
        route: "reply",
        observe: (observation) => {
          seen.push(observation);
        },
      },
      ctl()
    );
    overrides = JSON.stringify({
      "adapters.anthropic.enabled": false,
      "adapters.azure-openai.enabled": false,
      "adapters.bedrock-anthropic.enabled": false,
    });
    await composition.source.refresh();
    await expect(
      driven(binding.model).doStream({ prompt })
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(seen).toContainEqual(
      expect.objectContaining({ type: "refused_by_policy", feature: "chain" })
    );
    expect(serving()).toEqual({ anthropic: 0, azure: 0, bedrock: 0 });
  });

  // A mistake in one adapter's route table must not take the others down with it.
  it("moves past an adapter whose route cannot drive a turn", async () => {
    anthropic.script(down);
    const { stack, composition, rows } = composed(three, {
      edits: {
        "stacks.spanning.llm.routes.azure-openai.reply": {
          model: "gpt-6.1-terra",
        },
      },
    });
    expect((await run(stack)).text).toBe("from bedrock");
    expect(serving().azure).toBe(0);
    await composition.flushDecisions();
    expect(rows).toContainEqual(
      expect.objectContaining({
        adapter: "azure-openai",
        outcome: "error",
        reason: "route.not_runtime",
      })
    );
  });

  it("is an honest failure when no adapter's route can drive a turn", async () => {
    const lone = { model: "gpt-6.1-terra" };
    const { stack } = composed(["anthropic", "azure-openai"], {
      edits: {
        "stacks.spanning.llm.routes.anthropic.reply": lone,
        "stacks.spanning.llm.routes.azure-openai.reply": lone,
      },
    });
    await expect(
      stack.llm.runtimeModel({ route: "reply" }, ctl())
    ).rejects.toMatchObject({ code: "route.not_runtime" });
  });
});

describe("what one call carries", () => {
  const image = [
    {
      role: "user",
      content: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: new Uint8Array([1, 2, 3]) },
        },
      ],
    },
  ];
  const noCarveout = {
    "markets.us.dataPolicy.namedExceptions": ["public-web"],
  };

  // Bedrock needs the market to accept its flagged-image carve-out. Azure does not.
  it("lets the next adapter serve an image the first may not take", async () => {
    const seen: ModelObservation[] = [];
    const { stack } = composed(["bedrock-anthropic", "azure-openai"], {
      edits: noCarveout,
    });
    const { text } = await run(stack, {
      call: { prompt: image },
      observe: (observation) => {
        seen.push(observation);
      },
    });
    expect(text).toBe("from azure");
    expect(bedrock.modelRequests()).toEqual([]);
    expect(seen.map((observation) => observation.type)).not.toContain(
      "refused_by_policy"
    );
  });

  it("says so when none of them may", async () => {
    const seen: ModelObservation[] = [];
    const { stack } = composed(["bedrock-anthropic", "azure-openai"], {
      edits: {
        ...noCarveout,
        "markets.us.features.vision": false,
      },
    });
    await expect(
      run(stack, {
        call: { prompt: image },
        observe: (observation) => {
          seen.push(observation);
        },
      })
    ).rejects.toMatchObject({ reason: "refused_by_policy" });
    expect(seen).toContainEqual(
      expect.objectContaining({ type: "refused_by_policy", feature: "vision" })
    );
    expect(serving()).toEqual({ anthropic: 0, azure: 0, bedrock: 0 });
  });
});

describe("the calls that do not stream", () => {
  // A production composition refuses registered text the live registry does not hold since every
  // batch landed (PRG197 point 9, PRG211), so the question is a deployed seed's, as production's is.
  const decision = {
    route: "triage",
    input: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    questions: [asDecideQuestion(seedPrompts.question("question/quick.stop"))],
  } as const;

  it("fails decide over to the next adapter", async () => {
    anthropic.script(down);
    azure.script({ kind: "text", text: '{"asks_to_stop":true}' });
    const { stack } = composed(three);
    const result = await stack.llm.decide(decision, ctl());
    expect(result.answers).toEqual([{ id: "asks_to_stop", value: true }]);
  });

  it("fails complete over to the next adapter", async () => {
    anthropic.script(down);
    const { stack } = composed(three);
    const result = await stack.llm.complete(
      { route: "reply", messages: [...decision.input] },
      ctl()
    );
    expect(result.text).toBe("from azure");
  });

  it("does not shop a refused completion around either", async () => {
    anthropic.script({ kind: "refusal" });
    const { stack } = composed(three);
    await expect(
      stack.llm.complete(
        { route: "reply", messages: [...decision.input] },
        ctl()
      )
    ).rejects.toMatchObject({ reason: "refused" });
    expect(serving().azure).toBe(0);
  });
});

/** The real SDK driving the chain, the way the framework does. */
describe("through the AI SDK", () => {
  async function modelFor(stack: ReturnType<typeof composed>["stack"]) {
    const binding = await stack.llm.runtimeModel({ route: "reply" }, ctl());
    // SAFETY: The handle is a full language model behind a narrow port type.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
    return binding.model as Exclude<LanguageModel, string>;
  }

  it("streams the next adapter's reply when the first fails", async () => {
    anthropic.script(down);
    const { stack } = composed(three);
    const result = streamText({
      model: await modelFor(stack),
      prompt: "hello",
      maxRetries: 0,
    });
    expect(await result.text).toBe("from azure");
  });

  it("generates the next adapter's reply when the first fails", async () => {
    anthropic.script(down);
    const { stack } = composed(three);
    const { text } = await generateText({
      model: await modelFor(stack),
      prompt: "hello",
      maxRetries: 0,
    });
    expect(text).toBe("from azure");
  });

  // The route's budget counts every attempt, and that only holds if ours are the only ones.
  it("gets no retries from the SDK on top of ours, on any adapter", async () => {
    const failing = { kind: "http", status: 500 } as const;
    anthropic.script(failing, failing);
    azure.script(failing, failing);
    bedrock.script(failing, failing);
    const { stack } = composed(three);
    // No maxRetries here. The framework may leave it at the SDK's default.
    const result = streamText({
      model: await modelFor(stack),
      prompt: "hello",
      onError: () => undefined,
    });
    await expect(result.text).rejects.toBeDefined();
    expect(serving()).toEqual({ anthropic: 2, azure: 2, bedrock: 2 });
  });
});

const holdsCard = (value: string) =>
  value.replaceAll(/\D/gu, "").includes("4242424242424242");

describe("a card a model repeats", () => {
  const card = "4242 4242 4242 4242";
  const single = ["azure-openai"];

  async function allParts(
    stack: ReturnType<typeof composed>["stack"],
    options: { readonly route?: LlmRoute; readonly call?: object } = {}
  ) {
    const binding = await stack.llm.runtimeModel(
      { route: options.route ?? "reply" },
      ctl()
    );
    const { stream } = await driven(binding.model).doStream({
      prompt,
      ...options.call,
    });
    const parts = [];
    for await (const part of stream) parts.push(part);
    return parts;
  }

  it.each([1, 2, 3, 7, 19, 60, 500])(
    "is gone from what comes out, split %i ways",
    async (chunks) => {
      azure.script({
        kind: "text",
        text: `Your card is ${card}, and that is all.`,
        chunks,
      });
      const { text } = await run(composed(single).stack);
      expect(holdsCard(text)).toBe(false);
      expect(text).toContain("Your card is");
      expect(text).toContain("and that is all.");
    }
  );

  it("leaves a reply with no card in it exactly as it was", async () => {
    const said =
      "The table is booked for 7:30 at 42 Walnut Street, for 4 people.";
    azure.script({ kind: "text", text: said, chunks: 9 });
    expect((await run(composed(single).stack)).text).toBe(said);
  });

  it("does not hold back a reply for ever when it ends on digits", async () => {
    azure.script({ kind: "text", text: "Your code is 4242", chunks: 8 });
    expect((await run(composed(single).stack)).text).toBe("Your code is 4242");
  });

  // A tool this market offers: one whose port it has nothing behind is refused by name before
  // anything here could read its input (FC7), and this stack has no search port.
  it("is gone from a tool's input, whole or in pieces", async () => {
    azure.script({
      kind: "tool",
      name: "search_messages",
      args: JSON.stringify({ query: `pay with ${card} please` }),
    });
    const parts = await allParts(composed(single).stack, {
      route: "coordinator",
      call: {
        tools: [
          {
            type: "function",
            name: "search_messages",
            description: "search",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
            },
          },
        ],
      },
    });
    expect(parts.some((part) => part.type === "tool-call")).toBe(true);
    expect(holdsCard(JSON.stringify(parts))).toBe(false);
  });

  it("is gone from what comes back whole", async () => {
    azure.script({
      kind: "text",
      text: `Your card is ${card}, and that is all.`,
    });
    const binding = await composed(single).stack.llm.runtimeModel(
      { route: "reply" },
      ctl()
    );
    const { content } = await driven(binding.model).doGenerate({ prompt });
    expect(holdsCard(JSON.stringify(content))).toBe(false);
    expect(JSON.stringify(content)).toContain("Your card is");
  });

  it.each([
    [
      "a person's words",
      [{ role: "user", content: [{ type: "text", text: `use ${card}` }] }],
    ],
    [
      "a model's earlier words",
      [
        { role: "user", content: [{ type: "text", text: "hello" }] },
        { role: "assistant", content: [{ type: "text", text: `saw ${card}` }] },
        { role: "user", content: [{ type: "text", text: "thanks" }] },
      ],
    ],
    [
      "a tool's result",
      [
        { role: "user", content: [{ type: "text", text: "hello" }] },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call_1",
              toolName: "web_fetch",
              output: { type: "text", value: `the page says ${card}` },
            },
          ],
        },
      ],
    ],
  ])("never reaches a vendor in %s", async (_name, messages) => {
    azure.script({ kind: "text", text: "from azure" });
    await run(composed(single).stack, { call: { prompt: messages } });
    expect(azure.requests).toHaveLength(1);
    expect(holdsCard(JSON.stringify(azure.requests))).toBe(false);
  });
});
