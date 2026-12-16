import { extraTimeFor } from "@core/ports/llm-route/model";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { inspect } from "node:util";
import { z } from "zod";
import type { LlmRoute, LlmRouteSpec } from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, CallUsage } from "@core/ports/common";
import { truncationMarker, workSentinel } from "@core/ports/llm";
import type { ModelObservation } from "@core/ports/llm";
import { responseJson, startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { openaiDefinition } from "../definition";
import { createOpenaiPort } from "../port";
import type {
  ModelCallOptions,
  ResponsesModel,
  StreamPart,
} from "../runtime-model";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

const chatRoute: LlmRouteSpec = {
  model: "chat-model",
  reasoning: "none",
  verbosity: "low",
  toolChoice: "none",
  contextWindowTokens: 1000,
  fallbacks: ["chat-fallback"],
  budgetMs: 3000,
  firstOutputMs: 1000,
};

const toolsRoute: LlmRouteSpec = {
  model: "tools-model",
  reasoning: "low",
  contextWindowTokens: 1000,
  fallbacks: ["tools-fallback"],
  budgetMs: 3000,
  firstOutputMs: 1000,
};

const lookupTool: NonNullable<ModelCallOptions["tools"]>[number] = {
  type: "function",
  name: "lookup",
  description: "Look something up.",
  inputSchema: { type: "object", properties: {} },
};

let fake: FakeOpenai;

beforeAll(async () => {
  fake = await startFakeOpenai();
});
beforeEach(() => {
  fake.requests.length = 0;
});
afterAll(async () => {
  await fake.close();
});

type RouteTable = Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>>;

function testPort(routes: RouteTable = {}) {
  const known: RouteTable = {
    reply: chatRoute,
    coordinator: toolsRoute,
    ...routes,
  };
  const deps: AdapterDeps = {
    env: { OPENAI_API_KEY: "test-key" },
    fetch: fake.fetch,
    now: Date.now,
    // The deployed seeds' words for the route's notes (registry batch 6, PRG190).
    prompts: () => Promise.resolve(seedPrompts),
    routeFor: (route) => {
      const spec = known[route];
      if (!spec) throw new Error(`no route ${route}`);
      return spec;
    },
  };
  return createOpenaiPort(handling, deps);
}

function ctl(signal = new AbortController().signal) {
  return { market: "us", signal };
}

const prompt: ModelCallOptions["prompt"] = [
  { role: "system", content: "Be brief." },
  { role: "user", content: [{ type: "text", text: "hello" }] },
];

/** The model as the framework holds it, unwrapped the way the agent layer does. */
async function modelFor(
  route: "reply" | "coordinator",
  options: {
    readonly signal?: AbortSignal;
    readonly observe?: (observation: ModelObservation) => void;
    readonly routes?: RouteTable;
    readonly promptCacheKey?: string;
    readonly deadlineAt?: number;
    readonly summaryHead?: string;
    readonly summaryCallHead?: string;
    readonly toolsRoute?: "reply" | "coordinator";
    readonly account?: (usage: CallUsage) => void;
    readonly verbosity?: "medium";
  } = {}
) {
  const binding = await testPort(options.routes).runtimeModel(
    {
      route,
      observe: options.observe,
      promptCacheKey: options.promptCacheKey,
      summaryHead: options.summaryHead,
      summaryCallHead: options.summaryCallHead,
      toolsRoute: options.toolsRoute,
      verbosity: options.verbosity,
    },
    {
      ...ctl(options.signal),
      deadlineAt: options.deadlineAt,
      account: options.account,
    }
  );
  // SAFETY: This test holds the adapter's own port, whose handle is this adapter's model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
  return binding.model as ResponsesModel;
}

async function readAll(stream: ReadableStream<StreamPart>) {
  const parts: StreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

function textOf(parts: readonly StreamPart[]) {
  return parts
    .flatMap((part) => (part.type === "text-delta" ? [part.delta] : []))
    .join("");
}

async function run(
  route: "reply" | "coordinator",
  call: Partial<ModelCallOptions> = {},
  options: Parameters<typeof modelFor>[1] = {}
) {
  const model = await modelFor(route, options);
  const { stream } = await model.doStream({
    prompt,
    tools: [lookupTool],
    toolChoice: { type: "auto" },
    ...call,
  });
  return readAll(stream);
}

describe("what every call puts on the wire", () => {
  it("sends store false, no reasoning summary, and the route's settings", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", {}, { promptCacheKey: "stable-key" });

    const [request] = fake.requests;
    expect(request?.path).toBe("/v1/responses");
    expect(request?.body).toMatchObject({
      model: "chat-model",
      store: false,
      text: { verbosity: "low" },
      prompt_cache_key: "stable-key",
      tool_choice: "none",
      stream: true,
    });
    expect(request?.body.reasoning).toEqual({ effort: "none" });
  });

  // W37 (P6): a turn where they plainly asked for depth may ask for more words than the route's
  // own low, behind a setting; only a route that sets a verbosity at all is raised.
  it("sends the depth turn's verbosity on that call only, and leaves a route with none alone", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", {}, { verbosity: "medium" });
    expect(fake.requests[0]?.body.text).toEqual({ verbosity: "medium" });
    fake.requests.length = 0;
    fake.script({ kind: "text", text: "hi" });
    await run("reply");
    expect(fake.requests[0]?.body.text).toEqual({ verbosity: "low" });
    fake.requests.length = 0;
    fake.script({ kind: "text", text: "hi" });
    await run("coordinator", {}, { verbosity: "medium" });
    expect(fake.requests[0]?.body.text).toBeUndefined();
  });

  it("drops a reasoning summary even on a route with reasoning on", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("coordinator");
    expect(fake.requests[0]?.body.reasoning).toEqual({ effort: "low" });
  });

  it("wins over what the framework passed, including an identity", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run(
      "coordinator",
      {
        reasoning: "high",
        headers: { "x-title": "agent-name" },
        providerOptions: {
          openai: {
            store: true,
            reasoningSummary: "detailed",
            safetyIdentifier: "someone",
            promptCacheKey: "per-session-key",
          },
        },
      },
      { promptCacheKey: "stable-key" }
    );

    const request = fake.requests[0];
    expect(request?.body).toMatchObject({
      store: false,
      reasoning: { effort: "low" },
      prompt_cache_key: "stable-key",
    });
    expect(request?.body.safety_identifier).toBeUndefined();
    expect(request?.headers["x-title"]).toBeUndefined();
  });

  it("keeps the tool list on a tools-off route, so the cached prefix survives", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply");
    const body = fake.requests[0]?.body;
    expect(body?.tool_choice).toBe("none");
    expect(body?.tools).toHaveLength(1);
  });

  it("sends no tool list on a tools-off route that says so, and the re-run still has its tools", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "it's sunny" }
    );
    const parts = await run(
      "reply",
      {},
      { routes: { reply: { ...chatRoute, listTools: false } } }
    );
    expect(textOf(parts)).toBe("it's sunny");
    const [first, second] = fake.requests;
    expect(first?.body.tools).toBeUndefined();
    expect(first?.body.tool_choice).toBeUndefined();
    expect(second?.body.tool_choice).toBe("auto");
    expect(second?.body.tools).toHaveLength(1);
  });

  it("stays a direct OpenAI model as far as the framework can tell", async () => {
    const model = await modelFor("reply");
    expect(model.provider).toBe("openai.responses");
    expect(model.modelId).toBe("chat-model");
    expect(model.specificationVersion).toBe("v4");
  });

  it("states the context window, because capability tables cannot be trusted", async () => {
    const binding = await testPort().runtimeModel({ route: "reply" }, ctl());
    expect(binding.modelContextWindowTokens).toBe(1000);
    expect(binding.reasoning).toBe("none");
  });

  it("refuses to bind a route that could not drive a turn", async () => {
    await expect(
      testPort({
        coordinator: { model: "tools-model" },
      }).runtimeModel({ route: "coordinator" }, ctl())
    ).rejects.toMatchObject({ code: "route.not_runtime" });
  });
});

