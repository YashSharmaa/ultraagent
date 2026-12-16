/**
 * OpenRouter's own refusals and the chain, with OpenRouter IN FRONT of OpenAI on the founders' stack
 * (decisions ORF1 to ORF6): the order the founder first asked for on 2026-11-17 and reversed the same
 * evening (ORV11: "Let's keep OpenAI as the primary"). The file now runs OpenAI first, and its own
 * tests are `openrouter-behind-openai.test.ts`; these put OpenRouter in front with a test-only edit
 * (`openrouterInFront`), so every refusal of the adapter (an outage, a 429, a 402, a refused key, an
 * unlisted model, a broken stream, a tool call cut off, a picture in a tool's result) is still proven
 * to move the route cleanly through the real composition, gate, adapters and route layer, against a
 * fake OpenRouter and a fake OpenAI. Every key here is made up.
 */
import { stepCountIs, streamText, tool } from "ai";
import type { LanguageModel } from "ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { openaiRoutes } from "@config/models";
import { publicStatement } from "@core/compliance/public-record";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type {
  ControlPlane,
  JsonObject,
  JsonValue,
  LlmRoute,
} from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { MetricPoint } from "@core/ports/telemetry";
import { readEverySignoff } from "@tests/helpers/compliance";
import {
  chatCompletion,
  chatStream,
  errorResponse,
  streamResponse,
  toolCallStream,
} from "@tests/helpers/fake-openrouter";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import {
  openrouterInFront,
  withoutAttestation,
} from "@tests/helpers/founders-on-opus";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const terra = openaiRoutes.reply.model;
/** OpenAI's models on OpenRouter are served from Azure's zero-retention endpoints alone (ORF1). */
const azurePin = {
  zdr: true,
  data_collection: "deny",
  only: ["azure"],
  allow_fallbacks: true,
};

let openai: FakeOpenai;

beforeAll(async () => {
  openai = await startFakeOpenai();
});

afterAll(async () => {
  await openai.close();
});

const sentSchema = z.looseObject({
  model: z.string(),
  stream: z.boolean().optional(),
  provider: z.json().optional(),
  messages: z.array(z.json()).optional(),
  tools: z.array(z.unknown()).optional(),
});
type Sent = z.infer<typeof sentSchema>;

/** Every body OpenRouter was handed, whole. */
let openrouterSent: Sent[] = [];
let openrouterAnswers: (
  sent: Sent,
  init: RequestInit | undefined
) => Promise<Response>;

function answered(sent: Sent) {
  const text = `from ${sent.model}`;
  return sent.stream === true
    ? streamResponse(chatStream(sent.model, text))
    : Response.json(chatCompletion(sent.model, text));
}

const toVendors: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "openrouter.ai") {
    const sent = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    openrouterSent.push(sent);
    return openrouterAnswers(sent, init);
  }
  if (hostname === "api.openai.com") return openai.fetch(input, init);
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

beforeEach(() => {
  openrouterSent = [];
  openrouterAnswers = (sent) => Promise.resolve(answered(sent));
  openai.requests.length = 0;
  openai.script({ kind: "text", text: "from openai" });
});

/** The third attestation, as an operator records it once they have looked (BM5). */
const noLogging: JsonValue = {
  checked:
    "OpenRouter settings, Observability: Private Input & Output Logging, and every broadcast destination",
  value: "Off",
  by: "This test",
  at: "2026-11-17",
};

function attested(edits: Readonly<Record<string, JsonValue>> = {}) {
  return openrouterInFront(controlPlane, [
    ["attestations.openrouter-no-logging", noLogging],
    ...Object.entries(edits),
  ]);
}

/** OpenRouter in front, with the third attestation taken out, as the file stood before ORV13. */
function unattested() {
  return openrouterInFront(withoutAttestation("openrouter-no-logging"));
}

const keys = new Map([
  ["OPENROUTER_API_KEY", "made-up-openrouter-key"],
  ["OPENAI_API_KEY", "made-up-openai-key"],
]);

