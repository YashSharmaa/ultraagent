/**
 * The vendors a market can switch to, for real, on what a fake server can only assume: the
 * configured models exist, these bytes are the ones the fakes speak, and the wire guards
 * pass on a real answer. Each vendor runs only with its own keys, because it costs money:
 *
 *   LIVE=1 AZURE_OPENAI_API_KEY=... AZURE_OPENAI_ENDPOINT=... pnpm exec vitest run tests/live/model-vendors
 *   LIVE=1 AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... AWS_REGION=... pnpm exec vitest run tests/live/model-vendors
 *   LIVE=1 ANTHROPIC_API_KEY=... pnpm exec vitest run tests/live/model-vendors
 *   LIVE=1 OPENROUTER_API_KEY=... pnpm exec vitest run tests/live/model-vendors
 *   LIVE=1 OPENROUTER_API_KEY=... pnpm exec vitest run tests/live/model-vendors -t "smoke"
 *                                          the verifier's smoke test alone, under $0.20 (ORA13),
 *                                          through the live budget (LIVE_BUDGET_USD); SMOKE_MODELS
 *                                          names other models on the list, as `pnpm eval:best-model`
 *                                          does for Opus 5.5 and Sonnet 5.5 (BM7)
 *
 * LIVE_AZURE_STACK picks azure-au for a resource in Australia East, and it defaults to
 * azure-eu. AWS_REGION picks the Bedrock stack. Nobody has run this file against a vendor
 * yet, because no keys exist.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Charges } from "@adapters/llm/openrouter/charges";
import { openrouterDefinition } from "@adapters/llm/openrouter/definition";
import { allowedModels } from "@adapters/llm/openrouter/models";
import { guardedFetch } from "@adapters/llm/openrouter/wire";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { LlmPort, ModelObservation } from "@core/ports/llm";
import { interpretTriage } from "@core/turn/triage";
import { triageQuestions } from "@core/turn/questions";
import { startLiveBudget } from "../../scripts/lib/live-budget";
import { seedPrompts } from "@tests/helpers/prompts";

// oxlint-disable-next-line eslint/no-restricted-properties -- A live test reads the keys of whichever vendor it was pointed at.
const { env } = process;
const live = env.LIVE === "1";
const hasAll = (...names: readonly string[]) =>
  live && names.every((name) => Boolean(env[name]));

function control(): Ctl {
  return { market: "dev", signal: AbortSignal.timeout(60_000) };
}

const wireBodySchema = z.looseObject({
  store: z.boolean().optional(),
  inference_geo: z.string().optional(),
  metadata: z.json().optional(),
  provider: z.json().optional(),
});

interface Sent {
  readonly host: string;
  readonly path: string;
  readonly method: string;
  readonly body: z.infer<typeof wireBodySchema> | undefined;
}

/** The dev market moved to one adapter, the same edit a market's own switch would be. */
function realLlm(
  stack: string,
  adapter: string,
  stacks: Readonly<Record<string, JsonValue>> = {}
) {
  const entries = Object.entries({
    ...stacks,
    "markets.dev.stack": stack,
    "markets.dev.overrides.llm.adapters": [adapter],
  });
  const edited = validateControlPlane(
    entries.reduce<JsonValue>(
      (tree, [path, value]) => setAtPath(tree, path, value),
      controlPlaneTree(controlPlane)
    )
  );
  if (!edited.ok) throw new Error(edited.issues.join("\n"));
  const sent: Sent[] = [];
  const composition = createComposition({
    file: edited.plane,
    registry: adapterRegistry,
    production: false,
    readEnv: (name) => env[name],
    fetch: (input, init) => {
      const { host, pathname } = new URL(
        input instanceof Request ? input.url : input
      );
      const text = z.string().safeParse(init?.body);
      sent.push({
        host,
        path: pathname,
        method: init?.method ?? "GET",
        body: text.success
          ? wireBodySchema.parse(JSON.parse(text.data))
          : undefined,
      });
      return fetch(input, init);
    },
  });
  return { llm: composition.stackFor("dev").llm, sent };
}

// Listed in the control plane's tools table, or the gate takes it off the request. Its port
// is one that needs no key, so this runs with nothing set but the vendor's own.
const readTool = {
  description: "Read one web page.",
  inputSchema: z.object({ url: z.string() }),
};