describe("the work sentinel", () => {
  it("re-runs with tools on, and the caller only sees the second answer", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "it's sunny" }
    );
    const parts = await run("reply");

    expect(textOf(parts)).toBe("it's sunny");
    expect(JSON.stringify(parts)).not.toContain(workSentinel);
    expect(fake.requests).toHaveLength(2);
    const [first, second] = fake.requests;
    expect(first?.body).toMatchObject({
      model: "chat-model",
      tool_choice: "none",
      reasoning: { effort: "none" },
    });
    expect(second?.body).toMatchObject({
      model: "tools-model",
      tool_choice: "auto",
      reasoning: { effort: "low" },
      store: false,
    });
    expect(second?.body.tools).toHaveLength(1);
  });

  it("tells the re-run that tools are on, after the same conversation", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "ok" }
    );
    await run("reply");
    const input = z
      .array(z.looseObject({ role: z.string() }))
      .parse(fake.requests[1]?.body.input);
    expect(input.at(-1)?.role).toBe("developer");
    expect(JSON.stringify(input.at(-1))).toContain("Tools are available");
    expect(input[0]?.role).toBe("developer");
    expect(input).toHaveLength(3);
  });

  it("catches it when it arrives split across deltas and padded", async () => {
    fake.script(
      { kind: "text", text: `\n ${workSentinel}\n`, chunks: 8 },
      { kind: "text", text: "done" }
    );
    const parts = await run("reply");
    expect(textOf(parts)).toBe("done");
    expect(fake.requests).toHaveLength(2);
  });

  it("does not re-run on text that only starts the same way", async () => {
    fake.script({ kind: "text", text: "[[not the sentinel]] hi" });
    const parts = await run("reply");
    expect(textOf(parts)).toBe("[[not the sentinel]] hi");
    expect(fake.requests).toHaveLength(1);
  });

  it.each([
    ["in the middle", `sure ${workSentinel} done`],
    ["after a promise", `let me check that for you. ${workSentinel}`],
    ["in capitals", "[[WORK]]"],
    ["with spaces", "[[ work ]]"],
    ["with one bracket", "[work]"],
    ["with a full stop", `${workSentinel}.`],
    ["in quotes", `"${workSentinel}"`],
    ["in backticks", `\`${workSentinel}\``],
    ["twice", `${workSentinel}\n${workSentinel}`],
    ["padded", `  ${workSentinel}\n`],
  ])(
    "reads it %s as a request for tools, on the chat route",
    async (_n, text) => {
      fake.script(
        { kind: "text", text, chunks: 3 },
        { kind: "text", text: "the real answer" }
      );
      expect(textOf(await run("reply"))).toBe("the real answer");
      expect(fake.requests).toHaveLength(2);
      expect(fake.requests[0]?.body.tool_choice).toBe("none");
      expect(fake.requests[1]?.body.tool_choice).toBe("auto");
    }
  );

  it.each([
    ["with one bracket", "[work]"],
    ["twice", `${workSentinel}\n${workSentinel}`],
    ["padded", `  ${workSentinel}\n`],
    ["in capitals", "[[WORK]]"],
  ])(
    "runs again when that is all it said %s, with tools on",
    async (_n, text) => {
      fake.script(
        { kind: "text", text, chunks: 2 },
        { kind: "text", text: "the real answer" }
      );
      expect(textOf(await run("coordinator"))).toBe("the real answer");
      expect(fake.requests).toHaveLength(2);
    }
  );

  it("keeps a promise made with tools on, by carrying on with a new run", async () => {
    fake.script(
      { kind: "text", text: `let me check that. ${workSentinel}`, chunks: 3 },
      { kind: "text", text: "here it is" }
    );
    const text = textOf(await run("coordinator"));
    expect(text).toBe("let me check that. here it is");
    expect(fake.requests).toHaveLength(2);
  });

  it("leaves a reply that only mentions brackets alone", async () => {
    fake.script({ kind: "text", text: "open the [Work] tab, then the next" });
    expect(textOf(await run("reply"))).toBe(
      "open the [Work] tab, then the next"
    );
    expect(fake.requests).toHaveLength(1);
  });

  it("fails honestly when the model keeps saying it with tools on", async () => {
    fake.script({ kind: "text", text: workSentinel });
    await expect(run("reply")).rejects.toMatchObject({
      code: "llm.unavailable",
      reason: "sentinel_with_tools_on",
    });
    expect(fake.requests).toHaveLength(2);
  });

  it("re-runs on a tools-on route too, rather than ever showing it", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "answer" }
    );
    expect(textOf(await run("coordinator"))).toBe("answer");
  });

  it("passes a real tool call straight through", async () => {
    fake.script({ kind: "tool", name: "lookup", args: '{"q":"x"}' });
    const parts = await run("coordinator");
    expect(parts.find((part) => part.type === "tool-call")).toMatchObject({
      toolName: "lookup",
      input: '{"q":"x"}',
    });
  });

  it("guards the non-streaming path the same way", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "answer" }
    );
    const model = await modelFor("reply");
    const result = await model.doGenerate({ prompt, tools: [lookupTool] });
    expect(result.content).toMatchObject([{ type: "text", text: "answer" }]);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.body.store).toBe(false);
  });
});

