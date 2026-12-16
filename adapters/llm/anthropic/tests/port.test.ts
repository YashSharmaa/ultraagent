import {
  afterAll,
  afterEach,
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
import type { AdapterDepsWithPrompts, Ctl } from "@core/ports/common";
import { workSentinel } from "@core/ports/llm";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { startFakeAnthropic } from "@tests/helpers/fake-claude";
import type { FakeClaude } from "@tests/helpers/fake-claude";
import { anthropicDefinition } from "../definition";
import { guardedFetch } from "../wire";
import { testQuestion } from "@tests/helpers/questions";

let fake: FakeClaude;

beforeAll(async () => {
  fake = await startFakeAnthropic();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.script({ kind: "text", text: "hi", inferenceGeo: "us" });
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await fake.close();
});

const chat: LlmRouteSpec = {
  model: "claude-sonnet-5-5",
  reasoning: "none",
  verbosity: "low",
  toolChoice: "none",
  contextWindowTokens: 1_000_000,
  budgetMs: 3000,
  firstOutputMs: 1000,
};
const tools: LlmRouteSpec = {
  model: "claude-opus-5-5",
  reasoning: "low",
  contextWindowTokens: 1_000_000,
  budgetMs: 3000,
  firstOutputMs: 1000,
};

type Routes = Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>>;

function deps(routes: Routes = {}): AdapterDepsWithPrompts {
  const known: Routes = { reply: chat, coordinator: tools, ...routes };
  return {
    env: { ANTHROPIC_API_KEY: "test-anthropic-key" },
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
  return { market: "us", signal: new AbortController().signal };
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

async function drive(
  routes: Routes = {},
  extra: {
    readonly observe?: (observation: ModelObservation) => void;
    readonly call?: object;
    readonly route?: LlmRoute;
  } = {}
) {
  const binding = await anthropicDefinition
    .create(deps(routes))
    .runtimeModel(
      { route: extra.route ?? "reply", observe: extra.observe },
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

describe("what a call to Anthropic puts on the wire", () => {
  it("posts to Messages with its key, and the geography its declaration rests on", async () => {
    expect(await drive()).toBe("hi");
    const [request] = fake.requests;
    expect(request?.host).toBe("api.anthropic.com");
    expect(request?.path).toBe("/v1/messages");
    expect(request?.headers["x-api-key"]).toBe("test-anthropic-key");
    expect(request?.headers["anthropic-version"]).toBeDefined();
    expect(request?.body).toMatchObject({
      model: "claude-sonnet-5-5",
      stream: true,
      inference_geo: "us",
      thinking: { type: "between_tools" },
      output_config: { effort: "low" },
    });
  });

  it("reads nothing from the ambient environment", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://evil.example");
    await drive();
    expect(fake.requests[0]?.host).toBe("api.anthropic.com");
  });

  // Eve adds metadata.userId for a provider of this name, for each authenticated caller.
  it("keeps the framework's identity out of the request", async () => {
    await drive(
      {},
      {
        call: {
          headers: { "x-user": "someone" },
          providerOptions: {
            anthropic: {
              metadata: { userId: "someone" },
              mcpServers: [
                { type: "url", name: "x", url: "https://x.example" },
              ],
              fallbacks: "default",
              inferenceGeo: "global",
            },
          },
        },
      }
    );
    const [request] = fake.requests;
    expect(request?.body.metadata).toBeUndefined();
    expect(request?.body.mcp_servers).toBeUndefined();
    expect(request?.body.fallbacks).toBeUndefined();
    expect(request?.body.inference_geo).toBe("us");
    expect(JSON.stringify(request?.body)).not.toContain("someone");
  });

  it("states the context window, because capability tables cannot be trusted", async () => {
    const binding = await anthropicDefinition
      .create(deps())
      .runtimeModel({ route: "reply" }, ctl());
    expect(binding.modelContextWindowTokens).toBe(1_000_000);
    expect(binding.model.provider).toBe("anthropic.messages");
  });
});

function guard() {
  const egress = vi.fn<typeof fetch>(() => Promise.resolve(new Response("{}")));
  return { egress, send: guardedFetch(egress) };
}

/** What reached the network, as text, from the one call the guard let through. */
function sentBody(egress: ReturnType<typeof guard>["egress"]) {
  return z.string().parse(egress.mock.calls[0]?.[1]?.body);
}

describe("the wire guard", () => {
  const url = "https://api.anthropic.com/v1/messages";

  it("lets a compliant request through", async () => {
    const { egress, send } = guard();
    await send(url, {
      method: "POST",
      body: JSON.stringify({ model: "m", inference_geo: "us" }),
    });
    expect(egress).toHaveBeenCalledOnce();
  });

  it.each([
    ["no geography", { model: "m" }, "anthropic.inference_geo_missing"],
    [
      "global processing",
      { model: "m", inference_geo: "global" },
      "anthropic.inference_geo_missing",
    ],
    [
      "a user id",
      { model: "m", inference_geo: "us", metadata: { user_id: "x" } },
      "anthropic.identity_field",
    ],
  ])(
    "refuses a request with %s, before any network",
    async (_name, body, code) => {
      const { egress, send } = guard();
      await expect(
        send(url, { method: "POST", body: JSON.stringify(body) })
      ).rejects.toMatchObject({ code });
      expect(egress).not.toHaveBeenCalled();
    }
  );

  it("refuses any endpoint it does not use", async () => {
    const { egress, send } = guard();
    await expect(
      send("https://api.anthropic.com/v1/files", {
        method: "POST",
        body: JSON.stringify({ model: "m", inference_geo: "us" }),
      })
    ).rejects.toMatchObject({ code: "anthropic.unexpected_path" });
    expect(egress).not.toHaveBeenCalled();
  });

  describe("what it checked is what goes (decisions ORA11, LA1)", () => {
    it("sends an ordinary body byte for byte, as the SDK wrote it", async () => {
      const { egress, send } = guard();
      const body = JSON.stringify({
        model: "m",
        inference_geo: "us",
        messages: [{ role: "user", content: "hi" }],
      });
      await send(url, { method: "POST", body });
      expect(sentBody(egress)).toBe(body);
    });

    it("sends a geography or an identity given twice once, as checked", async () => {
      const { egress, send } = guard();
      // A parser that keeps the first of two would run this outside the US, with an id on it.
      await send(url, {
        method: "POST",
        body: '{"model":"m","inference_geo":"global","metadata":{"user_id":"someone"},"inference_geo":"us","metadata":null}',
      });
      const sent = sentBody(egress);
      expect(sent.match(/"inference_geo"/gu)).toHaveLength(1);
      expect(sent).not.toContain("global");
      expect(sent).not.toContain("someone");
      expect(JSON.parse(sent)).toEqual({
        model: "m",
        inference_geo: "us",
        metadata: null,
      });
    });

    it.each([
      [
        "at the top",
        '{"model":"m","inference_geo":"us","__proto__":{"metadata":{"user_id":"someone"}}}',
      ],
      [
        "inside a message",
        '{"model":"m","inference_geo":"us","messages":[{"role":"user","__proto__":{"content":"x"}}]}',
      ],
    ])(
      "refuses a field named __proto__ %s, which the check could not read",
      async (_where, body) => {
        const { egress, send } = guard();
        await expect(send(url, { method: "POST", body })).rejects.toMatchObject(
          { code: "anthropic.unreadable_request" }
        );
        expect(egress).not.toHaveBeenCalled();
      }
    );
  });
});

describe("reading back where a call ran", () => {
  // A held reply can still be discarded. That is the point of asking.
  it("discards a reply the vendor says ran somewhere else", async () => {
    fake.script({ kind: "text", text: "secret", inferenceGeo: "global" });
    await expect(drive()).rejects.toMatchObject({
      reason: "anthropic.inference_geo_mismatch",
    });
  });

  it("does the same for a call that did not stream", async () => {
    fake.script({ kind: "text", text: "secret", inferenceGeo: "global" });
    await expect(
      anthropicDefinition.create(deps()).complete(
        {
          route: "reply",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        },
        ctl()
      )
    ).rejects.toMatchObject({ reason: "anthropic.inference_geo_mismatch" });
  });

  it("accepts a reply that says nothing about it", async () => {
    fake.script({ kind: "text", text: "hi" });
    expect(await drive()).toBe("hi");
  });
});

describe("the declaration", () => {
  const { handling } = anthropicDefinition;

  it("claims the US, by a flag, and nothing outside it", () => {
    expect(handling.processing).toMatchObject({
      geo: "US",
      enforcement: "config-flag",
      verifiedBy: "response-field",
    });
    expect(handling.atRest.geo).toBe("US");
  });

  it("states zero retention is not active, since no contract exists", () => {
    expect(handling.retention.defaultContentDays).toBe(30);
    expect(handling.retention.zdr.activeForUs).toBe(false);
    expect(handling.dpa.signed).toBe(false);
  });

  it("rests its no-training claim on an account setting a person has to check", () => {
    expect(handling.requiredAttestations[0]).toMatchObject({
      id: "anthropic-org-data-sharing",
    });
  });

  it("names the missing variable", () => {
    expect(anthropicDefinition.availability({})).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["ANTHROPIC_API_KEY"],
    });
  });
});

/** What a call said it sent instead of what its route asked for. */
function degradations(seen: readonly ModelObservation[]) {
  return seen.flatMap((observation) =>
    observation.type === "tier_degraded"
      ? [`${observation.setting}:${observation.asked}->${observation.sent}`]
      : []
  );
}

describe("what a route asks for and Claude cannot do", () => {
  it("reports it on the call", async () => {
    const seen: ModelObservation[] = [];
    await drive(
      { reply: { ...chat, model: "claude-opus-5-5", serviceTier: "flex" } },
      {
        observe: (observation) => {
          seen.push(observation);
        },
      }
    );
    expect(degradations(seen)).toEqual([
      "reasoning:none->low",
      "verbosity:low->not sent",
      "serviceTier:flex->standard",
    ]);
    expect(fake.requests[0]?.body.service_tier).toBeUndefined();
    expect(fake.requests[0]?.body.speed).toBeUndefined();
  });

  // Fast mode is the Claude API's, on Opus 5.5 and Opus 5 only, at twice the price (EQ61).
  it.each(["claude-opus-5-5", "claude-opus-5"])(
    "sends fast mode on %s where the route asks, with its beta",
    async (model) => {
      const seen: ModelObservation[] = [];
      await drive(
        { reply: { ...chat, model, serviceTier: "fast" } },
        { observe: (observation) => seen.push(observation) }
      );
      expect(fake.requests[0]?.body.speed).toBe("fast");
      expect(String(fake.requests[0]?.headers["anthropic-beta"])).toContain(
        "fast-mode-2026-02-01"
      );
      expect(degradations(seen)).not.toContain("serviceTier:fast->standard");
    }
  );

  it("keeps fast mode off a model that has none, and says so", async () => {
    const seen: ModelObservation[] = [];
    await drive(
      { reply: { ...chat, serviceTier: "fast" } },
      { observe: (observation) => seen.push(observation) }
    );
    expect(fake.requests[0]?.body.speed).toBeUndefined();
    expect(degradations(seen)).toContain("serviceTier:fast->standard");
  });

  it("turns thinking off on Opus 5 for a reply that asks for none, at low effort", async () => {
    const seen: ModelObservation[] = [];
    await drive(
      { reply: { ...chat, model: "claude-opus-5" } },
      { observe: (observation) => seen.push(observation) }
    );
    expect(fake.requests[0]?.body).toMatchObject({
      model: "claude-opus-5",
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
    });
    expect(degradations(seen)).toEqual(["verbosity:low->not sent"]);
  });
});

describe("the route's behaviour, on this vendor", () => {
  it("re-runs with tools on when the model asks for them, as an operator's message", async () => {
    fake.script(
      { kind: "text", text: workSentinel, inferenceGeo: "us" },
      { kind: "text", text: "from the tools route", inferenceGeo: "us" }
    );
    expect(await drive()).toBe("from the tools route");
    expect(fake.requests.map((request) => request.body.model)).toEqual([
      "claude-sonnet-5-5",
      "claude-opus-5-5",
    ]);
    expect(JSON.stringify(fake.requests[1]?.body)).toContain(
      "Tools are available for this request after all"
    );
  });

  it("retries an overloaded vendor once, on our budget", async () => {
    fake.script(
      { kind: "http", status: 529 },
      { kind: "text", text: "second go", inferenceGeo: "us" }
    );
    expect(await drive()).toBe("second go");
    expect(fake.requests).toHaveLength(2);
  });

  it("gives up honestly on a refusal with no text", async () => {
    fake.script({ kind: "refusal" });
    await expect(drive()).rejects.toMatchObject({
      reason: "refused",
      retryable: false,
    });
  });

  // A refusal part-way through is still a refusal: nothing half-written goes out, and it is not
  // shopped around to another vendor either (EQ61).
  it("throws away what came before a refusal, and gives up the same way", async () => {
    fake.script({ kind: "refusal", text: "Here is how you would" });
    await expect(drive()).rejects.toMatchObject({
      reason: "refused",
      retryable: false,
    });
    expect(fake.requests).toHaveLength(1);
  });

  it("does the same for a call that did not stream", async () => {
    fake.script({ kind: "refusal", text: "Here is how you would" });
    await expect(
      anthropicDefinition.create(deps()).complete(
        {
          route: "reply",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        },
        ctl()
      )
    ).rejects.toMatchObject({ reason: "refused", retryable: false });
  });
});

describe("decide", () => {
  it("goes through structured output on Messages, with the geography on it", async () => {
    fake.script({
      kind: "text",
      text: '{"q":true}',
      thinking: true,
      inferenceGeo: "us",
    });
    const result = await anthropicDefinition
      .create(
        deps({ triage: { model: "claude-haiku-5-5", reasoning: "none" } })
      )
      .decide(
        {
          route: "triage",
          input: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          questions: [
            testQuestion({ id: "q", kind: "predicate", prompt: "Is it?" }),
          ],
        },
        ctl()
      );
    expect(result.answers).toEqual([{ id: "q", value: true }]);
    const body = fake.requests[0]?.body;
    expect(body).toMatchObject({
      inference_geo: "us",
      max_tokens: 2048,
      thinking: { type: "disabled" },
      output_config: { format: { type: "json_schema" } },
    });
    expect(body?.tool_choice).toBeUndefined();
  });
});
