import { fixtureText } from "@tests/helpers/registered-text";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import type { LlmRoute, LlmRouteSpec } from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import { PortError, RequiredParamMissingError } from "@core/ports/common";
import type { AdapterDepsWithPrompts, Ctl } from "@core/ports/common";
import { LlmUnavailableError, workSentinel } from "@core/ports/llm";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import {
  azureOpenaiAuDefinition,
  azureOpenaiDefinition,
  azureOpenaiEuDefinition,
} from "../definition";
import { guardedFetch } from "../wire";
import { testQuestion } from "@tests/helpers/questions";

let fake: FakeOpenai;

beforeAll(async () => {
  fake = await startFakeOpenai();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.script({ kind: "text", text: "hi" });
});
afterAll(async () => {
  await fake.close();
});

const chat: LlmRouteSpec = {
  model: "gpt-6.1-terra",
  reasoning: "none",
  verbosity: "low",
  toolChoice: "none",
  contextWindowTokens: 1_050_000,
  fallbacks: ["gpt-6-luna"],
  budgetMs: 3000,
  firstOutputMs: 1000,
};

const tools: LlmRouteSpec = {
  model: "gpt-6.1-sol",
  reasoning: "low",
  contextWindowTokens: 1_050_000,
  budgetMs: 3000,
  firstOutputMs: 1000,
};

type Routes = Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>>;

