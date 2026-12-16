import { fixtureText } from "@tests/helpers/registered-text";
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
import { startFakeBedrock } from "@tests/helpers/fake-claude";
import type { FakeClaude } from "@tests/helpers/fake-claude";
import {
  bedrockAnthropicAuDefinition,
  bedrockAnthropicDefinition,
  bedrockAnthropicEuDefinition,
  bedrockAnthropicUkDefinition,
} from "../definition";
import { euOffering } from "../offerings";
import { guardedFetch } from "../wire";
import { testQuestion } from "@tests/helpers/questions";

let fake: FakeClaude;
let now = Date.parse("2026-11-10T12:00:00Z");

beforeAll(async () => {
  fake = await startFakeBedrock();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.script({ kind: "text", text: "hi" });
  fake.setRetention({ mode: "none" });
  now = Date.parse("2026-11-10T12:00:00Z");
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await fake.close();
});

const sonnet = "eu.anthropic.claude-sonnet-5-5";

const chat: LlmRouteSpec = {
  model: sonnet,
  reasoning: "none",
  verbosity: "low",
  toolChoice: "none",
  contextWindowTokens: 1_000_000,
  budgetMs: 3000,
  firstOutputMs: 1000,
};
const tools: LlmRouteSpec = {
  model: "eu.anthropic.claude-opus-5-5",
  reasoning: "low",
  contextWindowTokens: 1_000_000,
  budgetMs: 3000,
  firstOutputMs: 1000,
};

type Routes = Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>>;