function drive(
  llm: LlmPort,
  input: {
    readonly route: "reply" | "coordinator";
    readonly prompt: string;
    readonly instructions: string;
    readonly observations?: ModelObservation[];
  }
) {
  return llm
    .runtimeModel(
      {
        route: input.route,
        observe: (observation) => input.observations?.push(observation),
      },
      control()
    )
    .then((binding) =>
      streamText({
        // SAFETY: The handle is a full language model behind a narrow port type.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
        model: binding.model as Exclude<LanguageModel, string>,
        instructions: input.instructions,
        prompt: input.prompt,
        tools: { web_fetch: readTool },
        maxRetries: 0,
      })
    );
}

/** What every vendor has to do, with what it sends checked by the caller. */
function theSameChecks(
  setup: () => ReturnType<typeof realLlm>,
  wire: {
    readonly host: RegExp;
    readonly path: RegExp;
    /** What every request to this vendor has to carry. */
    readonly body: Readonly<Record<string, string | boolean>>;
    /** What it must never carry. */
    readonly absent: readonly (keyof NonNullable<Sent["body"]>)[];
    /** The settings a route's reply tier cannot have on this vendor. */
    readonly degraded: readonly string[];
  }
) {
  it(
    "streams a reply with tools off, through its wire guard",
    { timeout: 90_000 },
    async () => {
      const { llm, sent } = setup();
      const result = await drive(llm, {
        route: "reply",
        instructions: "Reply with the single word: pong",
        prompt: "ping",
      });
      expect((await result.text).toLowerCase()).toContain("pong");
      const call = sent.findLast((request) => wire.path.test(request.path));
      expect(call?.host).toMatch(wire.host);
      expect(call?.body).toMatchObject(wire.body);
      for (const name of wire.absent)
        expect(call?.body?.[name]).toBeUndefined();
    }
  );

  it("reaches for a tool with tools on", { timeout: 90_000 }, async () => {
    const { llm } = setup();
    const result = await drive(llm, {
      route: "coordinator",
      instructions: "Use web_fetch to read any page you are asked about.",
      prompt: "What does https://example.com say?",
    });
    const calls = await result.toolCalls;
    expect(calls.map((call) => call.toolName)).toContain("web_fetch");
  });

  it(
    "answers the real triage questions by structured output",
    { timeout: 90_000 },
    async () => {
      const { llm, sent } = setup();
      const answer = await llm.decide(
        {
          route: "triage",
          input: [
            {
              role: "user",
              content: [
                { type: "text", text: "what is the price of gold right now?" },
              ],
            },
          ],
          questions: triageQuestions(seedPrompts),
        },
        control()
      );
      expect(interpretTriage(answer).route).not.toBe("chat");
      const call = sent.findLast((request) => wire.path.test(request.path));
      expect(call?.host).toMatch(wire.host);
      expect(call?.body).toMatchObject(wire.body);
      for (const name of wire.absent)
        expect(call?.body?.[name]).toBeUndefined();
    }
  );

  it("completes a short call", { timeout: 90_000 }, async () => {
    const { llm } = setup();
    const result = await llm.complete(
      {
        route: "memory",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Reply with the single word: pong" },
            ],
          },
        ],
      },
      control()
    );
    expect(result.text.toLowerCase()).toContain("pong");
  });

  it(
    "states what its routes cannot honour, on the call that goes out",
    { timeout: 90_000 },
    async () => {
      const { llm } = setup();
      const observations: ModelObservation[] = [];
      const result = await drive(llm, {
        route: "reply",
        instructions: "Reply with the single word: pong",
        prompt: "ping",
        observations,
      });
      await result.text;
      expect(
        observations.flatMap((observation) =>
          observation.type === "tier_degraded" ? [observation.setting] : []
        )
      ).toEqual(wire.degraded);
    }
  );
}

const azureStack = env.LIVE_AZURE_STACK ?? "azure-eu";
const azureAdapter =
  azureStack === "azure-au" ? "azure-openai-au" : "azure-openai-eu";

