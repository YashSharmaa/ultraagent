/**
 * The promise that vendors are swappable by config. Real config, real registry, real gate
 * and engine, and the real adapters speaking to fake vendor servers. Every switch here is
 * an edit to the control plane and nothing else, the way a person would make it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { CompositionOptions } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { everySignoff, readEverySignoff } from "@tests/helpers/compliance";
import { checkControlPlaneAtBoot, ControlPlaneBootError } from "@compose/boot";
import { resolveChain } from "@core/control-plane/chain";
import { jsonValueSchema } from "@core/control-plane/types";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { validateControlPlane } from "@core/control-plane/define";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import type {
  ControlPlane,
  DecisionRow,
  JsonValue,
} from "@core/control-plane/types";
import { deployedTriageQuestions } from "@core/control-plane/question-digest";
import { policyVersionOf } from "@core/control-plane/version";
import { EmptyChainError } from "@core/ports/common";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { startFakeBedrock } from "@tests/helpers/fake-claude";
import type { FakeClaude } from "@tests/helpers/fake-claude";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

let bedrock: FakeClaude;
let openai: FakeOpenai;
let azure: FakeOpenai;

beforeAll(async () => {
  [bedrock, openai, azure] = await Promise.all([
    startFakeBedrock(),
    startFakeOpenai(),
    startFakeOpenai(),
  ]);
});

beforeEach(() => {
  bedrock.requests.length = 0;
  openai.requests.length = 0;
  azure.requests.length = 0;
  bedrock.script({ kind: "text", text: "from bedrock" });
  openai.script({ kind: "text", text: "from openai" });
  azure.script({ kind: "text", text: "from azure" });
  bedrock.setRetention({ mode: "none" });
});

afterAll(async () => {
  await Promise.all([bedrock.close(), openai.close(), azure.close()]);
});

/** Each vendor's own hostnames, on its own fake, as a real deployment would reach them. */
const toVendors: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname.endsWith(".amazonaws.com")) return bedrock.fetch(input, init);
  if (hostname.endsWith(".azure.com")) return azure.fetch(input, init);
  if (hostname === "api.openai.com") return openai.fetch(input, init);
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

function env(region: string) {
  const values = new Map([
    ["OPENAI_API_KEY", "test-openai-key"],
    ["AZURE_OPENAI_API_KEY", "test-azure-key"],
    ["AZURE_OPENAI_ENDPOINT", "https://test-resource.openai.azure.com"],
    ["AWS_ACCESS_KEY_ID", "AKIATESTTESTTEST"],
    ["AWS_SECRET_ACCESS_KEY", "test-secret-never-on-the-wire"],
    ["AWS_REGION", region],
  ]);
  return (name: string) => values.get(name);
}

const checked = {
  checked: "Checked for this test",
  by: "The test",
  at: "2026-11-04",
};

/** What a person records after looking, in the same file. */
const attested: JsonValue = {
  "openai-org-data-sharing": { ...checked, value: "Disabled" },
  "bedrock-invocation-logging": { ...checked, value: "Disabled" },
  "azure-eu-data-zone": { ...checked, value: "Confirmed" },
  "azure-au-regional": { ...checked, value: "Confirmed" },
};

/** A market holding itself to what its own location means, as `eu` and `uk` already do. */
function strictPolicy(
  home: readonly string[],
  minEnforcement = "endpoint-bound"
): JsonValue {
  return {
    allowProcessingIn: [...home],
    allowAtRestIn: [...home],
    allowMetadataIn: [...home, "GLOBAL"],
    requireNoTraining: true,
    requireZdrFor: [],
    minEnforcement,
    namedExceptions: ["channel-platform", "public-web", "user-connector"],
  };
}

function edited(entries: Readonly<Record<string, JsonValue>>): ControlPlane {
  const tree = Object.entries(entries).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

function composed(plane: ControlPlane, options: Partial<CompositionOptions>) {
  const rows: DecisionRow[] = [];
  const composition = createComposition({
    file: plane,
    registry: adapterRegistry,
    production: true,
    now: () => now,
    fetch: toVendors,
    readSignoffs: readEverySignoff,
    readEnv: env("ap-southeast-2"),
    decisionSink: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
    ...options,
  });
  return { composition, rows };
}

function controlFor(market: string) {
  return { market, signal: new AbortController().signal };
}

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

const delta = z.looseObject({
  type: z.literal("text-delta"),
  delta: z.string(),
});

async function replyFrom(
  plane: ControlPlane,
  market: string,
  options: Partial<CompositionOptions> = {}
) {
  const built = composed(plane, options);
  const binding = await built.composition
    .stackFor(market)
    .llm.runtimeModel({ route: "reply" }, controlFor(market));
  const { stream } = await driven(binding.model).doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
  });
  let text = "";
  for await (const part of stream) {
    const parsed = delta.safeParse(part);
    if (parsed.success) text += parsed.data.delta;
  }
  await built.composition.flushDecisions();
  return { text, rows: built.rows };
}