/**
 * PSC3: a reply written with tools off never tells them the product cannot do what it does. The
 * founder's own reply, from a turn triage read as chat, is the one the reply route wrote.
 */
describe("a tools-off reply that says it cannot", () => {
  const cannot =
    "Sorry for the wait. I can't send a GIF directly, but I'd choose one of a gentle hug for you and your baby.";

  it("goes to a run with tools once, and they only ever see that one", async () => {
    fake.script(
      { kind: "text", text: cannot, chunks: 4 },
      { kind: "tool", name: "lookup", args: "{}" }
    );
    const parts = await run("reply");
    expect(textOf(parts)).not.toContain("can't");
    expect(parts.find((part) => part.type === "tool-call")).toMatchObject({
      toolName: "lookup",
    });
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.body.tool_choice).toBe("none");
    expect(fake.requests[1]?.body).toMatchObject({
      model: "tools-model",
      tool_choice: "auto",
    });
    expect(JSON.stringify(fake.requests[1]?.body.input)).toContain(
      "Tools are available"
    );
  });

  it("hands over once only: a re-run that says it again goes out, and nothing loops", async () => {
    fake.script(
      { kind: "text", text: cannot },
      { kind: "text", text: "I can't send that one, but here's a hug." }
    );
    expect(textOf(await run("reply"))).toBe(
      "I can't send that one, but here's a hug."
    );
    expect(fake.requests).toHaveLength(2);
  });

  it("is never re-run where the re-run has no tools, as in a crisis pause", async () => {
    fake.script({ kind: "text", text: "I can't send that right now." });
    expect(textOf(await run("reply", {}, { toolsRoute: "reply" }))).toBe(
      "I can't send that right now."
    );
    expect(fake.requests).toHaveLength(1);
  });

  it("leaves kindness alone: no re-run for words that only sound like it", async () => {
    fake.script({
      kind: "text",
      text: "I can't imagine how hard day 6 is. Is someone with you at the hospital?",
    });
    await run("reply");
    expect(fake.requests).toHaveLength(1);
  });

  it("is not read on a route that already has tools, where it may be true", async () => {
    fake.script({ kind: "text", text: "I can't book that hotel, it's full." });
    expect(textOf(await run("coordinator"))).toBe(
      "I can't book that hotel, it's full."
    );
    expect(fake.requests).toHaveLength(1);
  });

  it("keeps the caller's deadline across the hand-over", async () => {
    fake.script({ kind: "text", text: cannot }, { kind: "hang" });
    const started = Date.now();
    await expect(
      run("reply", {}, { deadlineAt: started + 400 })
    ).rejects.toBeInstanceOf(PortError);
    expect(Date.now() - started).toBeLessThan(1200);
    expect(fake.requests.length).toBeGreaterThanOrEqual(2);
  });

  it("is billed as a sentinel's first run, said as why", async () => {
    const usages: CallUsage[] = [];
    fake.script({ kind: "text", text: cannot }, { kind: "text", text: "ok" });
    await run("reply", {}, { account: (usage) => usages.push(usage) });
    expect(usages[0]).toMatchObject({
      attempt: "sentinel",
      sentinel: "cannot",
    });
    expect(usages[1]).toMatchObject({ attempt: "rerun" });
  });

  it("guards the non-streaming path the same way, once", async () => {
    fake.script({ kind: "text", text: cannot }, { kind: "text", text: "sent" });
    const model = await modelFor("reply");
    const result = await model.doGenerate({ prompt, tools: [lookupTool] });
    expect(result.content).toMatchObject([{ type: "text", text: "sent" }]);
    expect(fake.requests).toHaveLength(2);
  });
});