function deps(routes: Routes = {}): AdapterDepsWithPrompts {
  const known: Routes = { reply: chat, coordinator: tools, ...routes };
  return {
    env: {
      AZURE_OPENAI_API_KEY: "test-azure-key",
      AZURE_OPENAI_ENDPOINT: "https://my-resource.openai.azure.com/",
    },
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
}

function ctl(): Ctl {
  return { market: "eu", signal: new AbortController().signal };
}

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

const prompt = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
const textDelta = z.looseObject({
  type: z.literal("text-delta"),
  delta: z.string(),
});

async function replyText(
  definition = azureOpenaiEuDefinition,
  routes: Routes = {},
  extra: {
    readonly observe?: (observation: ModelObservation) => void;
    readonly call?: object;
    readonly route?: LlmRoute;
    readonly promptCacheKey?: string;
  } = {}
) {
  const binding = await definition.create(deps(routes)).runtimeModel(
    {
      route: extra.route ?? "reply",
      observe: extra.observe,
      promptCacheKey: extra.promptCacheKey,
    },
    ctl()
  );
  const { stream } = await driven(binding.model).doStream({
    prompt,
    ...extra.call,
  });
  let text = "";
  for await (const part of stream) {
    const parsed = textDelta.safeParse(part);
    if (parsed.success) text += parsed.data.delta;
  }
  return text;
}

describe("what every call to Azure puts on the wire", () => {
  it("speaks the v1 Responses path on the configured resource, with its key", async () => {
    const hosts: string[] = [];
    const definition = azureOpenaiEuDefinition;
    const binding = await definition
      .create({
        ...deps(),
        fetch: (input, init) => {
          hosts.push(
            new URL(input instanceof Request ? input.url : input).host
          );
          return fake.fetch(input, init);
        },
      })
      .runtimeModel({ route: "reply" }, ctl());
    const { stream } = await driven(binding.model).doStream({ prompt });
    await stream.pipeTo(new WritableStream());

    expect(hosts).toEqual(["my-resource.openai.azure.com"]);
    const [request] = fake.requests;
    expect(request?.path).toBe("/openai/v1/responses?api-version=v1");
    expect(request?.headers["api-key"]).toBe("test-azure-key");
    expect(request?.headers.authorization).toBeUndefined();
  });

  it("carries store false, no reasoning summary, and the route's tier", async () => {
    await replyText(
      azureOpenaiEuDefinition,
      {},
      {
        promptCacheKey: "v1",
        call: {
          tools: [
            {
              type: "function",
              name: "lookup",
              description: "Look something up.",
              inputSchema: { type: "object", properties: {} },
            },
          ],
          toolChoice: { type: "auto" },
        },
      }
    );
    const body = fake.requests[0]?.body;
    expect(body).toMatchObject({
      model: "gpt-6.1-terra",
      store: false,
      stream: true,
      text: { verbosity: "low" },
      tool_choice: "none",
      prompt_cache_key: "v1",
    });
    expect(body?.reasoning).toEqual({ effort: "none" });
    expect(body?.service_tier).toBeUndefined();
  });

  it("carries the reasoning effort on a tools route with no summary", async () => {
    await replyText(azureOpenaiEuDefinition, {}, { route: "coordinator" });
    expect(fake.requests[0]?.body.reasoning).toEqual({ effort: "low" });
  });

  it("wins over what a caller passed, including an identity", async () => {
    await replyText(
      azureOpenaiEuDefinition,
      {},
      {
        call: {
          headers: { "x-user": "someone" },
          providerOptions: {
            azure: {
              store: true,
              safetyIdentifier: "someone",
              user: "someone",
              metadata: { email: "someone@example.invalid" },
              reasoningSummary: "detailed",
              parallelToolCalls: false,
            },
          },
        },
      }
    );
    const request = fake.requests[0];
    expect(request?.body.store).toBe(false);
    expect(request?.body.parallel_tool_calls).toBe(false);
    expect(request?.headers["x-user"]).toBeUndefined();
    expect(JSON.stringify(request?.body)).not.toContain("someone");
  });

  it("states the context window, because capability tables cannot be trusted", async () => {
    const binding = await azureOpenaiEuDefinition
      .create(deps())
      .runtimeModel({ route: "reply" }, ctl());
    expect(binding.modelContextWindowTokens).toBe(1_050_000);
    expect(binding.modelOptions).toMatchObject({
      providerOptions: { azure: { store: false, reasoningEffort: "none" } },
    });
    expect(binding.model.provider).toBe("azure.responses");
  });
});

/** What reached the network, as text, from the one call a guard let through. */
function sentBody(egress: {
  readonly mock: {
    readonly calls: readonly (readonly [unknown, RequestInit?])[];
  };
}) {
  return z.string().parse(egress.mock.calls[0]?.[1]?.body);
}

describe("the wire guard", () => {
  const handling = dataHandlingSchema.parse(azureOpenaiEuDefinition.handling);
  const url = "https://x.openai.azure.com/openai/v1/responses?api-version=v1";

  function guard() {
    const egress = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("{}"))
    );
    return {
      egress,
      send: guardedFetch(handling, egress, () => undefined),
    };
  }

  it("refuses a request without store false, before any network", async () => {
    const { egress, send } = guard();
    await expect(
      send(url, { method: "POST", body: JSON.stringify({ model: "m" }) })
    ).rejects.toBeInstanceOf(RequiredParamMissingError);
    expect(egress).not.toHaveBeenCalled();
  });

  it.each([
    ["a user id", { user: "someone" }, "azure.identity_field"],
    ["a safety id", { safety_identifier: "x" }, "azure.identity_field"],
    ["metadata", { metadata: { a: "b" } }, "azure.identity_field"],
    [
      "a reasoning summary",
      { reasoning: { summary: "detailed" } },
      "azure.reasoning_summary",
    ],
  ])("refuses a request carrying %s", async (_name, extra, code) => {
    const { egress, send } = guard();
    await expect(
      send(url, {
        method: "POST",
        body: JSON.stringify({ model: "m", store: false, ...extra }),
      })
    ).rejects.toMatchObject({ code });
    expect(egress).not.toHaveBeenCalled();
  });

  it("refuses any endpoint it does not use", async () => {
    const { egress, send } = guard();
    await expect(
      send("https://x.openai.azure.com/openai/v1/files", {
        method: "POST",
        body: JSON.stringify({ model: "m", store: false }),
      })
    ).rejects.toMatchObject({ code: "azure.unexpected_path" });
    expect(egress).not.toHaveBeenCalled();
  });

  describe("what it checked is what goes (decisions ORA11, LA1)", () => {
    /** Only "allowed" runs here, as an offering's list would say. */
    function listedGuard() {
      const egress = vi.fn<typeof fetch>(() =>
        Promise.resolve(new Response("{}"))
      );
      return {
        egress,
        send: guardedFetch(handling, egress, (modelId) =>
          modelId === "allowed" ? undefined : "not in this offering"
        ),
      };
    }

    it("sends an ordinary body byte for byte, as the SDK wrote it", async () => {
      const { egress, send } = listedGuard();
      const body = JSON.stringify({ model: "allowed", store: false });
      await send(url, { method: "POST", body });
      expect(sentBody(egress)).toBe(body);
    });

    it("sends a model or a store given twice once, as checked", async () => {
      const { egress, send } = listedGuard();
      // A parser that keeps the first of two would run a model outside the offering, and store it.
      await send(url, {
        method: "POST",
        body: '{"model":"elsewhere","store":true,"model":"allowed","store":false}',
      });
      const sent = sentBody(egress);
      expect(sent.match(/"model"/gu)).toHaveLength(1);
      expect(sent).not.toContain("elsewhere");
      expect(JSON.parse(sent)).toEqual({ model: "allowed", store: false });
    });

    it.each([
      [
        "at the top",
        '{"model":"allowed","store":false,"__proto__":{"user":"someone"}}',
      ],
      [
        "inside reasoning",
        '{"model":"allowed","store":false,"reasoning":{"__proto__":{"summary":"detailed"}}}',
      ],
    ])(
      "refuses a field named __proto__ %s, which the check could not read",
      async (_where, body) => {
        const { egress, send } = listedGuard();
        await expect(send(url, { method: "POST", body })).rejects.toMatchObject(
          { code: "azure.unreadable_request" }
        );
        expect(egress).not.toHaveBeenCalled();
      }
    );
  });
});