/** The founders' market at `internal`, as their running bot has it, with its points kept. */
function founders(
  options: {
    readonly file?: ControlPlane;
    readonly readEnv?: (name: string) => string | undefined;
  } = {}
) {
  const points: MetricPoint[] = [];
  const composition = createComposition({
    file: options.file ?? attested(),
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: toVendors,
    readEnv: options.readEnv ?? ((name) => keys.get(name)),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  const flushed = async (name: string) => {
    await composition.flushObservability();
    return points.filter((point) => point.name === name);
  };
  return {
    llm: composition.stackFor("us", { asDeployment: true }).llm,
    /** The route moves counted so far, as AL22 reads them. */
    moves: async () =>
      (await flushed("model.route_moved")).map((point) => ({
        route: point.labels.route,
        off: point.labels.adapter,
        to: point.labels.result,
        why: point.labels.kind,
      })),
    /** What each adapter was charged, and how many calls nobody could price, by adapter. */
    spend: async () => {
      const spent = await flushed("cost.spend_micros");
      const unknown = await flushed("cost.unknown_count");
      return {
        openrouterMicros: by(spent, "openrouter"),
        openaiMicros: by(spent, "openai"),
        unpriced: by(unknown, "openrouter") + by(unknown, "openai"),
      };
    },
  };
}

/** What these points add up to for one adapter. */
function by(list: readonly MetricPoint[], adapter: string) {
  return list
    .filter((point) => point.labels.adapter === adapter)
    .reduce((sum, point) => sum + point.value, 0);
}

function ctl(): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: "made-up-founder",
  };
}

function driven(model: RuntimeModel) {
  // SAFETY: A composed stack's handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

/** One call on a route as a turn drives it: its text, any error the framework heard, what it saw. */
async function turn(
  llm: ReturnType<typeof founders>["llm"],
  route: LlmRoute = "coordinator"
) {
  const observations: ModelObservation[] = [];
  const binding = await llm.runtimeModel(
    { route, observe: (observation) => observations.push(observation) },
    ctl()
  );
  let error: unknown;
  const result = streamText({
    model: driven(binding.model),
    prompt: "hi",
    maxRetries: 0,
    onError: ({ error: cause }) => {
      error = cause;
    },
  });
  const text = await Promise.resolve(result.text).then(
    (said) => said,
    () => undefined
  );
  return { text, error, observations };
}

const askedOf = () => openrouterSent.map((sent) => sent.model);
const openaiAsked = () => openai.requests.map((request) => request.body.model);
const failedOver = (observations: readonly ModelObservation[]) =>
  observations.flatMap((observation) =>
    observation.type === "failover" ? [observation.reason] : []
  );

describe("with OpenRouter in front, the routes go to it with OpenAI's own models (ORF2, ORF3)", () => {
  it.each(["coordinator", "deep", "reply"] as const)(
    "%s goes to OpenRouter as OpenAI's model for it, pinned to Azure's zero-retention endpoints, and OpenAI hears nothing",
    async (route) => {
      const { llm, moves } = founders();
      const { text, error } = await turn(llm, route);
      const model = `openai/${openaiRoutes[route].model}`;
      expect(error).toBeUndefined();
      expect(text).toBe(`from ${model}`);
      expect(askedOf()).toEqual([model]);
      expect(openrouterSent[0]?.provider).toEqual(azurePin);
      expect(openai.requests).toEqual([]);
      expect(await moves()).toEqual([]);
    }
  );

  it("charges what OpenRouter says it charged, and nothing to OpenAI (ORF7, ORA4)", async () => {
    openrouterAnswers = (sent) =>
      Promise.resolve(
        streamResponse(
          chatStream(sent.model, "priced", {
            prompt_tokens: 13_873,
            completion_tokens: 7,
            cached_tokens: 13_847,
            cost: 0.000_759_1,
          })
        )
      );
    const { llm, spend } = founders();
    await turn(llm, "coordinator");
    // $0.0007591, as OpenRouter reported the same call live (ORF7), up to a whole millionth.
    expect(await spend()).toEqual({
      openrouterMicros: 760,
      openaiMicros: 0,
      unpriced: 0,
    });
  });

  it("sends each route's tier as OpenAI's table names it: effort, verbosity and the output cap", async () => {
    const { llm } = founders();
    await turn(llm, "coordinator");
    const [sent] = openrouterSent;
    expect(sent).toMatchObject({
      model: `openai/${openaiRoutes.coordinator.model}`,
      reasoning_effort: openaiRoutes.coordinator.reasoning,
      verbosity: openaiRoutes.coordinator.verbosity,
    });
    // OpenAI's models on Azure name the output cap `max_completion_tokens` (ORA6).
    expect(sent).not.toHaveProperty("max_tokens");
  });

  it("looks at a person's picture on vision through OpenRouter, at the detail it asks for", async () => {
    const { llm } = founders();
    const result = await llm.complete(
      {
        route: "vision",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is this?" },
              {
                type: "image",
                mediaType: "image/png",
                bytes: new Uint8Array([137, 80, 78, 71]),
                detail: "high",
              },
            ],
          },
        ],
        // A founder's own chat, as every caller now states it (MFV3).
        inGroup: false,
      },
      ctl()
    );
    expect(result.text).toBe(`from openai/${openaiRoutes.vision.model}`);
    expect(JSON.stringify(openrouterSent[0]?.messages)).toContain(
      '"detail":"high"'
    );
    expect(openai.requests).toEqual([]);
  });

  it("leaves the browser worker on OpenAI, whose steps carry screenshots in a tool's result (ORF1)", async () => {
    const { llm, moves } = founders();
    const { text } = await turn(llm, "browserWorker");
    expect(text).toBe("from openai");
    expect(openrouterSent).toEqual([]);
    expect(openaiAsked()).toEqual([openaiRoutes.browserWorker.model]);
    expect(await moves()).toEqual([]);
  });

  it("leaves compaction on OpenAI, whose summaries write nothing to its cache there (CS2)", async () => {
    const { llm } = founders();
    await llm.complete(
      {
        route: "compaction",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
      ctl()
    );
    expect(openrouterSent).toEqual([]);
    expect(openaiAsked()).toEqual([openaiRoutes.compaction.model]);
  });
});