function chainOf(plane: ControlPlane, market: string, region: string) {
  return resolveChain(
    {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: true,
      signoffs: everySignoff,
      envFor: (adapter) =>
        Object.fromEntries(
          [...adapter.requiredEnv, ...adapter.optionalEnv].map((name) => [
            name,
            env(region)(name),
          ])
        ),
    },
    market,
    "llm",
    { betaAllowlisted: true }
  );
}

const codesOf = (resolution: ReturnType<typeof chainOf>, adapter: string) =>
  resolution.denied
    .find((entry) => entry.adapter === adapter)
    ?.decision.reasons.map((reason) => reason.code) ?? [];

function requestedModel(request: { readonly path: string }) {
  const [, model] = /^\/model\/([^/]+)\//u.exec(request.path) ?? [];
  return model ? decodeURIComponent(model) : undefined;
}

/** A market with both OpenAI and the local vendor listed, so policy is what decides. */
function listedWithOpenai(market: string, stack: string, adapter: string) {
  const routes = jsonValueSchema.parse(
    controlPlane.stacks[stack]?.llm.routes[adapter]
  );
  const openaiRoutes = jsonValueSchema.parse(
    controlPlane.stacks["openai-direct"]?.llm.routes.openai
  );
  return {
    [`markets.${market}.status`]: "live",
    [`markets.${market}.stack`]: "openai-direct",
    [`markets.${market}.overrides.llm.adapters`]: ["openai", adapter],
    [`markets.${market}.overrides.llm.routes`]: {
      openai: openaiRoutes,
      [adapter]: routes,
    },
  };
}