describe("what each declaration can speak for", () => {
  // Exploit: a config edit to a model with no regional deployment would run it globally.
  it.each([
    [azureOpenaiAuDefinition, "gpt-6.1-terra"],
    [azureOpenaiEuDefinition, "gpt-5.2"],
  ])("refuses a model with no such deployment", async (definition, model) => {
    const error = await replyText(definition, {
      reply: { ...chat, model, fallbacks: [] },
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(LlmUnavailableError);
    expect(error).toMatchObject({ reason: "azure.model_outside_offering" });
    expect(fake.requests).toEqual([]);
  });

  it("says so to the doctor too, for the model and its fallbacks", () => {
    expect(
      azureOpenaiAuDefinition.checkRoute?.({
        model: "gpt-5.6-sol",
        fallbacks: ["gpt-6-luna"],
      })
    ).toEqual([
      {
        kind: "refused",
        modelId: "gpt-6-luna",
        why: '"gpt-6-luna" has no deployment under "Regional in Australia East".',
      },
    ]);
  });

  it("lets the plain adapter run anything, because it promises no place", async () => {
    expect(
      await replyText(azureOpenaiDefinition, {
        reply: { ...chat, model: "gpt-anything", fallbacks: [] },
      })
    ).toBe("hi");
  });

  it("keeps Azure's EU claim below endpoint-bound, because the zone can change", () => {
    const { processing, atRest } = azureOpenaiEuDefinition.handling;
    expect(processing).toMatchObject({
      geo: "EEA+CH",
      enforcement: "config-flag",
    });
    expect(atRest.enforcement).toBe("config-flag");
    expect(azureOpenaiEuDefinition.handling.requiredAttestations[0]?.id).toBe(
      "azure-eu-data-zone"
    );
  });

  it("keeps Australia ineligible until a real deployment is confirmed", () => {
    expect(
      azureOpenaiAuDefinition.handling.requiredAttestations[0]
    ).toMatchObject({ id: "azure-au-regional", expected: "Confirmed" });
    expect(
      azureOpenaiAuDefinition.handling.requiredAttestations[0]?.check
    ).toContain("one real call has succeeded");
  });

  it.each([
    azureOpenaiDefinition,
    azureOpenaiEuDefinition,
    azureOpenaiAuDefinition,
  ])(
    "states zero retention is not active, since no contract exists",
    (definition) => {
      expect(definition.handling.retention.zdr.activeForUs).toBe(false);
      expect(definition.handling.dpa.signed).toBe(false);
      expect(definition.handling.retention.zdr.requiredParams).toEqual({
        store: false,
      });
    }
  );
});

describe("availability", () => {
  it("names each missing variable", () => {
    expect(azureOpenaiEuDefinition.availability({})).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"],
    });
  });

  // Exploit: a typo here would send a person's words to whatever the variable names.
  it.each([
    "https://example.com",
    "http://x.openai.azure.com",
    "not a url",
    "https://x.openai.azure.com.example.com",
  ])("will not run on the endpoint %s", (endpoint) => {
    expect(
      azureOpenaiEuDefinition.availability({
        AZURE_OPENAI_API_KEY: "k",
        AZURE_OPENAI_ENDPOINT: endpoint,
      })
    ).toMatchObject({
      available: false,
      missingEnv: ["AZURE_OPENAI_ENDPOINT"],
    });
  });

  it.each([
    "https://x.openai.azure.com",
    "https://x.openai.azure.com/",
    "https://x.cognitiveservices.azure.com",
    "https://x.services.ai.azure.com",
  ])("runs on %s", (endpoint) => {
    expect(
      azureOpenaiEuDefinition.availability({
        AZURE_OPENAI_API_KEY: "k",
        AZURE_OPENAI_ENDPOINT: endpoint,
      })
    ).toEqual({ available: true });
  });
});