/** One coordinator turn with OpenRouter failing so every time: what the person and founders saw. */
async function withOpenrouterFailing(failure: () => Response) {
  openrouterAnswers = () => Promise.resolve(failure());
  const { llm, moves, spend } = founders();
  const { text, error, observations } = await turn(llm);
  return {
    text,
    error,
    asked: askedOf(),
    openai: openaiAsked(),
    moves: await moves(),
    failedOver: failedOver(observations),
    spend: await spend(),
  };
}

/** OpenAI's answer with the same model, no error shown, the turn tagged and the move counted. */
function movedToOpenai(why: string, asked: readonly string[]) {
  return {
    text: "from openai",
    error: undefined,
    asked,
    openai: [openaiRoutes.coordinator.model],
    moves: [{ route: "coordinator", off: "openrouter", to: "openai", why }],
  };
}

const coordinator = `openai/${openaiRoutes.coordinator.model}`;

describe("every failure on OpenRouter falls over to OpenAI's same model, unseen (ORF4)", () => {
  it("on an outage, once OpenRouter has had its two tries", async () => {
    const seen = await withOpenrouterFailing(() =>
      errorResponse(503, "Service temporarily unavailable")
    );
    expect(seen).toMatchObject(
      movedToOpenai("outage", [coordinator, coordinator])
    );
    expect(seen.failedOver).toContain("server_error");
  });

  it("on a 429 that is only a rate limit, as OpenRouter limits a new account, said as that", async () => {
    // OpenRouter's own words, read 2026-11-17 on the founders' key (ORF5). Two tries, the route's
    // usual patience for a 429 that asks no long wait, as OpenAI in front now gets it too (ORV10;
    // ORV1 had made it one while OpenRouter was in front, and a long wait is still not sat out).
    expect(
      await withOpenrouterFailing(() =>
        errorResponse(
          429,
          `Rate limit exceeded: new-account-rpm/${coordinator}-20261026. Rate limit reached: new accounts are limited to 20 requests per minute for this model. Please retry shortly.`
        )
      )
    ).toMatchObject(movedToOpenai("rate_limited", [coordinator, coordinator]));
  });

  it("on a 402, out of credit, at once, and nothing charged for the refused call", async () => {
    const seen = await withOpenrouterFailing(() =>
      errorResponse(
        402,
        "Insufficient credits. Add more using https://openrouter.ai/credits"
      )
    );
    expect(seen).toMatchObject(movedToOpenai("out_of_credit", [coordinator]));
    expect(seen.spend.openrouterMicros).toBe(0);
    expect(seen.spend.unpriced).toBe(0);
    expect(seen.spend.openaiMicros).toBeGreaterThan(0);
  });

  it("on a key whose own limit is spent, said as a 429", async () => {
    expect(
      await withOpenrouterFailing(() =>
        errorResponse(429, "Key limit exceeded (monthly limit).")
      )
    ).toMatchObject(movedToOpenai("out_of_credit", [coordinator]));
  });

  it("on a 401", async () => {
    expect(
      await withOpenrouterFailing(() =>
        errorResponse(401, "No auth credentials found")
      )
    ).toMatchObject(movedToOpenai("key_refused", [coordinator]));
  });

  it("on a 403 about the key", async () => {
    expect(
      await withOpenrouterFailing(() => errorResponse(403, "Key is disabled"))
    ).toMatchObject(movedToOpenai("key_refused", [coordinator]));
  });

  it("on a model OpenRouter no longer lists, which it says with a 400 (ORF5)", async () => {
    const seen = await withOpenrouterFailing(() =>
      errorResponse(400, `${coordinator} is not a valid model ID`)
    );
    expect(seen).toMatchObject(movedToOpenai("outage", [coordinator]));
    expect(seen.spend.openrouterMicros).toBe(0);
    expect(seen.spend.unpriced).toBe(0);
  });

  it("on a stream it cannot read", async () => {
    expect(
      await withOpenrouterFailing(() =>
        streamResponse('data: {"id":"gen-broken","choices":[{"delta":\n\n')
      )
    ).toMatchObject({ text: "from openai", error: undefined });
    expect(askedOf()[0]).toBe(coordinator);
    expect(openaiAsked()).toEqual([openaiRoutes.coordinator.model]);
  });

  it("on a hang, within the coordinator's own time, with the rest left for OpenAI", async () => {
    openrouterAnswers = (_sent, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The call was aborted.", "AbortError"));
        });
      });
    const quick = attested({
      "markets.us.overrides.llm.routes.openrouter.coordinator": {
        budgetMs: 1600,
        firstOutputMs: 600,
        hedgeAfterMs: 5000,
      },
    });
    const { llm, moves } = founders({ file: quick });
    const started = Date.now();
    const { text, error } = await turn(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(Date.now() - started).toBeLessThan(1600 + 500);
    expect(await moves()).toEqual([
      {
        route: "coordinator",
        off: "openrouter",
        to: "openai",
        why: "timed_out",
      },
    ]);
  });
});