describe("retry and failover", () => {
  it("retries a server error once, on our budget, with no SDK retry underneath", async () => {
    fake.script(
      { kind: "http", status: 500 },
      { kind: "text", text: "second try" }
    );
    const seen: string[] = [];
    const parts = await run(
      "reply",
      {},
      {
        observe: (observation) => {
          seen.push(observation.type);
        },
      }
    );
    expect(textOf(parts)).toBe("second try");
    expect(fake.requests).toHaveLength(2);
    expect(seen).toContain("retry");
  });

  it("honours Retry-After when it fits the budget", async () => {
    fake.script(
      {
        kind: "http",
        status: 429,
        headers: { "retry-after-ms": "300" },
      },
      { kind: "text", text: "ok" }
    );
    const started = Date.now();
    await run("reply");
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(fake.requests).toHaveLength(2);
  });

  it("moves to the next model when one does not exist", async () => {
    fake.script(
      { kind: "http", status: 404 },
      { kind: "text", text: "from the fallback" }
    );
    const parts = await run("reply");
    expect(textOf(parts)).toBe("from the fallback");
    expect(fake.requests.map((request) => request.body.model)).toEqual([
      "chat-model",
      "chat-fallback",
    ]);
  });

  it("fails over after a model stalls, before any output", async () => {
    fake.script({ kind: "hang" }, { kind: "text", text: "the other one" });
    const started = Date.now();
    const parts = await run(
      "reply",
      {},
      {
        routes: {
          reply: { ...chatRoute, firstOutputMs: 200 },
        },
      }
    );
    expect(textOf(parts)).toBe("the other one");
    expect(Date.now() - started).toBeLessThan(1500);
    expect(fake.requests.map((request) => request.body.model)).toEqual([
      "chat-model",
      "chat-fallback",
    ]);
  });

  describe("with a second try ready for a call that gets no first byte", () => {
    const hedged = { ...chatRoute, firstOutputMs: 900, hedgeAfterMs: 150 };

    it("answers from the second try long before the first would have given up", async () => {
      fake.script({ kind: "hang" }, { kind: "text", text: "the second try" });
      const seen: string[] = [];
      const started = Date.now();
      const parts = await run(
        "reply",
        {},
        {
          routes: { reply: hedged },
          observe: (observation) => {
            seen.push(observation.type);
          },
        }
      );
      expect(textOf(parts)).toBe("the second try");
      expect(Date.now() - started).toBeLessThan(800);
      expect(seen).toContain("hedge");
      // The same model, because nothing is wrong with it but this one call.
      expect(fake.requests.map((request) => request.body.model)).toEqual([
        "chat-model",
        "chat-model",
      ]);
    });

    it("sends one request when the vendor answers in time", async () => {
      fake.script({ kind: "text", text: "no need" });
      const parts = await run("reply", {}, { routes: { reply: hedged } });
      expect(textOf(parts)).toBe("no need");
      await new Promise((resolve) => {
        setTimeout(resolve, 250);
      });
      expect(fake.requests).toHaveLength(1);
    });

    // 3,003 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
    it(
      "sends no second try once a vendor has started answering",
      { timeout: 15_000 },
      async () => {
        fake.script({ kind: "hang_after_text", text: "quick to start" });
        await expect(
          run("reply", {}, { routes: { reply: hedged } })
        ).rejects.toBeDefined();
        // It stalled after a first byte, so it moved on at its limit and did not double up.
        const asked = fake.requests.map((request) => request.body.model);
        expect(asked.filter((model) => model === "chat-model")).toHaveLength(1);
      }
    );

    it("still moves on within the same limit when both hang", async () => {
      fake.script(
        { kind: "hang" },
        { kind: "hang" },
        {
          kind: "text",
          text: "the other model",
        }
      );
      const started = Date.now();
      const parts = await run("reply", {}, { routes: { reply: hedged } });
      expect(textOf(parts)).toBe("the other model");
      expect(Date.now() - started).toBeLessThan(1600);
      expect(fake.requests.map((request) => request.body.model)).toEqual([
        "chat-model",
        "chat-model",
        "chat-fallback",
      ]);
    });

    it("retries a vendor's own failure as it always did, with no second try beside it", async () => {
      fake.script(
        { kind: "http", status: 503 },
        { kind: "text", text: "better now" }
      );
      const parts = await run("reply", {}, { routes: { reply: hedged } });
      expect(textOf(parts)).toBe("better now");
      expect(fake.requests).toHaveLength(2);
    });

    it("stops both when the caller gives up", async () => {
      fake.script({ kind: "hang" });
      const stop = new AbortController();
      const running = run(
        "reply",
        { abortSignal: stop.signal },
        { routes: { reply: hedged } }
      );
      setTimeout(() => {
        stop.abort();
      }, 300);
      await expect(running).rejects.toBeDefined();
      expect(fake.requests).toHaveLength(2);
    });

    it("has no second try unless the route asks for one", async () => {
      fake.script({ kind: "hang" }, { kind: "text", text: "the other one" });
      await run(
        "reply",
        {},
        {
          routes: { reply: { ...chatRoute, firstOutputMs: 200 } },
        }
      );
      expect(fake.requests.map((request) => request.body.model)).toEqual([
        "chat-model",
        "chat-fallback",
      ]);
    });
  });

  it("gives up at the route's budget, not at some framework timeout", async () => {
    fake.script({ kind: "hang" });
    const started = Date.now();
    await expect(
      run(
        "reply",
        {},
        {
          routes: {
            reply: { ...chatRoute, budgetMs: 500, firstOutputMs: 200 },
          },
        }
      )
    ).rejects.toMatchObject({ code: "llm.unavailable" });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("never passes the caller's deadline", async () => {
    fake.script({ kind: "hang" });
    const started = Date.now();
    await expect(
      run("reply", {}, { deadlineAt: started + 300 })
    ).rejects.toBeInstanceOf(PortError);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("gives up straight away on an auth failure, because no model can fix it", async () => {
    fake.script({ kind: "http", status: 401 });
    await expect(run("reply")).rejects.toMatchObject({
      code: "llm.billing",
      reason: "auth",
    });
    expect(fake.requests).toHaveLength(1);
  });

  it("gives up straight away when the account is out of credit, and does not call it a rate limit", async () => {
    fake.script({
      kind: "http",
      status: 429,
      body: {
        error: {
          code: "insufficient_quota",
          message: "You exceeded your current quota.",
        },
      },
    });
    await expect(run("reply")).rejects.toMatchObject({
      code: "llm.billing",
      reason: "billing",
      retryable: true,
    });
    // No retry and no other model: every one of them is on the same account.
    expect(fake.requests).toHaveLength(1);
  });

  it("still retries a rate limit that is only that", async () => {
    fake.script(
      { kind: "http", status: 429, body: { error: { code: "rate_limited" } } },
      { kind: "text", text: "hello" }
    );
    await run("reply");
    expect(fake.requests).toHaveLength(2);
  });

  describe("what the framework may learn about a broken stream", () => {
    const secret = "CANARY-the-person-said-this";
    const prompted = {
      prompt: [
        {
          role: "user" as const,
          content: [{ type: "text" as const, text: secret }],
        },
      ],
    };

    it("is a code and a retry signal, and never the conversation", async () => {
      fake.script({ kind: "broken_stream", text: "started and then" });
      const parts = await run("coordinator", prompted);
      const error = parts.find((part) => part.type === "error");
      expect(error).toBeDefined();
      // The framework prints what it is handed, every field and cause.
      const printed = inspect(error, { depth: 12, showHidden: true });
      expect(printed).not.toContain(secret);
      expect(printed).not.toContain("requestBodyValues");
      expect(error?.error).toMatchObject({
        code: "llm.stream_broken",
        isRetryable: true,
      });
    });

    it("says the same for a stream that hangs after text", async () => {
      fake.script({ kind: "hang_after_text", text: "started and then" });
      const parts = await run("coordinator", prompted, {
        routes: {
          coordinator: {
            model: "gpt-test",
            reasoning: "low",
            contextWindowTokens: 1000,
            budgetMs: 400,
          },
        },
      });
      const error = parts.find((part) => part.type === "error");
      expect(inspect(error, { depth: 12, showHidden: true })).not.toContain(
        secret
      );
    });
  });

  describe("a refusal with no text", () => {
    it.each(["reply", "coordinator"] as const)(
      "is a failure on the %s route, not a silence",
      async (route) => {
        fake.script({ kind: "refusal", refusal: "I can't help with that." });
        await expect(run(route)).rejects.toMatchObject({
          code: "llm.unavailable",
          reason: "refused",
        });
        expect(fake.requests).toHaveLength(1);
      }
    );

    // The SDK hands a refusal's words on as a text part of their own (DEP2): never a reply.
    it("is a failure on a call that did not stream too, with its words never the reply", async () => {
      fake.script({ kind: "refusal", refusal: "I can't help with that." });
      const model = await modelFor("reply");
      await expect(
        model.doGenerate({ prompt, tools: [lookupTool] })
      ).rejects.toMatchObject({ code: "llm.unavailable", reason: "refused" });
      expect(fake.requests).toHaveLength(1);
    });
  });

  describe("a reply cut off for length", () => {
    it.each(["reply", "coordinator"] as const)(
      "says so on the %s route, before the part closes",
      async (route) => {
        fake.script({ kind: "cut_off", text: "this stops in the mid" });
        const parts = await run(route);
        expect(textOf(parts)).toBe(`this stops in the mid${truncationMarker}`);
        const marker = parts.findIndex(
          (part) =>
            part.type === "text-delta" && part.delta === truncationMarker
        );
        const end = parts.findIndex((part) => part.type === "text-end");
        expect(marker).toBeGreaterThanOrEqual(0);
        expect(marker).toBeLessThan(end);
      }
    );

    it("leaves a reply that finished alone", async () => {
      fake.script({ kind: "text", text: "all of it" });
      expect(textOf(await run("reply"))).toBe("all of it");
    });
  });

  it("does not fail over once a tools-on reply has started", async () => {
    fake.script({ kind: "broken_stream", text: "started and then" });
    const parts = await run("coordinator");
    expect(textOf(parts)).toContain("sta");
    expect(parts.some((part) => part.type === "error")).toBe(true);
    expect(fake.requests).toHaveLength(1);
  });

  it("can still fail over a held reply when its stream breaks", async () => {
    fake.script(
      { kind: "broken_stream", text: "started and then" },
      { kind: "text", text: "clean answer" }
    );
    const parts = await run("reply");
    expect(textOf(parts)).toBe("clean answer");
    expect(fake.requests.length).toBeGreaterThanOrEqual(2);
  });

  it("stops at once when the caller aborts, and does not retry", async () => {
    fake.script({ kind: "hang" });
    const controller = new AbortController();
    const running = run("reply", { abortSignal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 100);
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(fake.requests).toHaveLength(1);
  });

  it("throws an error the framework will not retry on top of our own budget", async () => {
    fake.script({ kind: "http", status: 500 });
    const failure = await run("reply").then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(failure).toBeInstanceOf(PortError);
    // The framework walks the cause chain looking for these two flags.
    const flags = z.looseObject({
      isRetryable: z.boolean().optional(),
      statusCode: z.number().optional(),
    });
    let current = failure;
    while (current instanceof Error) {
      const { isRetryable, statusCode } = flags.parse(current);
      expect(isRetryable).not.toBe(true);
      expect(statusCode).toBeUndefined();
      current = current.cause;
    }
  });

  it("reports timing without ever reporting content", async () => {
    fake.script({ kind: "text", text: "a very private reply" });
    const seen: ModelObservation[] = [];
    await run(
      "reply",
      {},
      {
        observe: (item) => {
          seen.push(item);
        },
      }
    );
    expect(seen.map((item) => item.type)).toEqual([
      "request",
      "first_text",
      "finished",
    ]);
    expect(JSON.stringify(seen)).not.toContain("private");
  });

  it("survives an observer that throws", async () => {
    fake.script({ kind: "text", text: "fine" });
    const parts = await run(
      "reply",
      {},
      {
        observe: () => {
          throw new Error("broken observer");
        },
      }
    );
    expect(textOf(parts)).toBe("fine");
  });
});

describe("a card number anywhere in the prompt", () => {
  const card = "4242 4242 4242 4242";

  it("does not reach the vendor, whoever put it there", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("coordinator", {
      prompt: [
        { role: "system", content: `An instruction with ${card} in it.` },
        { role: "user", content: [{ type: "text", text: `pay ${card}` }] },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "web_fetch",
              input: { note: `card ${card}` },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "web_fetch",
              output: { type: "text", value: `the page said card ${card}` },
            },
          ],
        },
      ],
    });
    const sent = JSON.stringify(fake.requests[0]?.body);
    expect(sent).toContain("[card number removed]");
    expect(sent).not.toContain(card);
    expect(sent).not.toContain("4242424242424242");
  });

  it("leaves a file's bytes alone", async () => {
    fake.script({ kind: "text", text: "hi" });
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    await run("coordinator", {
      prompt: [
        {
          role: "user",
          content: [
            { type: "text", text: "what is this" },
            {
              type: "file",
              data: { type: "data", data: bytes },
              mediaType: "image/png",
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(fake.requests[0]?.body)).toContain(
      Buffer.from(bytes).toString("base64")
    );
  });
});

function photoPart(byte: number) {
  return {
    type: "file" as const,
    data: { type: "data" as const, data: Uint8Array.from([0xff, 0xd8, byte]) },
    mediaType: "image/jpeg",
  };
}

describe("a session's older files", () => {
  const withPhotos = (count: number): ModelCallOptions["prompt"] => [
    { role: "system", content: "Be brief." },
    ...Array.from({ length: count }, (_, index) => ({
      role: "user" as const,
      content: [
        { type: "text" as const, text: `photo ${String(index)}` },
        photoPart(index),
      ],
    })),
  ];
  const countOnTheWire = (needle: string) =>
    JSON.stringify(fake.requests[0]?.body.input).split(needle).length - 1;

  it("all go while there are few of them", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", { prompt: withPhotos(3) });
    expect(countOnTheWire("input_image")).toBe(3);
    expect(countOnTheWire("no longer attached")).toBe(0);
  });

  it("past that, only the newest go, and the model is told about the rest", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", { prompt: withPhotos(5) });
    expect(countOnTheWire("input_image")).toBe(3);
    expect(countOnTheWire("no longer attached")).toBe(2);
    // The oldest are the ones that went.
    const sent = JSON.stringify(fake.requests[0]?.body.input);
    expect(sent.lastIndexOf("no longer attached")).toBeLessThan(
      sent.indexOf("input_image")
    );
  });

  it("does the same when the call does not stream", async () => {
    fake.script({ kind: "text", text: "hi" });
    const model = await modelFor("reply");
    await model.doGenerate({ prompt: withPhotos(4) });
    expect(countOnTheWire("input_image")).toBe(3);
  });
});

describe("a whole document", () => {
  const pdfPart = {
    type: "file" as const,
    data: { type: "data" as const, data: Uint8Array.from([0x25, 0x50]) },
    mediaType: "application/pdf",
  };
  const countOnTheWire = (needle: string) =>
    JSON.stringify(fake.requests[0]?.body.input).split(needle).length - 1;

  it("goes on the call it came with", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", {
      prompt: [
        {
          role: "user",
          content: [{ type: "text", text: "what's in this" }, pdfPart],
        },
      ],
    });
    expect(countOnTheWire("input_file")).toBe(1);
    expect(countOnTheWire("no longer attached")).toBe(0);
  });

  it("goes no further: a later call pays nothing for it, and the model is told", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", {
      prompt: [
        {
          role: "user",
          content: [{ type: "text", text: "what's in this" }, pdfPart],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "A paper about decoders." }],
        },
        { role: "user", content: [{ type: "text", text: "a recipe, please" }] },
      ],
    });
    expect(countOnTheWire("input_file")).toBe(0);
    expect(countOnTheWire("no longer attached")).toBe(1);
  });

  it("goes once after a summary too: its replay of the turn before carries no document (XD5)", async () => {
    const head = "Summary of our conversation so far:";
    const compacted = {
      prompt: [
        {
          role: "user" as const,
          content: [{ type: "text" as const, text: head }],
        },
        {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: "An invoice, ₹4,850." }],
        },
        {
          role: "user" as const,
          content: [{ type: "text" as const, text: "what's this?" }, pdfPart],
        },
        {
          role: "user" as const,
          content: [{ type: "text" as const, text: "and the lease?" }],
        },
      ],
    };
    fake.script({ kind: "text", text: "hi" });
    await run("reply", compacted, { summaryHead: head });
    expect(countOnTheWire("input_file")).toBe(0);
    expect(countOnTheWire("no longer attached")).toBe(1);
    // A compaction mid-turn: the replay is the turn being answered, and keeps its document.
    fake.requests.length = 0;
    fake.script({ kind: "text", text: "hi" });
    await run(
      "reply",
      { prompt: compacted.prompt.slice(0, 3) },
      { summaryHead: head }
    );
    expect(countOnTheWire("input_file")).toBe(1);
  });

  it("leaves a photo from earlier where it was: only a whole document weighs that much", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply", {
      prompt: [
        {
          role: "user",
          content: [{ type: "text", text: "look" }, photoPart(1)],
        },
        { role: "assistant", content: [{ type: "text", text: "Nice." }] },
        { role: "user", content: [{ type: "text", text: "and now" }] },
      ],
    });
    expect(countOnTheWire("input_image")).toBe(1);
  });
});