function deps(region: string, routes: Routes = {}): AdapterDepsWithPrompts {
  const known: Routes = { reply: chat, coordinator: tools, ...routes };
  return {
    env: {
      AWS_ACCESS_KEY_ID: "AKIATESTTESTTEST",
      AWS_SECRET_ACCESS_KEY: "secret-that-never-leaves",
      AWS_REGION: region,
    },
    fetch: fake.fetch,
    now: () => now,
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

async function drive(
  port: ReturnType<typeof bedrockAnthropicEuDefinition.create>,
  extra: {
    readonly observe?: (observation: ModelObservation) => void;
    readonly call?: object;
    readonly route?: LlmRoute;
  } = {}
) {
  const binding = await port.runtimeModel(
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

const euPort = (routes: Routes = {}) =>
  bedrockAnthropicEuDefinition.create(deps("eu-central-1", routes));

describe("what a call to Bedrock puts on the wire", () => {
  it("goes to the Region's runtime endpoint, for the id the route names", async () => {
    expect(await drive(euPort())).toBe("hi");
    const [request] = fake.modelRequests();
    expect(request?.host).toBe("bedrock-runtime.eu-central-1.amazonaws.com");
    expect(request?.path).toBe(`/model/${sonnet}/invoke-with-response-stream`);
    expect(request?.body.anthropic_version).toBe("bedrock-2023-05-31");
    expect(request?.body.model).toBeUndefined();
  });

  it.each([
    [
      "the bare Opus id in London",
      bedrockAnthropicUkDefinition,
      "eu-west-2",
      "anthropic.claude-opus-5-5",
    ],
    [
      "the au. profile from Sydney",
      bedrockAnthropicAuDefinition,
      "ap-southeast-2",
      "au.anthropic.claude-sonnet-5-5",
    ],
    [
      "the au. profile from Melbourne",
      bedrockAnthropicAuDefinition,
      "ap-southeast-4",
      "au.anthropic.claude-haiku-5-5",
    ],
    [
      "the eu. profile from Paris",
      bedrockAnthropicEuDefinition,
      "eu-west-3",
      "eu.anthropic.claude-opus-5-5",
    ],
  ])("sends %s", async (_name, definition, region, model) => {
    await drive(
      definition.create(
        deps(region, { reply: { ...chat, model, fallbacks: [] } })
      )
    );
    const [request] = fake.modelRequests();
    expect(request?.host).toBe(`bedrock-runtime.${region}.amazonaws.com`);
    expect(request?.path).toBe(`/model/${model}/invoke-with-response-stream`);
  });

  it("signs for the Region and the service, and never sends the secret", async () => {
    await drive(euPort());
    for (const request of fake.requests) {
      expect(request.headers.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIATESTTESTTEST\/\d{8}\/eu-central-1\/bedrock\/aws4_request/u
      );
      expect(JSON.stringify(request)).not.toContain("secret-that-never-leaves");
    }
  });

  // Each of these would otherwise redirect the call, or change who it is signed as.
  it("reads nothing from the ambient environment", async () => {
    vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "ambient-bearer");
    vi.stubEnv("AWS_ENDPOINT_URL_BEDROCK_RUNTIME", "https://evil.example");
    vi.stubEnv("AWS_ENDPOINT_URL", "https://evil.example");
    vi.stubEnv("AWS_SESSION_TOKEN", "ambient-session");
    await drive(euPort());
    const [request] = fake.modelRequests();
    expect(request?.host).toBe("bedrock-runtime.eu-central-1.amazonaws.com");
    expect(request?.headers.authorization).toContain("AWS4-HMAC-SHA256");
    expect(request?.headers["x-amz-security-token"]).toBeUndefined();
  });

  it("keeps a framework's identity out of the request", async () => {
    await drive(euPort(), {
      call: {
        headers: { "x-user": "someone" },
        providerOptions: {
          anthropic: {
            metadata: { userId: "someone" },
            disableParallelToolUse: true,
          },
        },
      },
    });
    const [request] = fake.modelRequests();
    expect(request?.body.metadata).toBeUndefined();
    expect(request?.headers["x-user"]).toBeUndefined();
    expect(JSON.stringify(request?.body)).not.toContain("someone");
  });

  it("states the context window, because capability tables cannot be trusted", async () => {
    const binding = await euPort().runtimeModel({ route: "reply" }, ctl());
    expect(binding.modelContextWindowTokens).toBe(1_000_000);
    expect(binding.model.provider).toBe("bedrock.anthropic.messages");
  });

  it("creates a model with no network and no credentials read", () => {
    const fetchSpy = vi.fn<typeof fetch>();
    bedrockAnthropicEuDefinition.create({
      ...deps("eu-central-1"),
      env: {},
      fetch: fetchSpy,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

function wireGuard() {
  const egress = vi.fn<typeof fetch>(() => Promise.resolve(new Response("{}")));
  const retentionVerified = vi.fn<() => Promise<void>>(() => Promise.resolve());
  return {
    egress,
    retentionVerified,
    send: guardedFetch({
      region: "eu-central-1",
      offering: euOffering,
      retentionVerified,
      egress,
    }),
  };
}

describe("the wire guard, on what the port should already have stopped", () => {
  const request =
    "https://bedrock-runtime.eu-central-1.amazonaws.com/model/eu.anthropic.claude-sonnet-5-5/invoke";

  it("lets a compliant request through, once retention has been read", async () => {
    const { egress, retentionVerified, send } = wireGuard();
    await send(request, { method: "POST", body: "{}" });
    expect(retentionVerified).toHaveBeenCalledOnce();
    expect(egress).toHaveBeenCalledOnce();
  });

  it("refuses a caller's identity, before retention or any network", async () => {
    const { egress, retentionVerified, send } = wireGuard();
    await expect(
      send(request, {
        method: "POST",
        body: JSON.stringify({ metadata: { user_id: "someone" } }),
      })
    ).rejects.toMatchObject({ code: "bedrock.identity_field" });
    expect(retentionVerified).not.toHaveBeenCalled();
    expect(egress).not.toHaveBeenCalled();
  });

  it("refuses a body it cannot read", async () => {
    const { egress, send } = wireGuard();
    await expect(
      send(request, { method: "POST", body: "not json" })
    ).rejects.toMatchObject({ code: "bedrock.unreadable_request" });
    expect(egress).not.toHaveBeenCalled();
  });

  describe("signed bytes, sent only as they were checked (decisions ORA11, LA1)", () => {
    it("sends an ordinary body untouched, so its signature still holds", async () => {
      const { egress, send } = wireGuard();
      const body = JSON.stringify({
        anthropic_version: "bedrock-2023-05-31",
        messages: [{ role: "user", content: "hi" }],
      });
      await send(request, { method: "POST", body });
      expect(egress.mock.calls[0]?.[1]?.body).toBe(body);
    });

    it.each([
      [
        "an identity given twice, whose last word is none",
        '{"metadata":{"user_id":"someone"},"metadata":null}',
      ],
      [
        "a field named __proto__ at the top",
        '{"__proto__":{"metadata":{"user_id":"someone"}}}',
      ],
      [
        "a field named __proto__ inside a message",
        '{"messages":[{"role":"user","__proto__":{"content":"x"}}]}',
      ],
      ["a body written out by hand", '{ "messages": [] }'],
    ])("refuses %s, before retention or any network", async (_name, body) => {
      const { egress, retentionVerified, send } = wireGuard();
      await expect(
        send(request, { method: "POST", body })
      ).rejects.toMatchObject({ code: "bedrock.unreadable_request" });
      expect(retentionVerified).not.toHaveBeenCalled();
      expect(egress).not.toHaveBeenCalled();
    });
  });
});

describe("the account's retention mode", () => {
  // Bedrock's mode is a setting on the account, so nothing on a request could carry it.
  it("is read from the control plane before any of a person's words go out", async () => {
    await drive(euPort());
    expect(fake.requests.map((request) => request.path)).toEqual([
      "/data-retention",
      `/model/${sonnet}/invoke-with-response-stream`,
    ]);
    const [check] = fake.requests;
    expect(check?.method).toBe("GET");
    expect(check?.host).toBe("bedrock.eu-central-1.amazonaws.com");
  });

  it.each([
    ["default", "bedrock.retention_not_none"],
    ["inherit", "bedrock.retention_not_none"],
    ["aws_review", "bedrock.retention_not_none"],
  ])("refuses to send anything under mode %s", async (mode, reason) => {
    fake.setRetention({ mode });
    await expect(drive(euPort())).rejects.toMatchObject({ reason });
    expect(fake.modelRequests()).toEqual([]);
  });

  it("refuses when it cannot find out", async () => {
    fake.setRetention({ status: 403 });
    await expect(drive(euPort())).rejects.toMatchObject({
      reason: "bedrock.retention_unverified",
      retryable: true,
    });
    expect(fake.modelRequests()).toEqual([]);
  });

  it("does not ask again on every call, and does ask again soon", async () => {
    const port = euPort();
    await drive(port);
    await drive(port);
    const checks = () =>
      fake.requests.filter((request) => request.path === "/data-retention");
    expect(checks()).toHaveLength(1);
    now += 5 * 60 * 1000;
    await drive(port);
    expect(checks()).toHaveLength(2);
  });

  it("notices a mode that has changed since", async () => {
    const port = euPort();
    await drive(port);
    fake.setRetention({ mode: "default" });
    now += 5 * 60 * 1000;
    await expect(drive(port)).rejects.toMatchObject({
      reason: "bedrock.retention_not_none",
    });
  });

  it("asks after a failure, rather than remembering it", async () => {
    const port = euPort();
    fake.setRetention({ status: 500 });
    await expect(drive(port)).rejects.toBeDefined();
    fake.setRetention({ mode: "none" });
    expect(await drive(port)).toBe("hi");
  });
});

describe("what each declaration can speak for", () => {
  // Exploit: the same id means a different promise depending on where it is sent from.
  it.each([
    ["London", bedrockAnthropicEuDefinition, "eu-west-2"],
    ["Zurich", bedrockAnthropicEuDefinition, "eu-central-2"],
    ["Virginia", bedrockAnthropicEuDefinition, "us-east-1"],
    ["Frankfurt", bedrockAnthropicUkDefinition, "eu-central-1"],
    ["Singapore", bedrockAnthropicAuDefinition, "ap-southeast-1"],
  ])("will not run from %s", (_name, definition, region) => {
    expect(
      definition.availability({
        AWS_ACCESS_KEY_ID: "a",
        AWS_SECRET_ACCESS_KEY: "b",
        AWS_REGION: region,
      })
    ).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["AWS_REGION"],
    });
  });

  it("refuses at the port too, should anything get past availability", async () => {
    await expect(
      drive(
        bedrockAnthropicEuDefinition.create(
          deps("eu-west-2", { reply: { ...chat, fallbacks: [] } })
        )
      )
    ).rejects.toMatchObject({ code: "bedrock.region_outside_offering" });
    expect(fake.requests).toEqual([]);
  });

  it("names every variable it is missing", () => {
    expect(bedrockAnthropicUkDefinition.availability({})).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
    });
  });

  // Exploit: a config edit must not carry anyone past what the declaration claims.
  it.each([
    [
      "the eu. profile in London, which leaves the UK",
      bedrockAnthropicUkDefinition,
      "eu-west-2",
      "eu.anthropic.claude-opus-5-5",
    ],
    [
      "a bare Sonnet in London, which has no cell there",
      bedrockAnthropicUkDefinition,
      "eu-west-2",
      "anthropic.claude-sonnet-5-5",
    ],
    [
      "a global profile from Australia",
      bedrockAnthropicAuDefinition,
      "ap-southeast-2",
      "global.anthropic.claude-sonnet-5-5",
    ],
    [
      "the us. profile from the EU",
      bedrockAnthropicEuDefinition,
      "eu-central-1",
      "us.anthropic.claude-sonnet-5-5",
    ],
    [
      "a bare id from the EU",
      bedrockAnthropicEuDefinition,
      "eu-central-1",
      "anthropic.claude-sonnet-5-5",
    ],
  ])(
    "refuses %s before any network",
    async (_name, definition, region, model) => {
      await expect(
        drive(
          definition.create(
            deps(region, { reply: { ...chat, model, fallbacks: [] } })
          )
        )
      ).rejects.toMatchObject({ reason: "bedrock.model_outside_offering" });
      expect(fake.requests).toEqual([]);
      expect(definition.checkRoute?.({ model })).toContainEqual(
        expect.objectContaining({ kind: "refused", modelId: model })
      );
    }
  );

  it("claims only what each boundary documents", () => {
    expect(bedrockAnthropicEuDefinition.handling.processing).toMatchObject({
      geo: "EU",
      scope: "bloc",
      enforcement: "endpoint-bound",
    });
    expect(bedrockAnthropicUkDefinition.handling.processing).toMatchObject({
      geo: "country:GB",
      scope: "country",
      enforcement: "endpoint-bound",
    });
    expect(bedrockAnthropicAuDefinition.handling.processing).toMatchObject({
      geo: "country:AU",
      scope: "country",
      enforcement: "endpoint-bound",
    });
    expect(bedrockAnthropicDefinition.handling.processing).toMatchObject({
      geo: "GLOBAL",
      enforcement: "none",
    });
  });

  it.each([
    bedrockAnthropicDefinition,
    bedrockAnthropicEuDefinition,
    bedrockAnthropicUkDefinition,
    bedrockAnthropicAuDefinition,
  ])(
    "states zero retention is not active, since no contract exists",
    (definition) => {
      expect(definition.handling.retention.zdr.activeForUs).toBe(false);
      expect(definition.handling.dpa.signed).toBe(false);
      expect(definition.handling.requiredAttestations[0]?.id).toBe(
        "bedrock-invocation-logging"
      );
    }
  );

  it("needs the market to accept the flagged image carve-out before it takes images", () => {
    const { features } = bedrockAnthropicEuDefinition.handling;
    expect(features.vision?.namedExceptions?.[0]?.id).toBe("abuse-carveout");
  });
});

function seen() {
  const observations: ModelObservation[] = [];
  return {
    observations,
    observe: (observation: ModelObservation) => {
      observations.push(observation);
    },
  };
}

function degradedOf(observations: readonly ModelObservation[]) {
  return observations.flatMap((observation) =>
    observation.type === "tier_degraded"
      ? [`${observation.setting}:${observation.asked}->${observation.sent}`]
      : []
  );
}

describe("what a route asks for and Claude cannot do", () => {
  it("turns thinking off on Haiku, and says nothing about reasoning", async () => {
    const { observations, observe } = seen();
    await drive(
      euPort({
        reply: { ...chat, model: "eu.anthropic.claude-haiku-5-5" },
      }),
      { observe }
    );
    expect(fake.modelRequests()[0]?.body).toMatchObject({
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
    });
    expect(degradedOf(observations)).toEqual(["verbosity:low->not sent"]);
  });

  // Turning thinking off is a 400 on Sonnet, and its lowest setting is not the same as none.
  it("uses Sonnet's lowest setting, and says that is not reasoning none", async () => {
    const { observations, observe } = seen();
    await drive(euPort(), { observe });
    expect(fake.modelRequests()[0]?.body).toMatchObject({
      thinking: { type: "between_tools" },
      output_config: { effort: "low" },
    });
    expect(degradedOf(observations)).toEqual([
      "reasoning:none->between_tools",
      "verbosity:low->not sent",
    ]);
  });

  // Thinking cannot be turned off on this model, and nothing may hide that.
  it("cannot honour reasoning none on Opus, and says so on the call", async () => {
    const { observations, observe } = seen();
    await drive(
      euPort({ reply: { ...chat, model: "eu.anthropic.claude-opus-5-5" } }),
      { observe }
    );
    const body = fake.modelRequests()[0]?.body;
    expect(body?.output_config).toEqual({ effort: "low" });
    expect(body?.thinking).toEqual({ type: "adaptive" });
    expect(JSON.stringify(body)).not.toContain('"disabled"');
    expect(degradedOf(observations)).toEqual([
      "reasoning:none->low",
      "verbosity:low->not sent",
    ]);
  });

  it("says so on the binding before any call is made", async () => {
    const binding = await euPort({
      reply: { ...chat, model: "eu.anthropic.claude-opus-5-5" },
    }).runtimeModel({ route: "reply" }, ctl());
    expect(binding.degraded).toEqual([
      { setting: "reasoning", asked: "none", sent: "low" },
      { setting: "verbosity", asked: "low", sent: "not sent" },
    ]);
    expect(fake.requests).toEqual([]);
  });

  it("says so to the doctor, for each model it might run", () => {
    expect(
      bedrockAnthropicEuDefinition.checkRoute?.({
        model: "eu.anthropic.claude-opus-5-5",
        fallbacks: ["eu.anthropic.claude-haiku-5-5"],
        reasoning: "none",
        serviceTier: "fast",
      })
    ).toEqual([
      {
        kind: "degraded",
        modelId: "eu.anthropic.claude-opus-5-5",
        setting: "reasoning",
        asked: "none",
        sent: "low",
      },
      {
        kind: "degraded",
        modelId: "eu.anthropic.claude-opus-5-5",
        setting: "serviceTier",
        asked: "fast",
        sent: "standard",
      },
      {
        kind: "degraded",
        modelId: "eu.anthropic.claude-haiku-5-5",
        setting: "serviceTier",
        asked: "fast",
        sent: "standard",
      },
    ]);
  });

  it("runs adaptive thinking at the route's effort, with no summary", async () => {
    await drive(euPort(), { route: "coordinator" });
    const body = fake.modelRequests()[0]?.body;
    expect(body?.thinking).toEqual({ type: "adaptive" });
    expect(body?.output_config).toEqual({ effort: "low" });
  });

  it("turns a forced tool into a free choice where the model rejects it, and says so", async () => {
    const { observations, observe } = seen();
    await drive(euPort(), {
      route: "coordinator",
      observe,
      call: {
        tools: [
          {
            type: "function",
            name: "lookup",
            description: "Look something up.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        toolChoice: { type: "required" },
      },
    });
    const body = fake.modelRequests()[0]?.body;
    expect(body?.tool_choice).toEqual({ type: "auto" });
    expect(degradedOf(observations)).toEqual(["toolChoice:required->auto"]);
  });

  it("keeps tools off on a tools-off route", async () => {
    await drive(euPort(), {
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
    });
    expect(fake.modelRequests()[0]?.body.tool_choice).toEqual({ type: "none" });
  });
});

describe("the route's behaviour, on this vendor", () => {
  it("reads past thinking to the answer", async () => {
    fake.script({ kind: "text", text: "the answer", thinking: true });
    expect(await drive(euPort())).toBe("the answer");
  });

  it("re-runs with tools on when the model asks for them, and hides the sentinel", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "from the tools route" }
    );
    expect(await drive(euPort())).toBe("from the tools route");
    const models = fake.modelRequests();
    expect(models[1]?.path).toBe(
      "/model/eu.anthropic.claude-opus-5-5/invoke-with-response-stream"
    );
    expect(JSON.stringify(models[1]?.body)).toContain(
      "Tools are available for this request after all"
    );
  });

  it("retries a throttled call once, on our budget", async () => {
    fake.script(
      { kind: "http", status: 429 },
      { kind: "text", text: "second go" }
    );
    expect(await drive(euPort())).toBe("second go");
    expect(fake.modelRequests()).toHaveLength(2);
  });

  it("treats an exception frame in the stream as a failure, not a reply", async () => {
    fake.script(
      { kind: "overloaded_in_stream" },
      { kind: "text", text: "second go" }
    );
    expect(await drive(euPort())).toBe("second go");
  });

  it("gives up honestly on a refusal with no text, and asks nobody else", async () => {
    fake.script({ kind: "refusal" });
    await expect(drive(euPort())).rejects.toMatchObject({
      reason: "refused",
      retryable: false,
    });
    expect(fake.modelRequests()).toHaveLength(1);
  });

  it("says a reply was cut off, so the last guard can tell the person", async () => {
    fake.script({ kind: "cut_off", text: "half a tho" });
    expect(await drive(euPort())).toContain("[[cut]]");
  });

  it("gives up on an auth failure with the error the gate can move past", async () => {
    fake.script({ kind: "http", status: 403 });
    await expect(drive(euPort())).rejects.toMatchObject({
      reason: "auth",
      retryable: true,
    });
    expect(fake.modelRequests()).toHaveLength(1);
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
  const triage: LlmRouteSpec = {
    model: "eu.anthropic.claude-haiku-5-5",
    reasoning: "none",
  };

  it("asks for the schema through output_config, never a forced tool", async () => {
    fake.script({
      kind: "text",
      text: '{"route":"work","react":false}',
      thinking: true,
    });
    const result = await euPort({ triage }).decide(request, ctl());
    expect(result.answers).toEqual([
      { id: "route", value: "work" },
      { id: "react", value: false },
    ]);
    const [sent] = fake.modelRequests();
    expect(sent?.path).toBe("/model/eu.anthropic.claude-haiku-5-5/invoke");
    const body = sent?.body;
    expect(body?.tool_choice).toBeUndefined();
    expect(body?.tools).toBeUndefined();
    expect(body?.max_tokens).toBe(2048);
    expect(body).toMatchObject({
      thinking: { type: "disabled" },
      output_config: { format: { type: "json_schema" } },
    });
    expect(JSON.stringify(body?.output_config)).toContain(
      '"enum":["chat","work"]'
    );
  });
});

describe("complete", () => {
  it("returns text and usage", async () => {
    const result = await euPort().complete(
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
      text: "hi",
      finishReason: "stop",
      usage: { inputTokens: 16, cachedInputTokens: 4, outputTokens: 3 },
    });
    const [sent] = fake.modelRequests();
    expect(sent?.path).toBe(`/model/${sonnet}/invoke`);
    expect(JSON.stringify(sent?.body.system)).toContain("Be brief.");
  });
});