describe("the example stacks", () => {
  it.each([
    ["azure-eu", ["azure-openai-eu", "bedrock-anthropic-eu"]],
    ["bedrock-claude-eu", ["bedrock-anthropic-eu", "azure-openai-eu"]],
    ["bedrock-claude-uk", ["bedrock-anthropic-uk"]],
    ["bedrock-claude-au", ["bedrock-anthropic-au", "azure-openai-au"]],
    ["azure-au", ["azure-openai-au", "bedrock-anthropic-au"]],
  ])("%s exists, with its chain, and no market uses it", (stack, adapters) => {
    expect(controlPlane.stacks[stack]?.llm.adapters).toEqual(adapters);
    expect(
      Object.values(controlPlane.markets).map((market) => market.stack)
    ).not.toContain(stack);
  });

  it("puts the bare id on every route in London, because nothing else stays there", () => {
    const routes =
      controlPlane.stacks["bedrock-claude-uk"]?.llm.routes[
        "bedrock-anthropic-uk"
      ];
    expect(
      new Set(Object.values(routes ?? {}).map((spec) => spec.model))
    ).toEqual(new Set(["anthropic.claude-opus-5-5"]));
  });

  it("states a context window on every route that can drive a turn", () => {
    for (const stack of Object.values(controlPlane.stacks)) {
      for (const table of Object.values(stack.llm.routes)) {
        for (const name of [
          "reply",
          "coordinator",
          "deep",
          "browserWorker",
          "vision",
          "compaction",
          "memory",
        ] as const) {
          expect(table[name].contextWindowTokens).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("flipping Australia to a strict policy", () => {
  const permissive = () =>
    edited({
      ...listedWithOpenai("au", "bedrock-claude-au", "bedrock-anthropic-au"),
      attestations: attested,
      "markets.au.dataPolicy.allowAtRestIn": ["US", "country:AU"],
    });
  const strict = () =>
    edited({
      ...listedWithOpenai("au", "bedrock-claude-au", "bedrock-anthropic-au"),
      attestations: attested,
      "markets.au.dataPolicy": strictPolicy(["country:AU"]),
      cell: { id: "au-1", atRest: "country:AU", metadata: "country:AU" },
    });

  it("runs on direct OpenAI while the market allows global processing", async () => {
    const { text } = await replyFrom(permissive(), "au");
    expect(text).toBe("from openai");
    expect(openai.requests).toHaveLength(1);
    expect(bedrock.modelRequests()).toEqual([]);
  });

  it("denies direct OpenAI and chooses Bedrock when it does not, with no code touched", async () => {
    const resolution = chainOf(strict(), "au", "ap-southeast-2");
    expect(resolution.chain.map((entry) => entry.adapter)).toEqual([
      "bedrock-anthropic-au",
    ]);
    expect(codesOf(resolution, "openai")).toContain(
      "policy.processing_geo_not_allowed"
    );

    const { text, rows } = await replyFrom(strict(), "au");
    expect(text).toBe("from bedrock");
    expect(openai.requests).toEqual([]);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ adapter: "openai", outcome: "deny" }),
      ])
    );
    const [request] = bedrock.modelRequests();
    expect(request?.host).toBe("bedrock-runtime.ap-southeast-2.amazonaws.com");
    expect(request?.path).toBe(
      "/model/au.anthropic.claude-sonnet-5-5/invoke-with-response-stream"
    );
  });

  it("changes the model on the wire with one more config edit, and no code", async () => {
    await replyFrom(
      edited({
        ...listedWithOpenai("au", "bedrock-claude-au", "bedrock-anthropic-au"),
        attestations: attested,
        "markets.au.dataPolicy": strictPolicy(["country:AU"]),
        cell: { id: "au-1", atRest: "country:AU", metadata: "country:AU" },
        "markets.au.overrides.llm.routes.bedrock-anthropic-au.reply.model":
          "au.anthropic.claude-haiku-5-5",
      }),
      "au"
    );
    expect(requestedModel(bedrock.modelRequests()[0] ?? { path: "" })).toBe(
      "au.anthropic.claude-haiku-5-5"
    );
  });

  it("changes it by an override too, the way `pnpm ctl set` would, with no deploy", async () => {
    const effective = buildEffectiveControlPlane({
      file: strict(),
      declarations,
      layers: [
        {
          source: "env",
          entries: [
            {
              path: "markets.au.overrides.llm.routes.bedrock-anthropic-au.reply.model",
              value: "au.anthropic.claude-opus-5-5",
            },
          ],
        },
      ],
    });
    expect(effective.rejected).toEqual([]);
    await replyFrom(effective.plane, "au");
    expect(requestedModel(bedrock.modelRequests()[0] ?? { path: "" })).toBe(
      "au.anthropic.claude-opus-5-5"
    );
  });

  it("refuses a config edit that would carry a person out of the country", async () => {
    await expect(
      replyFrom(
        edited({
          ...listedWithOpenai(
            "au",
            "bedrock-claude-au",
            "bedrock-anthropic-au"
          ),
          attestations: attested,
          "markets.au.dataPolicy": strictPolicy(["country:AU"]),
          cell: { id: "au-1", atRest: "country:AU", metadata: "country:AU" },
          "markets.au.overrides.llm.routes.bedrock-anthropic-au.reply.model":
            "global.anthropic.claude-sonnet-5-5",
          "markets.au.overrides.llm.routes.bedrock-anthropic-au.reply.fallbacks":
            [],
        }),
        "au"
      )
    ).rejects.toMatchObject({
      reason: "bedrock.model_outside_offering",
    });
    expect(bedrock.modelRequests()).toEqual([]);
    expect(openai.requests).toEqual([]);
  });

  it("is the typed error and nothing global when no compliant vendor is listed", async () => {
    const plane = edited({
      "markets.au.status": "live",
      attestations: attested,
      "markets.au.dataPolicy": strictPolicy(["country:AU"]),
      cell: { id: "au-1", atRest: "country:AU", metadata: "country:AU" },
    });
    const built = composed(plane, {});
    const error = await built.composition
      .stackFor("au")
      .llm.runtimeModel({ route: "reply" }, controlFor("au"))
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(EmptyChainError);
    expect(openai.requests).toEqual([]);
    expect(bedrock.requests).toEqual([]);
    expect(azure.requests).toEqual([]);
  });
});

describe("a market moving before it has passed its route evals", () => {
  const moved = (routeEvals: JsonValue = []) =>
    edited({
      "markets.au.status": "live",
      "markets.au.stack": "bedrock-claude-au",
      // The founders' internal stack moves with the market, so its adapter list is the only
      // change at every status (decision BM1).
      "markets.au.internalStack": "bedrock-claude-au",
      "markets.au.overrides.llm.adapters": ["bedrock-anthropic-au"],
      "markets.au.dataPolicy.allowProcessingIn": ["country:AU", "GLOBAL"],
      "markets.au.dataPolicy.allowAtRestIn": ["country:AU", "US"],
      attestations: {
        "openai-org-data-sharing": { ...checked, value: "Disabled" },
        "bedrock-invocation-logging": { ...checked, value: "Disabled" },
      },
      routeEvals,
    });
  const models = [
    "au.anthropic.claude-haiku-5-5",
    "au.anthropic.claude-sonnet-5-5",
    "au.anthropic.claude-opus-5-5",
  ];
  const passes = [
    // A triage pass speaks for the questions it was taken on (decision RT2).
    ...models.map((model) => ({
      adapter: "bedrock-anthropic-au",
      route: "triage",
      model,
      at: "2026-11-04",
      passed: 3,
      total: 3,
      questions: deployedTriageQuestions,
    })),
    ...["reply", "coordinator", "deep", "judge", "memory"].flatMap((route) =>
      models.map((model) => ({
        adapter: "bedrock-anthropic-au",
        route,
        model,
        at: "2026-11-04",
        passed: 3,
        total: 3,
      }))
    ),
  ];

  // So the eval is the only thing in the way.
  const channelEnv = new Map([
    ["TELEGRAM_BOT_TOKEN", "test-token"],
    ["TELEGRAM_WEBHOOK_SECRET_TOKEN", "test-secret"],
    ["LINQ_API_KEY", "test-key"],
    ["LINQ_WEBHOOK_SECRET", "test-secret"],
  ]);
  const readEnv = (name: string) =>
    channelEnv.get(name) ?? env("ap-southeast-2")(name);

  it("cannot boot live, and the reason names the model and what to run", async () => {
    const { composition } = composed(moved(), { readEnv });
    const failure = await checkControlPlaneAtBoot(
      composition,
      () => undefined
    ).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ControlPlaneBootError);
    const message = failure instanceof Error ? failure.message : "";
    expect(message).toContain('"au.anthropic.claude-sonnet-5-5"');
    expect(message).toContain("pnpm eval:route");
    expect(message).not.toContain("cannot resolve required port");
  });

  it("boots once each route has a pass on record, and says what the vendor cannot honour", async () => {
    const { composition } = composed(moved(passes), { readEnv });
    const { findings } = await checkControlPlaneAtBoot(
      composition,
      () => undefined
    );
    expect(
      findings.filter(
        (finding) =>
          finding.market === "au" &&
          finding.code === "market.route_not_evaluated"
      )
    ).toEqual([]);
    const degraded = findings.filter(
      (finding) =>
        finding.code === "market.route_degraded" && finding.market === "au"
    );
    expect(degraded.map((finding) => finding.severity)).toContain("warning");
    expect(degraded.map((finding) => finding.detail)).toContainEqual(
      'Market "au" (live), route "reply" on "bedrock-anthropic-au": reasoning none goes out as between_tools on model "au.anthropic.claude-sonnet-5-5".'
    );
  });
});

describe("Australia on Azure", () => {
  const onAzure = (attestations: JsonValue) =>
    edited({
      "markets.au.status": "live",
      "markets.au.stack": "azure-au",
      attestations,
      "markets.au.dataPolicy": strictPolicy(["country:AU"]),
      cell: { id: "au-1", atRest: "country:AU", metadata: "country:AU" },
    });

  it("stays ineligible until one real deployment has been confirmed", async () => {
    const plane = onAzure({
      "openai-org-data-sharing": { ...checked, value: "Disabled" },
      "bedrock-invocation-logging": { ...checked, value: "Disabled" },
    });
    const resolution = chainOf(plane, "au", "ap-southeast-2");
    expect(codesOf(resolution, "azure-openai-au")).toContain(
      "policy.attestation_missing"
    );
    expect(
      resolution.denied.find((entry) => entry.adapter === "azure-openai-au")
        ?.decision.reasons[0]?.detail
    ).toContain("one real call has succeeded");
    expect((await replyFrom(plane, "au")).text).toBe("from bedrock");
    expect(azure.requests).toEqual([]);
  });

  it("sends gpt-5.6-sol to the configured resource once it has", async () => {
    const { text } = await replyFrom(onAzure(attested), "au");
    expect(text).toBe("from azure");
    const [request] = azure.requests;
    expect(request?.path).toBe("/openai/v1/responses?api-version=v1");
    expect(request?.body).toMatchObject({ model: "gpt-5.6-sol", store: false });
    expect(request?.headers["api-key"]).toBe("test-azure-key");
    expect(bedrock.modelRequests()).toEqual([]);
  });
});

describe("flipping the EU", () => {
  const eu = (minEnforcement: string) =>
    edited({
      "markets.eu.status": "live",
      "markets.eu.stack": "azure-eu",
      attestations: attested,
      "markets.eu.dataPolicy": strictPolicy(["EEA+CH"], minEnforcement),
      cell: { id: "eu-1", atRest: "country:DE", metadata: "country:DE" },
    });

  it("takes Azure's Data Zone where a setting is enough", async () => {
    const { text } = await replyFrom(eu("config-flag"), "eu", {
      readEnv: env("eu-central-1"),
    });
    expect(text).toBe("from azure");
    expect(azure.requests[0]?.body.model).toBe("gpt-6.1-terra");
  });

  // The zone can change without notice, so it never meets a hard boundary.
  it("skips it for Bedrock where the market asks for the endpoint itself to bind", async () => {
    const resolution = chainOf(eu("endpoint-bound"), "eu", "eu-central-1");
    expect(codesOf(resolution, "azure-openai-eu")).toContain(
      "policy.processing_enforcement_below_minimum"
    );
    const { text } = await replyFrom(eu("endpoint-bound"), "eu", {
      readEnv: env("eu-central-1"),
    });
    expect(text).toBe("from bedrock");
    expect(azure.requests).toEqual([]);
    const [request] = bedrock.modelRequests();
    expect(request?.host).toBe("bedrock-runtime.eu-central-1.amazonaws.com");
    expect(requestedModel(request ?? { path: "" })).toBe(
      "eu.anthropic.claude-sonnet-5-5"
    );
  });

  it("will not take Bedrock from London, because eu. from there leaves the EU", () => {
    const resolution = chainOf(eu("endpoint-bound"), "eu", "eu-west-2");
    expect(codesOf(resolution, "bedrock-anthropic-eu")).toContain(
      "availability.missing_env"
    );
    expect(
      resolution.denied
        .find((entry) => entry.adapter === "bedrock-anthropic-eu")
        ?.decision.reasons.find(
          (reason) => reason.code === "availability.missing_env"
        )?.missingEnv
    ).toEqual(["AWS_REGION"]);
  });

  it("does not serve the real EU market as it stands, because retention is not active", () => {
    const plane = edited({
      "markets.eu.status": "live",
      "markets.eu.stack": "bedrock-claude-eu",
      attestations: attested,
      cell: { id: "eu-1", atRest: "country:DE", metadata: "country:DE" },
    });
    const resolution = chainOf(plane, "eu", "eu-central-1");
    expect(resolution.chain).toEqual([]);
    expect(resolution.error).toBeInstanceOf(EmptyChainError);
    expect(codesOf(resolution, "bedrock-anthropic-eu")).toContain(
      "policy.zdr_not_active"
    );
  });
});

describe("flipping the UK", () => {
  const uk = (requireZdrFor: readonly string[]) =>
    edited({
      "markets.uk.status": "live",
      "markets.uk.stack": "bedrock-claude-uk",
      attestations: attested,
      "markets.uk.dataPolicy.requireZdrFor": [...requireZdrFor],
      "markets.uk.dataPolicy.allowAtRestIn": ["UK"],
      cell: { id: "uk-1", atRest: "UK", metadata: "UK" },
    });

  it("calls the bare Opus id in London, on the market's own policy", async () => {
    const { text } = await replyFrom(uk([]), "uk", {
      readEnv: env("eu-west-2"),
    });
    expect(text).toBe("from bedrock");
    const [request] = bedrock.modelRequests();
    expect(request?.host).toBe("bedrock-runtime.eu-west-2.amazonaws.com");
    expect(requestedModel(request ?? { path: "" })).toBe(
      "anthropic.claude-opus-5-5"
    );
  });

  it("is honest that its zero-retention requirement has no contract behind it", () => {
    const resolution = chainOf(uk(["llm"]), "uk", "eu-west-2");
    expect(resolution.error).toBeInstanceOf(EmptyChainError);
    expect(codesOf(resolution, "bedrock-anthropic-uk")).toContain(
      "policy.zdr_not_active"
    );
  });

  it("does not let a Frankfurt deployment pretend to be London", () => {
    expect(
      codesOf(chainOf(uk([]), "uk", "eu-central-1"), "bedrock-anthropic-uk")
    ).toEqual(["availability.missing_env"]);
  });
});