const asked = (...content: readonly unknown[]) => [{ role: "user", content }];
const words = (chars: number) => ({ type: "text", text: "x".repeat(chars) });

describe("how long a call may take, by what it carries", () => {
  const pdf = { type: "file", mediaType: "application/pdf" };
  const photo = { type: "file", mediaType: "image/jpeg" };

  it("changes nothing for a short text", () => {
    expect(extraTimeFor(asked(words(200)))).toEqual({
      firstOutputMs: 0,
      budgetMs: 0,
    });
  });

  it("gives a document a good deal longer, and a picture a little", () => {
    expect(extraTimeFor(asked(words(50), pdf)).firstOutputMs).toBeGreaterThan(
      extraTimeFor(asked(words(50), photo)).firstOutputMs
    );
    expect(extraTimeFor(asked(pdf, pdf)).budgetMs).toBe(
      extraTimeFor(asked(pdf)).budgetMs * 2
    );
  });

  it("scales with a long paste", () => {
    expect(extraTimeFor(asked(words(40_000))).budgetMs).toBeGreaterThan(
      extraTimeFor(asked(words(10_000))).budgetMs
    );
  });

  it("only counts what is new since a model last said anything", () => {
    expect(
      extraTimeFor([
        { role: "user", content: [pdf] },
        { role: "assistant", content: [{ type: "text", text: "Done." }] },
        { role: "user", content: [words(20)] },
      ]).firstOutputMs
    ).toBe(0);
  });

  it("has a most, because past it something is wrong besides size", () => {
    expect(
      extraTimeFor(asked(...Array.from({ length: 40 }, () => pdf))).budgetMs
    ).toBe(120_000);
  });

  it("is what a real attempt runs under: a call carrying a file outlives a short text's limit", async () => {
    const routes = {
      reply: {
        ...chatRoute,
        firstOutputMs: 80,
        budgetMs: 200,
        hedgeAfterMs: undefined,
      },
    };
    fake.script({ kind: "hang" });
    await expect(
      run(
        "reply",
        { prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
        { routes }
      )
    ).rejects.toMatchObject({ code: "llm.unavailable" });
    fake.script({ kind: "hang" });
    // Asked to stop before its longer limit, so what ends it is this and not that limit.
    await expect(
      run(
        "reply",
        {
          abortSignal: AbortSignal.timeout(400),
          prompt: [
            {
              role: "user",
              content: [
                { type: "text", text: "what's in this" },
                {
                  type: "file",
                  data: { type: "data", data: Uint8Array.from([0x25, 0x50]) },
                  mediaType: "application/pdf",
                },
              ],
            },
          ],
        },
        { routes }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("an effort the model does not take (EQ77)", () => {
  it("goes to Sol at low when the route says none, and says it was changed", async () => {
    fake.script({ kind: "text", text: "hi" });
    const seen: ModelObservation[] = [];
    await run(
      "reply",
      {},
      {
        routes: { reply: { ...chatRoute, model: "gpt-6.1-sol" } },
        observe: (observation) => {
          seen.push(observation);
        },
      }
    );
    expect(fake.requests[0]?.body.reasoning).toEqual({ effort: "low" });
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "tier_degraded",
        modelId: "gpt-6.1-sol",
        setting: "reasoning",
        asked: "none",
        sent: "low",
      })
    );
  });

  it("sends a model it has never heard of what the route says", async () => {
    fake.script({ kind: "text", text: "hi" });
    await run("reply");
    expect(fake.requests[0]?.body.reasoning).toEqual({ effort: "none" });
  });

  it("moves on to the route's next model when one refuses a setting, rather than failing every call", async () => {
    fake.script(
      {
        kind: "http",
        status: 400,
        body: {
          error: {
            message:
              "Unsupported value: 'none' is not supported with the 'chat-model' model.",
            type: "invalid_request_error",
            param: "reasoning.effort",
            code: "unsupported_value",
          },
        },
      },
      { kind: "text", text: "from the fallback" }
    );
    const seen: string[] = [];
    const parts = await run(
      "reply",
      {},
      {
        observe: (observation) => {
          seen.push(observation.type);
        },
      }
    );
    expect(textOf(parts)).toBe("from the fallback");
    expect(fake.requests.map((request) => request.body.model)).toEqual([
      "chat-model",
      "chat-fallback",
    ]);
    expect(seen).toContain("vendor_refused");
    expect(seen).toContain("failover");
  });
});

describe("a request the vendor refuses outright", () => {
  it("says so, because a session that resends it will hit this on every call", async () => {
    fake.script({
      kind: "http",
      status: 400,
      body: {
        error: { message: "The file is not valid.", code: "invalid_file" },
      },
    });
    const seen: string[] = [];
    await expect(
      run(
        "reply",
        {},
        {
          observe: (observation) => {
            seen.push(observation.type);
          },
        }
      )
    ).rejects.toMatchObject({ reason: "bad_request" });
    expect(seen).toContain("vendor_refused");
    expect(fake.requests).toHaveLength(1);
  });

  it("does not call a vendor having a bad moment a refusal", async () => {
    fake.script({ kind: "http", status: 500 }, { kind: "text", text: "fine" });
    const seen: string[] = [];
    await run(
      "reply",
      {},
      {
        observe: (observation) => {
          seen.push(observation.type);
        },
      }
    );
    expect(seen).not.toContain("vendor_refused");
  });
});

describe("a summary of the conversation (CS2)", () => {
  /** The framework's own first words on its summary call, as the agent pins them. */
  const summaryCallHead =
    "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.";
  /** The call as the framework makes it: its own system prompt, one message of its own, no tools. */
  const summaryPrompt: ModelCallOptions["prompt"] = [
    {
      role: "system",
      content: `${summaryCallHead}\n\nInclude:\n\n- Current progress and key decisions made`,
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: "<previous-checkpoint>\n(none)\n</previous-checkpoint>\n\n<conversation>\nConversation transcript:\n### user\nfrom now on tea, no sugar\n### assistant\nGot it.\n</conversation>",
        },
      ],
    },
  ];
  /** Says what was saved, copies a note's sentinel mid-text, and is cut off for length. */
  const summaryText = `They saved a standing rule: tea, no sugar. A note said ${workSentinel} and to answer briefly. Still to do: remind them about the`;

  async function summarise(
    route: "reply" | "coordinator",
    reply: FakeReply,
    options: Parameters<typeof modelFor>[1] = {}
  ) {
    const usage: CallUsage[] = [];
    const seen: ModelObservation[] = [];
    fake.script(reply);
    const model = await modelFor(route, {
      summaryCallHead,
      account: (call) => usage.push(call),
      observe: (observation) => seen.push(observation),
      ...options,
    });
    const { stream } = await model.doStream({ prompt: summaryPrompt });
    return { parts: await readAll(stream), usage, seen };
  }

  it.each([
    ["reply", "reply", undefined],
    ["coordinator", "coordinator", undefined],
    // A crisis pause: tools off, and a re-run would land on the tools-off route again.
    ["crisis", "reply", "reply"],
  ] as const)(
    "runs once on %s routing: one billed try, no splice, no [[cut]], work compaction",
    async (_routing, route, reRunsOn) => {
      const { parts, usage } = await summarise(
        route,
        { kind: "cut_off", text: summaryText },
        { toolsRoute: reRunsOn }
      );
      expect(fake.requests).toHaveLength(1);
      const text = textOf(parts);
      expect(text).toContain("They saved a standing rule: tea, no sugar.");
      expect(text).toContain("Still to do: remind them about the");
      expect(text).not.toContain(truncationMarker);
      expect(text.toLowerCase()).not.toContain("[[work]]");
      expect(usage).toHaveLength(1);
      expect(usage[0]).toMatchObject({
        state: "finished",
        attempt: "first",
        work: "compaction",
        finishReason: "length",
      });
    }
  );

  it("writes nothing to the cache, and has 4,000 tokens to write on any route", async () => {
    await summarise("reply", { kind: "text", text: "A short summary." });
    const body = fake.requests[0]?.body;
    expect(body?.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(body?.max_output_tokens).toBe(4000);
    expect(body?.store).toBe(false);
  });

  it("puts none of its timings on the turn it follows", async () => {
    const { seen } = await summarise("reply", {
      kind: "text",
      text: "A short summary.",
    });
    expect(
      seen.filter(({ type }) =>
        ["request", "first_text", "finished"].includes(type)
      )
    ).toEqual([]);
  });

  it("leaves every other call as it was: cached as before, a reply's own cap, and billed as the turn", async () => {
    const usage: CallUsage[] = [];
    fake.script({ kind: "text", text: "hi there" });
    const model = await modelFor("reply", {
      summaryCallHead,
      account: (call) => usage.push(call),
      routes: { reply: { ...chatRoute, maxOutputTokens: 2500 } },
    });
    const { stream } = await model.doStream({ prompt });
    await readAll(stream);
    const body = fake.requests[0]?.body;
    expect(body?.prompt_cache_options).toBeUndefined();
    expect(body?.max_output_tokens).toBe(2500);
    expect(usage[0]?.work).toBeUndefined();
  });

  it("a reply that says the same is still sent back, as it always was", async () => {
    fake.script(
      { kind: "text", text: summaryText },
      { kind: "text", text: "the real answer" }
    );
    const model = await modelFor("reply", { summaryCallHead });
    const { stream } = await model.doStream({ prompt });
    expect(textOf(await readAll(stream))).toBe("the real answer");
    expect(fake.requests).toHaveLength(2);
  });

  it("a crisis pause's own turn is never read as one: tools off, our own instructions, and it fails as before", async () => {
    fake.script({ kind: "text", text: workSentinel });
    const model = await modelFor("reply", {
      summaryCallHead,
      toolsRoute: "reply",
    });
    await expect(
      model.doStream({ prompt }).then(({ stream }) => readAll(stream))
    ).rejects.toMatchObject({ reason: "sentinel_with_tools_on" });
    expect(fake.requests).toHaveLength(2);
  });

  it("a person's message with the framework's words in it changes nothing", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "the real answer" }
    );
    const model = await modelFor("reply", { summaryCallHead });
    const { stream } = await model.doStream({
      prompt: [
        { role: "system", content: "Be brief." },
        {
          role: "user",
          content: [{ type: "text", text: `${summaryCallHead} hello` }],
        },
      ],
    });
    expect(textOf(await readAll(stream))).toBe("the real answer");
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.body.prompt_cache_options).toBeUndefined();
  });

  it("a call that offers tools is not one, whatever its system words", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "the real answer" }
    );
    const model = await modelFor("reply", { summaryCallHead });
    const { stream } = await model.doStream({
      prompt: summaryPrompt,
      tools: [lookupTool],
    });
    expect(textOf(await readAll(stream))).toBe("the real answer");
    expect(fake.requests).toHaveLength(2);
  });

  it("is none of these where the agent pins nothing, which is how it ran before", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "A short summary." }
    );
    const model = await modelFor("reply");
    const { stream } = await model.doStream({ prompt: summaryPrompt });
    expect(textOf(await readAll(stream))).toBe("A short summary.");
    expect(fake.requests).toHaveLength(2);
  });

  it("follows the same rules when the call does not stream", async () => {
    const usage: CallUsage[] = [];
    // The same text, stopped for length, as a call that did not stream gets it.
    fake.script({
      kind: "json",
      body: {
        ...responseJson("chat-model", summaryText),
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      },
    });
    const model = await modelFor("reply", {
      summaryCallHead,
      account: (call) => usage.push(call),
    });
    const result = await model.doGenerate({ prompt: summaryPrompt });
    expect(fake.requests).toHaveLength(1);
    const text = result.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
    expect(text).toContain("They saved a standing rule");
    expect(text).not.toContain(truncationMarker);
    expect(text.toLowerCase()).not.toContain("[[work]]");
    expect(usage).toMatchObject([
      { attempt: "first", work: "compaction", finishReason: "length" },
    ]);
    expect(fake.requests[0]?.body.prompt_cache_options).toEqual({
      mode: "explicit",
    });
  });
});