describe.skipIf(!hasAll("AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"))(
  "Azure OpenAI, for real",
  () => {
    theSameChecks(() => realLlm(azureStack, azureAdapter), {
      host: /\.(?:openai\.azure\.com|cognitiveservices\.azure\.com)$/u,
      path: /\/openai\/v1\/responses$/u,
      body: { store: false },
      absent: [],
      degraded: [],
    });
  }
);

const bedrockByRegion = (region: string | undefined) => {
  if (region === "eu-west-2") {
    return ["bedrock-claude-uk", "bedrock-anthropic-uk"] as const;
  }
  return region?.startsWith("ap-")
    ? (["bedrock-claude-au", "bedrock-anthropic-au"] as const)
    : (["bedrock-claude-eu", "bedrock-anthropic-eu"] as const);
};

describe.skipIf(
  !hasAll("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION")
)("Claude on Bedrock, for real", () => {
  const [stack, adapter] = bedrockByRegion(env.AWS_REGION);
  theSameChecks(() => realLlm(stack, adapter), {
    host: /^bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com$/u,
    path: /^\/model\/[^/]+\/invoke(?:-with-response-stream)?$/u,
    body: {},
    absent: ["metadata"],
    degraded: ["reasoning", "verbosity"],
  });

  // This is the one thing about retention the code can read, and it refuses to send without it.
  it(
    "reads the account's retention setting first, and it says none",
    { timeout: 90_000 },
    async () => {
      const { llm, sent } = realLlm(stack, adapter);
      const result = await drive(llm, {
        route: "reply",
        instructions: "Reply with the single word: pong",
        prompt: "ping",
      });
      await result.text;
      expect(sent[0]).toMatchObject({
        host: `bedrock.${env.AWS_REGION ?? ""}.amazonaws.com`,
        path: "/data-retention",
      });
    }
  );
});

function directClaudeStack(): JsonValue {
  const model = "claude-sonnet-5-5";
  const held = {
    model,
    reasoning: "none",
    verbosity: "low",
    toolChoice: "none",
    contextWindowTokens: 1_000_000,
  };
  const open = {
    model,
    reasoning: "low",
    verbosity: "low",
    contextWindowTokens: 1_000_000,
  };
  return {
    llm: {
      adapters: ["anthropic"],
      routes: {
        anthropic: {
          triage: { model: "claude-haiku-5-5", reasoning: "none" },
          reply: held,
          coordinator: open,
          deep: open,
          browserWorker: open,
          vision: held,
          transcribe: { model: "claude-haiku-5-5" },
          compaction: { ...open, model: "claude-haiku-5-5" },
          memory: {
            model: "claude-haiku-5-5",
            reasoning: "none",
            contextWindowTokens: 1_000_000,
          },
        },
      },
    },
    channel: {},
    "page-read": ["own-reader"],
  };
}

describe.skipIf(!hasAll("ANTHROPIC_API_KEY"))(
  "Claude directly, for real",
  () => {
    const direct = () =>
      realLlm("live", "anthropic", { "stacks.live": directClaudeStack() });
    theSameChecks(direct, {
      host: /^api\.anthropic\.com$/u,
      path: /^\/v1\/messages$/u,
      // What the declaration rests on. The wire guard also reads back where it really ran.
      body: { inference_geo: "us" },
      absent: ["metadata"],
      degraded: ["reasoning", "verbosity"],
    });
  }
);

/**
 * The routing a provider object may carry beside the declaration's pair (LS6, BM2): the pin, an
 * order, the precisions, `require_parameters` and OpenRouter's fallback inside the pin. Nothing
 * else may ride beside zero retention.
 */
const routingKeys: ReadonlySet<string> = new Set([
  "only",
  "order",
  "quantizations",
  "require_parameters",
  "allow_fallbacks",
]);

/** The declared pair, exactly, and every other key a known routing key: never exact equality. */
function expectZeroRetentionAsked(asked: JsonValue | undefined) {
  const provider = jsonObjectSchema.parse(asked);
  expect(provider).toMatchObject({ zdr: true, data_collection: "deny" });
  expect(
    Object.keys(provider).filter(
      (key) =>
        key !== "zdr" && key !== "data_collection" && !routingKeys.has(key)
    )
  ).toEqual([]);
}