describe("what the route asks for and Azure cannot do", () => {
  const fast: LlmRouteSpec = { ...chat, serviceTier: "fast" };

  it("runs a faster tier on the standard one, and reports it", async () => {
    const seen: ModelObservation[] = [];
    await replyText(
      azureOpenaiEuDefinition,
      { reply: fast },
      {
        observe: (observation) => {
          seen.push(observation);
        },
      }
    );
    expect(fake.requests[0]?.body.service_tier).toBeUndefined();
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "tier_degraded",
        modelId: "gpt-6.1-terra",
        setting: "serviceTier",
        asked: "fast",
        sent: "standard",
      })
    );
  });

  it("says so on the binding before any call is made", async () => {
    const binding = await azureOpenaiEuDefinition
      .create(deps({ reply: fast }))
      .runtimeModel({ route: "reply" }, ctl());
    expect(binding.degraded).toEqual([
      { setting: "serviceTier", asked: "fast", sent: "standard" },
    ]);
    expect(fake.requests).toEqual([]);
  });

  it("says so to the doctor", () => {
    expect(azureOpenaiEuDefinition.checkRoute?.(fast)).toEqual([
      {
        kind: "degraded",
        modelId: "gpt-6.1-terra",
        setting: "serviceTier",
        asked: "fast",
        sent: "standard",
      },
    ]);
  });

  it("reports nothing when a route asks for what it can do", async () => {
    const seen: ModelObservation[] = [];
    await replyText(
      azureOpenaiEuDefinition,
      {},
      {
        observe: (observation) => {
          seen.push(observation);
        },
      }
    );
    expect(seen.map((observation) => observation.type)).not.toContain(
      "tier_degraded"
    );
  });
});