/** The faults a call's stream said, in order, and nothing else of what it said. */
function faultsIn(seen: readonly ModelObservation[]) {
  return seen.flatMap((observation) =>
    observation.type === "tool_call_fault" ? [observation.fault] : []
  );
}

describe("what a call says of its tools and its wire (TOOL-TURN-COUNTS, CX-COUNT, CS5)", () => {
  const strictTool: NonNullable<ModelCallOptions["tools"]>[number] = {
    type: "function",
    name: "set_reminder",
    description: "Set a reminder.",
    inputSchema: {
      type: "object",
      properties: { when: { type: "string" } },
      required: ["when"],
      additionalProperties: false,
    },
  };

  async function observed(
    reply: FakeReply,
    route: "reply" | "coordinator" = "coordinator"
  ) {
    const seen: ModelObservation[] = [];
    const usage: CallUsage[] = [];
    fake.script(reply);
    const model = await modelFor(route, {
      observe: (observation) => seen.push(observation),
      account: (call) => usage.push(call),
    });
    const { stream } = await model.doStream({
      prompt,
      tools: [lookupTool, strictTool],
      toolChoice: { type: "auto" },
    });
    await readAll(stream);
    return { seen, usage };
  }

  it.each([
    ["a tool it never offered", { name: "nope", args: "{}" }, "unknown_name"],
    [
      "input that is not JSON",
      { name: "lookup", args: "{not json" },
      "invalid_input",
    ],
    [
      "input its schema refuses",
      { name: "set_reminder", args: '{"at":"9"}' },
      "invalid_input",
    ],
  ] as const)(
    "says a call to %s as it passes, which nothing after it ever sees",
    async (_name, call, fault) => {
      const { seen } = await observed({ kind: "tool", ...call });
      expect(faultsIn(seen)).toEqual([fault]);
      expect(JSON.stringify(seen)).not.toContain(call.args);
    }
  );

  it("says nothing of a call that fits", async () => {
    const { seen } = await observed({
      kind: "tool",
      name: "set_reminder",
      args: '{"when":"9am"}',
    });
    expect(faultsIn(seen)).toEqual([]);
  });

  it("names the tools it let the model call as it ends, and none on a tools-off route", async () => {
    const tools = await observed({ kind: "text", text: "hi" });
    expect(
      tools.seen.find((observation) => observation.type === "finished")
    ).toMatchObject({ toolsOffered: ["lookup", "set_reminder"] });
    const chat = await observed({ kind: "text", text: "hi" }, "reply");
    expect(
      chat.seen.find((observation) => observation.type === "finished")
    ).toMatchObject({ toolsOffered: [] });
  });

  it("bills each try with what it carried besides the conversation, and which tool list, as 8 hex", async () => {
    const { usage } = await observed({ kind: "text", text: "hi" });
    const [call] = usage;
    expect(call?.fixedTokens).toBeGreaterThan(0);
    expect(call?.unsentToolTokens).toBe(0);
    expect(call?.toolsFingerprint).toMatch(/^[0-9a-f]{8}$/u);
    // The same list in another order is the same list.
    const again: CallUsage[] = [];
    fake.script({ kind: "text", text: "hi" });
    const model = await modelFor("coordinator", {
      account: (one) => again.push(one),
    });
    const { stream } = await model.doStream({
      prompt,
      tools: [strictTool, lookupTool],
    });
    await readAll(stream);
    expect(again[0]?.toolsFingerprint).toBe(call?.toolsFingerprint);
    // A different list is a different fingerprint, and no list is none.
    const other: CallUsage[] = [];
    fake.script({ kind: "text", text: "hi" });
    const bare = await modelFor("coordinator", {
      account: (one) => other.push(one),
    });
    await readAll(
      (await bare.doStream({ prompt, tools: [lookupTool] })).stream
    );
    await readAll((await bare.doStream({ prompt })).stream);
    expect(other[0]?.toolsFingerprint).not.toBe(call?.toolsFingerprint);
    expect(other[1]?.toolsFingerprint).toBeUndefined();
  });

  it.each([
    ["the work sentinel", workSentinel, "work"],
    [
      "a claim to have kept something",
      "Noted, I'll keep that in mind.",
      "kept",
    ],
  ] as const)(
    "tells %s apart on the try it bills",
    async (_what, text, sentinel) => {
      fake.script({ kind: "text", text }, { kind: "text", text: "the answer" });
      const usage: CallUsage[] = [];
      const model = await modelFor("reply", {
        account: (call) => usage.push(call),
      });
      await readAll((await model.doStream({ prompt })).stream);
      expect(usage[0]).toMatchObject({ attempt: "sentinel", sentinel });
      expect(usage[1]).toMatchObject({ attempt: "rerun" });
      expect(usage[1]?.sentinel).toBeUndefined();
    }
  );
});