/** OpenRouter's cheapest Claude, or another model, on every route, in the dev market. */
function openrouterStack(model = "anthropic/claude-haiku-5.5"): JsonValue {
  const held = {
    model,
    reasoning: "none",
    verbosity: "low",
    toolChoice: "none",
    contextWindowTokens: 1_000_000,
  };
  const open = { model, reasoning: "low", contextWindowTokens: 1_000_000 };
  const quick = { model, reasoning: "none", contextWindowTokens: 1_000_000 };
  return {
    llm: {
      adapters: ["openrouter"],
      routes: {
        openrouter: {
          triage: quick,
          reply: held,
          coordinator: open,
          deep: open,
          browserWorker: open,
          vision: held,
          transcribe: { model },
          compaction: quick,
          memory: quick,
          judge: quick,
        },
      },
    },
    channel: {},
    "page-read": ["own-reader"],
  };
}

describe.skipIf(!hasAll("OPENROUTER_API_KEY"))(
  "OpenRouter, for real (ORA1 to ORA6)",
  () => {
    const routed = () =>
      realLlm("live", "openrouter", { "stacks.live": openrouterStack() });

    it(
      "streams a reply with zero retention asked for on the wire, and nothing that names anyone",
      { timeout: 90_000 },
      async () => {
        const { llm, sent } = routed();
        const observations: ModelObservation[] = [];
        const result = await drive(llm, {
          route: "reply",
          instructions: "Reply with the single word: pong",
          prompt: "ping",
          observations,
        });
        expect((await result.text).toLowerCase()).toContain("pong");
        const call = sent.findLast(
          (request) => request.path === "/api/v1/chat/completions"
        );
        expect(call?.host).toBe("openrouter.ai");
        expect(call?.body).toMatchObject({
          provider: { zdr: true, data_collection: "deny" },
        });
        expectZeroRetentionAsked(call?.body?.provider);
        expect(call?.body?.metadata).toBeUndefined();
        expect(
          observations.flatMap((observation) =>
            observation.type === "tier_degraded" ? [observation.setting] : []
          )
        ).toEqual(["verbosity"]);
      }
    );

    it("reaches for a tool with tools on", { timeout: 90_000 }, async () => {
      const { llm } = routed();
      const result = await drive(llm, {
        route: "coordinator",
        instructions: "Use web_fetch to read any page you are asked about.",
        prompt: "What does https://example.com say?",
      });
      const calls = await result.toolCalls;
      expect(calls.map((call) => call.toolName)).toContain("web_fetch");
    });

    it("completes a short call", { timeout: 90_000 }, async () => {
      const { llm } = routed();
      const result = await llm.complete(
        {
          route: "memory",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "Reply with the single word: pong" },
              ],
            },
          ],
        },
        control()
      );
      expect(result.text.toLowerCase()).toContain("pong");
    });
  }
);

const smokeSentSchema = z.looseObject({ provider: z.json().optional() });
const smokeAnswerSchema = z.looseObject({
  provider: z.string().optional(),
  usage: z
    .looseObject({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      cost: z.number().optional(),
    })
    .optional(),
});

interface SmokeCall {
  readonly asked: JsonValue | undefined;
  readonly answer: z.infer<typeof smokeAnswerSchema> | undefined;
}

/** One model on the dev market through the adapter, keeping what went out and what came back. */
function smokeLlm(model: string, send: typeof fetch) {
  const edited = validateControlPlane(
    Object.entries({
      "stacks.live": openrouterStack(model),
      "markets.dev.stack": "live",
      "markets.dev.overrides.llm.adapters": ["openrouter"],
    }).reduce<JsonValue>(
      (tree, [path, value]) => setAtPath(tree, path, value),
      controlPlaneTree(controlPlane)
    )
  );
  if (!edited.ok) throw new Error(edited.issues.join("\n"));
  const calls: SmokeCall[] = [];
  const composition = createComposition({
    file: edited.plane,
    registry: adapterRegistry,
    production: false,
    readEnv: (name) => env[name],
    fetch: async (input, init) => {
      const response = await send(input, init);
      const text = z.string().safeParse(init?.body);
      const sent = text.success
        ? smokeSentSchema.safeParse(JSON.parse(text.data))
        : undefined;
      const answer = smokeAnswerSchema.safeParse(
        await response
          .clone()
          .json()
          .catch(() => undefined)
      );
      calls.push({
        asked: sent?.success ? sent.data.provider : undefined,
        answer: answer.success ? answer.data : undefined,
      });
      return response;
    },
  });
  return { llm: composition.stackFor("dev").llm, calls };
}