describe("the route's behaviour, on this vendor", () => {
  it("re-runs with tools on when the model asks for them, and hides the sentinel", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "from the tools route" }
    );
    expect(await replyText()).toBe("from the tools route");
    expect(fake.requests.map((request) => request.body.model)).toEqual([
      "gpt-6.1-terra",
      "gpt-6.1-sol",
    ]);
  });

  it("moves to the route's next model when a deployment does not exist", async () => {
    fake.script(
      { kind: "http", status: 404 },
      { kind: "text", text: "from the fallback" }
    );
    expect(await replyText()).toBe("from the fallback");
    expect(fake.requests.map((request) => request.body.model)).toEqual([
      "gpt-6.1-terra",
      "gpt-6-luna",
    ]);
  });

  it("gives up honestly on a refusal with no text", async () => {
    fake.script({ kind: "refusal", refusal: "no" });
    await expect(replyText()).rejects.toMatchObject({ reason: "refused" });
    expect(fake.requests).toHaveLength(1);
  });

  it("gives up on an auth failure at once, with the error the gate can move past", async () => {
    fake.script({ kind: "http", status: 401 });
    const error = await replyText().catch((cause: unknown) => cause);
    expect(error).toMatchObject({ reason: "auth", retryable: true });
    expect(fake.requests).toHaveLength(1);
  });
});

describe("decide, through structured output", () => {
  const request = {
    route: "triage",
    input: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    questions: [
      testQuestion({
        id: "route",
        kind: "choice",
        prompt: "Which route?",
        options: [{ value: "chat" }, { value: "work" }],
      }),
      testQuestion({ id: "react", kind: "predicate", prompt: "React?" }),
    ],
  } as const;
  const triage: LlmRouteSpec = { model: "gpt-6-luna", reasoning: "none" };

  it("asks for the schema and reads the answer, with store false", async () => {
    fake.script({ kind: "text", text: '{"route":"work","react":false}' });
    const result = await azureOpenaiEuDefinition
      .create(deps({ triage }))
      .decide(request, ctl());
    expect(result.answers).toEqual([
      { id: "route", value: "work" },
      { id: "react", value: false },
    ]);
    const body = fake.requests[0]?.body;
    expect(fake.requests[0]?.path).toBe("/openai/v1/responses?api-version=v1");
    expect(body).toMatchObject({
      model: "gpt-6-luna",
      store: false,
      text: { format: { type: "json_schema", name: "decision" } },
    });
    expect(JSON.stringify(body?.text)).toContain('"enum":["chat","work"]');
  });

  it("drops an answer that is not one of the options", async () => {
    fake.script({ kind: "text", text: '{"route":"dance","react":true}' });
    const result = await azureOpenaiEuDefinition
      .create(deps({ triage }))
      .decide(request, ctl());
    expect(result.answers).toEqual([{ id: "react", value: true }]);
  });

  // The parser's own message quotes what the model wrote, which can quote a person.
  it("reports prose as a code, never the words", async () => {
    fake.script({ kind: "text", text: "my wife's surgery in Leeds" });
    const error = await azureOpenaiEuDefinition
      .create(deps({ triage }))
      .decide(request, ctl())
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PortError);
    expect(error).toMatchObject({ code: "llm.unreadable_decision" });
    expect(String(error)).not.toContain("surgery");
  });
});

describe("complete", () => {
  it("returns text, tool calls and usage, with store false", async () => {
    fake.script({ kind: "text", text: "fine" });
    const result = await azureOpenaiEuDefinition.create(deps()).complete(
      {
        route: "reply",
        messages: [
          {
            role: "system",
            content: [
              { type: "text", text: fixtureText("brief", "Be brief.") },
            ],
          },
          { role: "user", content: [{ type: "text", text: "hello" }] },
        ],
      },
      ctl()
    );
    expect(result).toMatchObject({
      text: "fine",
      toolCalls: [],
      finishReason: "stop",
    });
    expect(fake.requests[0]?.body.store).toBe(false);
  });
});