/** A tool call whose arguments OpenRouter's provider never finished, then its mid-stream error. */
function toolCallCutOff(model: string) {
  const chunk = (rest: JsonObject) =>
    `data: ${JSON.stringify({ id: "gen-cut", provider: "Azure", model, object: "chat.completion.chunk", created: 1_794_560_000, ...rest })}\n\n`;
  return [
    chunk({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                id: "call_cut",
                type: "function",
                function: { name: "time_at", arguments: '{"show_in":"Tok' },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    }),
    chunk({
      error: { code: "server_error", message: "Provider disconnected" },
      choices: [{ index: 0, delta: {}, finish_reason: "error" }],
    }),
    "data: [DONE]\n\n",
  ].join("");
}

/** A coordinator turn with one tool that counts each time it runs, over as many steps as it takes. */
async function toolTurn(llm: ReturnType<typeof founders>["llm"]) {
  const ran: string[] = [];
  const observations: ModelObservation[] = [];
  const binding = await llm.runtimeModel(
    {
      route: "coordinator",
      observe: (observation) => observations.push(observation),
    },
    ctl()
  );
  let error: unknown;
  const result = streamText({
    model: driven(binding.model),
    prompt: "what time is it in Tokyo",
    maxRetries: 0,
    stopWhen: stepCountIs(3),
    tools: {
      // A tool the gate grants a founder: what matters is how many times it runs.
      time_at: tool({
        description: "Work out a time.",
        inputSchema: z.object({ show_in: z.string() }),
        execute: ({ show_in: place }) => {
          ran.push(place);
          return Promise.resolve("10:00");
        },
      }),
    },
    onError: ({ error: cause }) => {
      error = cause;
    },
  });
  const text = await Promise.resolve(result.text).then(
    (said) => said,
    () => undefined
  );
  return { text, error, ran, observations };
}

describe("a tool call is never run twice, and never half-run, when OpenRouter fails (ORF4)", () => {
  it("leaves a tool call cut off mid-stream unrun, and OpenAI answers the turn", async () => {
    openrouterAnswers = (sent) =>
      Promise.resolve(streamResponse(toolCallCutOff(sent.model)));
    openai.script({ kind: "text", text: "from openai" });
    const { llm } = founders();
    const { text, error, ran } = await toolTurn(llm);
    expect(error).toBeUndefined();
    expect(ran).toEqual([]);
    expect(text).toBe("from openai");
  });

  it("does not run again a tool that ran on OpenRouter's step when the next step moves to OpenAI", async () => {
    let calls = 0;
    openrouterAnswers = (sent) => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? streamResponse(
              toolCallStream(sent.model, "time_at", '{"show_in":"Tokyo"}')
            )
          : errorResponse(402, "Insufficient credits.")
      );
    };
    openai.script({ kind: "text", text: "done, from openai" });
    const { llm, moves } = founders();
    const { text, error, ran } = await toolTurn(llm);
    expect(error).toBeUndefined();
    expect(ran).toEqual(["Tokyo"]);
    expect(text).toBe("done, from openai");
    // OpenAI was handed the call and its result, and asked only for what comes next.
    const [request] = openai.requests;
    expect(JSON.stringify(request?.body.input)).toContain(
      '"type":"function_call_output"'
    );
    expect(openai.requests).toHaveLength(1);
    expect(await moves()).toEqual([
      {
        route: "coordinator",
        off: "openrouter",
        to: "openai",
        why: "out_of_credit",
      },
    ]);
  });
});