/**
 * The verifier's smoke test (decision ORA13): one short prompt that names nobody, to three models
 * on the allow-list, through the adapter itself, under $0.20 in all. It prints each model, the
 * provider OpenRouter says served it, the time, the tokens and the cost: names and numbers, never
 * words. Then a request that would go without zero retention, refused before the network.
 */
describe.skipIf(!hasAll("OPENROUTER_API_KEY"))(
  "OpenRouter's smoke test (ORA13)",
  () => {
    const capUsd = 0.2;
    // The three cheap ones by default, or the models a command names, each on the adapter's list.
    const models = (
      env.SMOKE_MODELS ??
      "anthropic/claude-haiku-5.5,openai/gpt-6-luna,z-ai/glm-5.3-flash"
    )
      .split(",")
      .filter(Boolean);

    it(
      "says ready from each model, each asking for zero retention, for under $0.20 in all",
      { timeout: 180_000 },
      async () => {
        for (const model of models) {
          expect(allowedModels()).toContain(model);
        }
        // Through the live budget, which stops the next call at its limit and says what it spent.
        const budget = startLiveBudget({
          label: "openrouter smoke",
          estimateUsd: 0.01 * models.length,
          env: { LIVE_BUDGET_USD: env.LIVE_BUDGET_USD ?? String(capUsd) },
        });
        let spentUsd = 0;
        const rows: string[] = [];
        /* oxlint-disable eslint/no-await-in-loop -- One model at a time, so each time is its own. */
        for (const model of models) {
          if (spentUsd >= capUsd || budget.reached()) break;
          const { llm, calls } = smokeLlm(model, budget.guard(fetch));
          const started = Date.now();
          const result = await llm.complete(
            {
              route: "memory",
              maxOutputTokens: 512,
              messages: [
                {
                  role: "user",
                  content: [
                    { type: "text", text: "Reply with the word ready." },
                  ],
                },
              ],
            },
            control()
          );
          const tookMs = Date.now() - started;
          const call = calls.at(-1);
          // Since BG-4 the object carries the model's pin beside the pair (LS6), and since BM2 the
          // fallback inside it: the pair as declared, and nothing else but routing.
          expectZeroRetentionAsked(call?.asked);
          expect(result.text.toLowerCase()).toContain("ready");
          const usage = call?.answer?.usage;
          spentUsd += usage?.cost ?? 0;
          rows.push(
            [
              model,
              call?.answer?.provider ?? "provider not said",
              `${String(tookMs)} ms`,
              `${String(usage?.prompt_tokens ?? "?")} in`,
              `${String(usage?.completion_tokens ?? "?")} out`,
              `$${(usage?.cost ?? 0).toFixed(6)}`,
            ].join(" | ")
          );
        }
        /* oxlint-enable eslint/no-await-in-loop */
        process.stdout.write(
          `\nOpenRouter smoke test:\n${rows.join("\n")}\n${budget.summary()}\n`
        );
        expect(rows).toHaveLength(models.length);
        expect(spentUsd).toBeLessThan(capUsd);
      }
    );

    it("refuses, before the network, a request that would go without zero retention", async () => {
      let reached = 0;
      const send = guardedFetch({
        handling: openrouterDefinition.handling,
        egress: (input, init) => {
          reached += 1;
          return fetch(input, init);
        },
        charges: new Charges(),
      });
      for (const provider of [
        { zdr: false, data_collection: "allow" },
        { zdr: true },
        {},
        null,
      ]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each refusal is checked on its own.
        await expect(
          send("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${env.OPENROUTER_API_KEY ?? ""}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: "anthropic/claude-haiku-5.5",
              messages: [
                { role: "user", content: "Reply with the word ready." },
              ],
              provider,
            }),
          })
        ).rejects.toMatchObject({ code: "openrouter.provider_preset" });
      }
      expect(reached).toBe(0);
    });
  }
);
