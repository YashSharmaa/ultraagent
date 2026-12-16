/**
 * The port through the real SDK and the route layer, against a fake fetch that records every body
 * that went out (decisions ORA1 to ORA6): lazy creation and its key, the explicit base URL, what a
 * route's tier becomes on each kind of model, what is refused before the network, OpenRouter's own
 * refusals as the port says them, and what the ledger hears a call cost.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import type { LlmRoute, LlmRouteSpec } from "@core/control-plane/types";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type {
  RouteLanguageModel,
  RoutePart,
} from "@core/ports/llm-route/model";
import {
  chatCompletion,
  chatStream,
  errorResponse,
  recordingFetch,
  refusalStream,
  streamed,
  streamResponse,
  toolCallStream,
} from "@tests/helpers/fake-openrouter";
import type { RecordedRequest } from "@tests/helpers/fake-openrouter";
import { openrouterDefinition } from "../definition";
import { createOpenrouterPort } from "../port";

afterEach(() => {
  vi.unstubAllEnvs();
});

const sonnet = "anthropic/claude-sonnet-5.5";
const terra = "openai/gpt-6.1-terra";
const oss = "openai/gpt-oss-120b";

const held: LlmRouteSpec = {
  model: sonnet,
  reasoning: "none",
  verbosity: "low",
  serviceTier: "fast",
  toolChoice: "none",
  listTools: false,
  contextWindowTokens: 1_000_000,
  maxOutputTokens: 2500,
  budgetMs: 3000,
  firstOutputMs: 1000,
};

type Routes = Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>>;

function answering(request: RecordedRequest, text = "hi") {
  const model = z.string().parse(request.body.model);
  return streamed(request)
    ? streamResponse(
        chatStream(model, text, {
          prompt_tokens: 1000,
          completion_tokens: 100,
          cost: 0.0033,
        })
      )
    : Response.json(
        chatCompletion(model, text, {
          prompt_tokens: 1000,
          completion_tokens: 100,
          cost: 0.0033,
        })
      );
}

function setUp(
  routes: Routes = {},
  respond: (request: RecordedRequest) => Response = (request) =>
    answering(request),
  env: Readonly<Record<string, string>> = {
    OPENROUTER_API_KEY: "test-openrouter-key",
  }
) {
  const recorder = recordingFetch(respond);
  const known: Routes = { reply: held, ...routes };
  const deps: AdapterDeps = {
    env,
    fetch: recorder.fetch,
    now: Date.now,
    // The deployed seeds' words for the route's notes (registry batch 6, PRG190).
    prompts: () => Promise.resolve(seedPrompts),
    routeFor: (route) => {
      const spec = known[route];
      if (!spec) throw new Error(`no route ${route}`);
      return spec;
    },
  };
  return {
    ...recorder,
    port: createOpenrouterPort(openrouterDefinition.handling, deps),
  };
}

function ctl(account?: (usage: CallUsage) => void): Ctl {
  return { market: "us", signal: new AbortController().signal, account };
}

function driven(model: RuntimeModel) {
  // SAFETY: The handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

function routeModel(model: RuntimeModel) {
  // SAFETY: This test holds the adapter's own port, whose handle is a route model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
  return model as RouteLanguageModel;
}

const hello = [
  { role: "user" as const, content: [{ type: "text" as const, text: "hi" }] },
];

describe("creating it and its key (ORA1, ORA5)", () => {
  it("reaches nothing when created, and wants its key only when a call is made", async () => {
    const { port, requests } = setUp({}, (request) => answering(request), {});
    expect(requests).toEqual([]);
    const error = await port
      .complete({ route: "reply", messages: hello }, ctl())
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      code: "openrouter.missing_key",
      retryable: true,
    });
    expect(requests).toEqual([]);
  });

  it("goes to OpenRouter's own address whatever the environment says", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://elsewhere.example/v1");
    vi.stubEnv("OPENAI_API_KEY", "an-ambient-key");
    const { port, requests } = setUp();
    await port.complete({ route: "reply", messages: hello }, ctl());
    expect(requests.map((request) => request.url)).toEqual([
      "https://openrouter.ai/api/v1/chat/completions",
    ]);
    expect(requests[0]?.headers.authorization).toBe(
      "Bearer test-openrouter-key"
    );
  });
});

describe("a route's tier on each kind of model (ORA6)", () => {
  it("sends Claude the nearest effort it takes, and says what it could not send", async () => {
    const { port, requests } = setUp();
    const observations: ModelObservation[] = [];
    const binding = await port.runtimeModel(
      {
        route: "reply",
        promptCacheKey: "prompt-v1",
        observe: (observation) => observations.push(observation),
      },
      ctl()
    );
    expect(binding.degraded).toEqual([
      { setting: "reasoning", asked: "none", sent: "low" },
      { setting: "verbosity", asked: "low", sent: "not sent" },
      { setting: "serviceTier", asked: "fast", sent: "standard" },
      { setting: "promptCacheKey", asked: "set", sent: "not sent" },
    ]);
    const result = streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
    });
    expect(await result.text).toBe("hi");
    const body = requests[0]?.body ?? {};
    expect(body.reasoning_effort).toBe("low");
    expect(body.max_tokens).toBe(2500);
    for (const absent of [
      "verbosity",
      "service_tier",
      "prompt_cache_key",
      "max_completion_tokens",
      "user",
    ]) {
      expect(body[absent]).toBeUndefined();
    }
    expect(body.provider).toEqual({
      zdr: true,
      data_collection: "deny",
      only: ["amazon-bedrock", "google-vertex"],
      allow_fallbacks: true,
    });
    // Each one went to the turn's trace as it happened, the key as "set" and never itself.
    expect(
      observations
        .filter((observation) => observation.type === "tier_degraded")
        .map((observation) =>
          "setting" in observation ? observation.setting : undefined
        )
    ).toEqual(["reasoning", "verbosity", "serviceTier", "promptCacheKey"]);
    expect(JSON.stringify(observations)).not.toContain("prompt-v1");
  });

  it("sends OpenAI's models their verbosity, and the cap under the one name their endpoints take", async () => {
    const { port, requests } = setUp({
      reply: { ...held, model: terra, serviceTier: undefined },
    });
    const binding = await port.runtimeModel({ route: "reply" }, ctl());
    expect(binding.degraded).toEqual([]);
    const result = streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
    });
    await result.text;
    const body = requests[0]?.body ?? {};
    expect(body.reasoning_effort).toBe("none");
    expect(body.verbosity).toBe("low");
    expect(body.max_completion_tokens).toBe(2500);
    expect(body.max_tokens).toBeUndefined();
  });

  // SXS4-6: behind OpenAI on the founders' stack, the reply route is OpenAI's own, `low` since
  // SXS4-1, and a one-off call sized for no thinking names `none`, which goes here too.
  it("sends a one-off call's own effort in place of the route's, with its own cap", async () => {
    const { port, requests } = setUp({
      reply: {
        ...held,
        model: terra,
        reasoning: "low",
        serviceTier: undefined,
      },
    });
    await port.complete(
      {
        route: "reply",
        messages: hello,
        maxOutputTokens: 250,
        reasoning: "none",
      },
      ctl()
    );
    expect(requests[0]?.body.reasoning_effort).toBe("none");
    expect(requests[0]?.body.max_completion_tokens).toBe(250);
    await port.complete({ route: "reply", messages: hello }, ctl());
    expect(requests[1]?.body.reasoning_effort).toBe("low");
  });

  it("moves an open model to the effort it takes, up first", async () => {
    const { port, requests } = setUp({
      coordinator: {
        model: oss,
        reasoning: "xhigh",
        contextWindowTokens: 131_072,
        budgetMs: 3000,
        firstOutputMs: 1000,
      },
    });
    const binding = await port.runtimeModel({ route: "coordinator" }, ctl());
    expect(binding.degraded).toEqual([
      { setting: "reasoning", asked: "xhigh", sent: "high" },
    ]);
    await streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
    }).text;
    expect(requests[0]?.body.reasoning_effort).toBe("high");
  });

  it("carries a tool call back from a stream", async () => {
    const { port } = setUp(
      {
        coordinator: {
          model: sonnet,
          reasoning: "low",
          contextWindowTokens: 1_000_000,
          budgetMs: 3000,
          firstOutputMs: 1000,
        },
      },
      () =>
        streamResponse(
          toolCallStream(sonnet, "web_fetch", '{"url":"https://example.com"}')
        )
    );
    const binding = await port.runtimeModel({ route: "coordinator" }, ctl());
    const { stream } = await routeModel(binding.model).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "read it" }] }],
      tools: [
        {
          type: "function",
          name: "web_fetch",
          inputSchema: {
            type: "object",
            properties: { url: { type: "string" } },
          },
        },
      ],
    });
    const parts: RoutePart[] = [];
    await stream.pipeTo(
      new WritableStream({
        write(part) {
          parts.push(part);
        },
      })
    );
    expect(parts.find((part) => part.type === "tool-call")).toMatchObject({
      toolName: "web_fetch",
      input: '{"url":"https://example.com"}',
    });
  });
});

describe("refused before the network (ORA3)", () => {
  it("refuses a model off the allow-list, and fetches nothing", async () => {
    const { port, requests } = setUp({
      reply: { ...held, model: "openrouter/auto" },
    });
    await expect(
      port.complete({ route: "reply", messages: hello }, ctl())
    ).rejects.toMatchObject({ code: "openrouter.model_refused" });
    expect(requests).toEqual([]);
  });

  it("refuses a route that counts on more context than the model holds", async () => {
    const { port, requests } = setUp({
      reply: { ...held, model: oss, contextWindowTokens: 1_000_000 },
    });
    const error = await port
      .complete({ route: "reply", messages: hello }, ctl())
      .catch((cause: unknown) => cause);
    expect(String(error)).toContain("model_refused");
    expect(requests).toEqual([]);
  });

  it("tells the doctor the same, model by model", () => {
    const check = openrouterDefinition.checkRoute;
    const variant = check?.({
      model: "anthropic/claude-sonnet-5.5:free",
      fallbacks: [oss],
      contextWindowTokens: 131_072,
    });
    expect(variant?.map(({ kind, modelId }) => [kind, modelId])).toEqual([
      ["refused", "anthropic/claude-sonnet-5.5:free"],
    ]);
    expect(JSON.stringify(variant)).toContain("variant");
    const tooSmall = check?.({ model: oss, contextWindowTokens: 1_000_000 });
    expect(tooSmall?.map(({ kind, modelId }) => [kind, modelId])).toEqual([
      ["refused", oss],
    ]);
    expect(JSON.stringify(tooSmall)).toContain("131072");
    expect(check?.({ model: sonnet, reasoning: "none" })).toEqual([
      {
        kind: "degraded",
        modelId: sonnet,
        setting: "reasoning",
        asked: "none",
        sent: "low",
      },
    ]);
  });
});

const haiku = "anthropic/claude-haiku-5.5";
const noPrivateEndpoint = () =>
  errorResponse(
    404,
    "No endpoints available matching your guardrail restrictions and data policy."
  );

describe("OpenRouter's refusals, as the port says them (ORA5, as BM3 amends it)", () => {
  it("names the model no private endpoint serves, tries each model once, and leaves the next vendor the call", async () => {
    const { port, requests } = setUp(
      { reply: { ...held, fallbacks: [haiku] } },
      noPrivateEndpoint
    );
    const error = await port
      .complete({ route: "reply", messages: hello }, ctl())
      .catch((cause: unknown) => cause);
    // The last model's own words, and a failure the vendor behind it in the cell may answer.
    expect(error).toMatchObject({
      reason: "no_private_endpoint",
      modelOnly: true,
      retryable: true,
    });
    expect(String(error)).toContain(`"${haiku}"`);
    // One request each: no second try on either model.
    expect(requests.map((request) => request.body.model)).toEqual([
      sonnet,
      haiku,
    ]);
  });

  it("answers on the route's next model when the first has no private endpoint, and says so on the turn", async () => {
    const observations: ModelObservation[] = [];
    const { port, requests } = setUp(
      { reply: { ...held, fallbacks: [haiku] } },
      (request) =>
        request.body.model === sonnet
          ? noPrivateEndpoint()
          : answering(request, "from the fallback")
    );
    const binding = await port.runtimeModel(
      {
        route: "reply",
        observe: (observation) => observations.push(observation),
      },
      ctl()
    );
    const text = await streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
    }).text;
    expect(text).toBe("from the fallback");
    expect(requests.map((request) => request.body.model)).toEqual([
      sonnet,
      haiku,
    ]);
    expect(
      observations.flatMap((observation) =>
        observation.type === "tier_degraded" && observation.setting === "model"
          ? [[observation.asked, observation.sent]]
          : []
      )
    ).toEqual([[sonnet, haiku]]);
  });

  it("says the same from a stream the framework drives", async () => {
    const { port, requests } = setUp({}, () =>
      errorResponse(404, "No endpoints found matching your data policy")
    );
    const binding = await port.runtimeModel({ route: "reply" }, ctl());
    const error = await routeModel(binding.model)
      .doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      })
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(error).toMatchObject({
      reason: "no_private_endpoint",
      modelOnly: true,
    });
    expect(String(error)).toContain(`"${sonnet}"`);
    expect(requests).toHaveLength(1);
  });

  it("reads no credit as billing and a refused key as auth, with nothing billed", async () => {
    const billed: CallUsage[] = [];
    const broke = setUp({}, () =>
      errorResponse(
        402,
        "Insufficient credits. Add more using https://openrouter.ai/credits"
      )
    );
    await expect(
      broke.port.complete(
        { route: "reply", messages: hello },
        ctl((usage) => billed.push(usage))
      )
    ).rejects.toMatchObject({ reason: "billing", code: "llm.billing" });
    const locked = setUp({}, () =>
      errorResponse(401, "No auth credentials found")
    );
    await expect(
      locked.port.complete({ route: "reply", messages: hello }, ctl())
    ).rejects.toMatchObject({ reason: "auth" });
    expect(billed).toEqual([]);
  });

  it("reads a refusal OpenAI's models put in a field of its own as a refusal", async () => {
    const { port } = setUp({}, () => streamResponse(refusalStream(sonnet)));
    const binding = await port.runtimeModel({ route: "reply" }, ctl());
    const error = await routeModel(binding.model)
      .doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      })
      .then(({ stream }) => stream.pipeTo(new WritableStream()))
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(error).toMatchObject({ reason: "refused" });
  });
});

describe("what the ledger hears a call cost (ORA4)", () => {
  it("takes OpenRouter's own figure from a whole answer, and counts it against the list", async () => {
    const billed: CallUsage[] = [];
    const { port } = setUp();
    await port.complete(
      { route: "reply", messages: hello },
      ctl((usage) => billed.push(usage))
    );
    // Sonnet at the list: 1,000 in at $2 and 100 out at $10 a million is 3,000 micros. A regional
    // endpoint charged 10% more, and the ledger takes what was charged.
    expect(billed).toMatchObject([
      { state: "finished", model: sonnet, costMicros: 3300 },
    ]);
    expect(port.priceChecks()).toEqual({
      compared: 1,
      matched: 0,
      above: 1,
      below: 0,
    });
  });

  it("takes it from a stream's last chunk too", async () => {
    const billed: CallUsage[] = [];
    const { port } = setUp();
    const binding = await port.runtimeModel(
      { route: "reply" },
      ctl((usage) => billed.push(usage))
    );
    await streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
    }).text;
    expect(billed).toMatchObject([
      {
        state: "finished",
        providerResponseId: "gen-fake-stream",
        costMicros: 3300,
      },
    ]);
    expect(port.priceChecks().compared).toBe(1);
  });

  it("prices at the list where an answer says no cost", async () => {
    const billed: CallUsage[] = [];
    const { port } = setUp({}, (request) =>
      Response.json(
        chatCompletion(z.string().parse(request.body.model), "hi", {
          prompt_tokens: 1000,
          completion_tokens: 100,
        })
      )
    );
    await port.complete(
      { route: "reply", messages: hello },
      ctl((usage) => billed.push(usage))
    );
    expect(billed[0]?.costMicros).toBeUndefined();
    expect(
      openrouterDefinition.pricing?.(
        billed[0] ?? { kind: "model", state: "finished" }
      )
    ).toBe(3000);
    expect(port.priceChecks().compared).toBe(0);
  });
});