describe("a picture in a tool's result goes to OpenAI, which can carry it (ORF1)", () => {
  it("never sends OpenRouter a call whose tool returned a picture, and OpenAI answers it", async () => {
    const { llm, moves, spend } = founders();
    const binding = await llm.runtimeModel({ route: "coordinator" }, ctl());
    let error: unknown;
    const result = streamText({
      model: driven(binding.model),
      maxRetries: 0,
      messages: [
        { role: "user", content: "what is in this video" },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call_look",
              toolName: "look_at_video",
              input: {},
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call_look",
              toolName: "look_at_video",
              output: {
                type: "content",
                value: [
                  { type: "text", text: "Three stills." },
                  {
                    type: "file",
                    data: { type: "data", data: "/9j/4AAQ" },
                    mediaType: "image/jpeg",
                  },
                ],
              },
            },
          ],
        },
      ],
      onError: ({ error: cause }) => {
        error = cause;
      },
    });
    expect(await result.text).toBe("from openai");
    expect(error).toBeUndefined();
    expect(openrouterSent).toEqual([]);
    expect(openaiAsked()).toEqual([openaiRoutes.coordinator.model]);
    expect(await moves()).toEqual([
      {
        route: "coordinator",
        off: "openrouter",
        to: "openai",
        why: "unsupported_input",
      },
    ]);
    expect((await spend()).unpriced).toBe(0);
  });
});

describe("without OpenRouter's key or its attestations, OpenAI serves exactly as before (ORF6)", () => {
  it("with the third attestation missing, as the file stood before ORV13: every route on OpenAI, nothing sent to OpenRouter", async () => {
    const { llm, moves } = founders({ file: unattested() });
    /* oxlint-disable eslint/no-await-in-loop -- One route after another, so their order is known. */
    for (const route of ["reply", "coordinator", "deep"] as const) {
      const { text, error } = await turn(llm, route);
      expect(error).toBeUndefined();
      expect(text).toBe("from openai");
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(openrouterSent).toEqual([]);
    expect(openaiAsked()).toEqual([
      openaiRoutes.reply.model,
      openaiRoutes.coordinator.model,
      openaiRoutes.deep.model,
    ]);
    expect((await moves()).map((move) => move.why)).toEqual([
      "attestation",
      "attestation",
      "attestation",
    ]);
  });

  it("with no key in the environment: OpenAI, and the reason says the key", async () => {
    const { llm, moves } = founders({
      readEnv: (name) =>
        name === "OPENROUTER_API_KEY" ? undefined : keys.get(name),
    });
    const { text } = await turn(llm);
    expect(text).toBe("from openai");
    expect(openrouterSent).toEqual([]);
    expect(openaiAsked()).toEqual([terra]);
    expect(await moves()).toEqual([
      {
        route: "coordinator",
        off: "openrouter",
        to: "openai",
        why: "key_missing",
      },
    ]);
  });
});

describe("the trust page names OpenRouter where it serves the founders, and only there (ORF8)", () => {
  const catalog = buildAdapterCatalog(adapterRegistry);
  const statementOf = (file: ControlPlane) => {
    const effective = buildEffectiveControlPlane({
      file,
      declarations: adapterRegistry.map((definition) => definition.handling),
      layers: [
        {
          source: "env",
          entries: ["us", "au", "in"].map((market) => ({
            path: `markets.${market}.status`,
            value: "internal",
          })),
        },
      ],
    });
    return publicStatement({
      plane: effective.plane,
      policyVersion: effective.version,
      catalog,
      now: Date.parse("2026-11-17T12:00:00Z"),
      production: true,
      envFor: (adapter) =>
        Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"])),
    });
  };

  it("lists it, with the providers behind it, once it serves the founders' three markets", () => {
    const line = statementOf(attested()).vendors.find(
      (vendor) => vendor.adapter === "openrouter"
    );
    expect(line?.markets.toSorted()).toEqual(["au", "in", "us"]);
    expect(line?.handling.processing.note).toContain("Azure");
  });

  it("leaves it off while the third attestation is missing, as the file stood before ORV13", () => {
    expect(
      statementOf(unattested()).vendors.map((vendor) => vendor.adapter)
    ).not.toContain("openrouter");
  });
});
