/**
 * The founders' fallback, in the founder's own design (decision BM3, 2026-11-14): "The open router
 * system has multiple providers, so you can have the fallback system inside the open router
 * itself", then "If everything open router fails, make it fall back to the default router we had
 * from OpenAI." So, in order: Opus 5.5 through OpenRouter, pinned to the providers that serve it
 * with zero retention and falling back between them; only when every Opus provider fails, Sonnet
 * 5.5 there, said on the turn as a degradation; only when everything on OpenRouter fails, OpenAI's
 * own reply route, with no error shown and the move counted for the founders' line (BM4). A
 * content refusal is not a failure, and is never shopped around (section 6).
 *
 * The real composition, gate, adapters and route layer, on the founders' market `us` at `internal`,
 * against a fake OpenRouter and a fake OpenAI. The file leaves the founders off this stack by their
 * choice (BM10), so every case runs on the real config with the switch made
 * (`tests/helpers/founders-on-opus.ts`). Every key here is made up.
 */
import { streamText, tool } from "ai";
import type { LanguageModel } from "ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { openaiRoutes } from "@config/models";
import type { JsonValue } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type {
  ModelObservation,
  RuntimeModel,
  RuntimeModelRequest,
} from "@core/ports/llm";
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
  foundersOnOpus,
  withoutAttestation,
} from "@tests/helpers/founders-on-opus";
import { testQuestion } from "@tests/helpers/questions";
import { fixturePrompts } from "@tests/helpers/registered-text";

const opus = "anthropic/claude-opus-5.5";
const sonnet = "anthropic/claude-sonnet-5.5";
/** Opus 5.5's and Sonnet 5.5's zero-retention providers, read 2026-11-14 (BM2). */
const zeroRetentionPin = {
  zdr: true,
  data_collection: "deny",
  only: ["amazon-bedrock", "google-vertex"],
  allow_fallbacks: true,
};

let openai: FakeOpenai;

beforeAll(async () => {
  openai = await startFakeOpenai();
});

afterAll(async () => {
  await openai.close();
});

interface Sent {
  readonly model: string;
  readonly provider: JsonValue | undefined;
}

/** What OpenRouter is sent, and what it answers each model with. */
let openrouterSent: Sent[] = [];
let openrouterAnswers: (
  model: string,
  init: RequestInit | undefined
) => Promise<Response>;

const sentSchema = z.looseObject({
  model: z.string(),
  stream: z.boolean().optional(),
  provider: z.json().optional(),
});

function answered(model: string, stream: boolean) {
  const text = `from ${model}`;
  return stream
    ? streamResponse(chatStream(model, text))
    : Response.json(chatCompletion(model, text));
}

/** Each model answers, or the given failure, by model. */
function byModel(
  failing: Readonly<Record<string, () => Response>>
): typeof openrouterAnswers {
  return (model, init) => {
    const body = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    const failure = Object.hasOwn(failing, model) ? failing[model] : undefined;
    return Promise.resolve(
      failure ? failure() : answered(model, body.stream === true)
    );
  };
}

const toVendors: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "openrouter.ai") {
    const body = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    openrouterSent.push({ model: body.model, provider: body.provider });
    return openrouterAnswers(body.model, init);
  }
  if (hostname === "api.openai.com") return openai.fetch(input, init);
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

beforeEach(() => {
  openrouterSent = [];
  openrouterAnswers = byModel({});
  openai.requests.length = 0;
  openai.script({ kind: "text", text: "from openai" });
});

/** The third attestation, as an operator records it once they have looked (BM5). */
const noLogging: JsonValue = {
  checked:
    "OpenRouter settings, Observability: Private Input & Output Logging, and every broadcast destination",
  value: "Off",
  by: "This test",
  at: "2026-11-14",
};

const attested = foundersOnOpus({
  "attestations.openrouter-no-logging": noLogging,
});

const keys = new Map([
  ["OPENROUTER_API_KEY", "made-up-openrouter-key"],
  ["OPENAI_API_KEY", "made-up-openai-key"],
]);

/** The founders' market at `internal`, as their running bot has it, with its points kept. */
function founders(
  options: {
    readonly file?: typeof attested;
    readonly readEnv?: (name: string) => string | undefined;
  } = {}
) {
  const points: MetricPoint[] = [];
  const composition = createComposition({
    file: options.file ?? attested,
    registry: adapterRegistry,
    production: false,
    // The test words its own questions and texts as fixtures, which the gate holds here alone
    // (decision PRG95).
    measuredPrompts: fixturePrompts,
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
  return {
    composition,
    llm: composition.stackFor("us", { asDeployment: true }).llm,
    /** The route moves counted so far, as AL22 reads them. */
    moves: async () => {
      await composition.flushObservability();
      return points
        .filter((point) => point.name === "model.route_moved")
        .map((point) => ({
          route: point.labels.route,
          off: point.labels.adapter,
          to: point.labels.result,
          why: point.labels.kind,
        }));
    },
  };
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

/** One reply as a turn drives it: its text, any error the framework heard, and what the turn saw. */
async function reply(
  llm: ReturnType<typeof founders>["llm"],
  turn: Pick<RuntimeModelRequest, "inGroup"> = {}
) {
  const observations: ModelObservation[] = [];
  const binding = await llm.runtimeModel(
    {
      route: "reply",
      ...turn,
      observe: (observation) => observations.push(observation),
    },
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

/** The models OpenRouter was asked for, in order. */
const askedOf = () => openrouterSent.map((sent) => sent.model);

describe("Opus 5.5 first, falling back between its own providers (BM2)", () => {
  it("answers on Opus, pinned to its zero-retention providers with OpenRouter's fallback inside the pin", async () => {
    const { llm, moves } = founders();
    const { text, error } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe(`from ${opus}`);
    expect(openrouterSent).toEqual([
      { model: opus, provider: zeroRetentionPin },
    ]);
    expect(openai.requests).toEqual([]);
    expect(await moves()).toEqual([]);
  });
});

describe("Sonnet 5.5 only when every Opus provider fails (BM3)", () => {
  it("answers on Sonnet, still through OpenRouter and its pin, and says so on the turn", async () => {
    openrouterAnswers = byModel({
      [opus]: () => errorResponse(502, "Provider returned error"),
    });
    const { llm, moves } = founders();
    const { text, error, observations } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe(`from ${sonnet}`);
    // Opus once and once more, as any server error gets, then Sonnet: never anyone outside the pin.
    expect(askedOf()).toEqual([opus, opus, sonnet]);
    for (const sent of openrouterSent)
      expect(sent.provider).toEqual(zeroRetentionPin);
    expect(
      observations.flatMap((observation) =>
        observation.type === "tier_degraded"
          ? [[observation.setting, observation.asked, observation.sent]]
          : []
      )
    ).toContainEqual(["model", opus, sonnet]);
    expect(openai.requests).toEqual([]);
    // Still on OpenRouter, so the route did not move.
    expect(await moves()).toEqual([]);
  });

  it("tries Sonnet when no private endpoint serves Opus, and answers there", async () => {
    openrouterAnswers = byModel({
      [opus]: () =>
        errorResponse(
          404,
          "No endpoints available matching your guardrail restrictions and data policy."
        ),
    });
    const { llm } = founders();
    const { text } = await reply(llm);
    expect(text).toBe(`from ${sonnet}`);
    // One try of Opus: a model nothing private serves is never tried twice (ORA5).
    expect(askedOf()).toEqual([opus, sonnet]);
    expect(openai.requests).toEqual([]);
  });
});

/** The founders' default OpenAI reply route, exactly as before this change: GPT-6.1 Terra. */
const terra = openaiRoutes.reply.model;

/** One reply with every OpenRouter model failing so: what the person and the founders saw. */
async function withEveryModelFailing(failure: () => Response) {
  openrouterAnswers = byModel({ [opus]: failure, [sonnet]: failure });
  const { llm, moves } = founders();
  const { text, error } = await reply(llm);
  return {
    text,
    error,
    asked: askedOf(),
    outsideThePin: openrouterSent.filter(
      (sent) =>
        JSON.stringify(sent.provider) !== JSON.stringify(zeroRetentionPin)
    ),
    openai: openai.requests.map((request) => request.body.model),
    moves: await moves(),
  };
}

/** OpenAI's answer with no error shown, every OpenRouter call inside the pin, and the move counted. */
const movedToOpenai = (why: string, asked: readonly string[]) => ({
  text: "from openai",
  error: undefined,
  asked,
  outsideThePin: [],
  openai: [terra],
  moves: [{ route: "reply", off: "openrouter", to: "openai", why }],
});

describe("OpenAI's own reply route when everything on OpenRouter fails (BM3, BM4)", () => {
  it("on 402, out of credit, at once and without trying Sonnet on the same account", async () => {
    expect(
      await withEveryModelFailing(() =>
        errorResponse(
          402,
          "Insufficient credits. Add more using https://openrouter.ai/credits"
        )
      )
    ).toEqual(movedToOpenai("out_of_credit", [opus]));
  });

  it("on 401, a key it refused", async () => {
    expect(
      await withEveryModelFailing(() =>
        errorResponse(401, "No auth credentials found")
      )
    ).toEqual(movedToOpenai("key_refused", [opus]));
  });

  it("on 403 about the key, which is no content refusal", async () => {
    expect(
      await withEveryModelFailing(() => errorResponse(403, "Key is disabled"))
    ).toEqual(movedToOpenai("key_refused", [opus]));
  });

  it("on an outage, once Opus and Sonnet have each had their two tries", async () => {
    expect(
      await withEveryModelFailing(() =>
        errorResponse(503, "Service temporarily unavailable")
      )
    ).toEqual(movedToOpenai("outage", [opus, opus, sonnet, sonnet]));
  });

  it("when no private endpoint serves either model", async () => {
    expect(
      await withEveryModelFailing(() =>
        errorResponse(
          404,
          "No endpoints found matching your data policy (Zero data retention). Configure: https://openrouter.ai/settings/privacy"
        )
      )
    ).toEqual(movedToOpenai("no_private_endpoint", [opus, sonnet]));
  });

  it("when nothing in the pin takes the call", async () => {
    expect(
      await withEveryModelFailing(() =>
        errorResponse(
          404,
          "No endpoints found that can handle the requested parameters."
        )
      )
    ).toEqual(movedToOpenai("no_routed_endpoint", [opus, sonnet]));
  });

  it("when OpenRouter hangs, at half the reply's time, with the rest left for OpenAI", async () => {
    openrouterAnswers = (_model, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The call was aborted.", "AbortError"));
        });
      });
    const quick = foundersOnOpus({
      "attestations.openrouter-no-logging": noLogging,
      "markets.us.overrides.llm.routes.openrouter.reply": {
        budgetMs: 1600,
        firstOutputMs: 600,
      },
    });
    const { llm, moves } = founders({ file: quick });
    const { text, error } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(await moves()).toEqual([
      { route: "reply", off: "openrouter", to: "openai", why: "timed_out" },
    ]);
  });

  it("on a call a caller completes on the reply route, the same way", async () => {
    openrouterAnswers = byModel({
      [opus]: () => errorResponse(402, "Insufficient credits."),
    });
    const { llm, moves } = founders();
    const result = await llm.complete(
      {
        route: "reply",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        // A founder's own chat, as every caller now states it (MFV3).
        inGroup: false,
      },
      ctl()
    );
    expect(result.text).toBe("from openai");
    expect(await moves()).toEqual([
      { route: "reply", off: "openrouter", to: "openai", why: "out_of_credit" },
    ]);
  });
});

describe("a policy that keeps OpenRouter off moves the route before anything is sent (BM4, BM5)", () => {
  it("with the third attestation missing: OpenAI answers, and nothing reaches OpenRouter", async () => {
    // The switch made and the third attestation taken out, as the file stood before ORV13. This
    // case was re-baselined in the open, since the file now holds all three.
    const { llm, moves } = founders({
      file: withoutAttestation("openrouter-no-logging", foundersOnOpus()),
    });
    const { text, error } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(openrouterSent).toEqual([]);
    expect(await moves()).toEqual([
      { route: "reply", off: "openrouter", to: "openai", why: "attestation" },
    ]);
  });

  it("with no key in the environment: OpenAI answers, and the reason says the key", async () => {
    const { llm, moves } = founders({
      readEnv: (name) =>
        name === "OPENROUTER_API_KEY" ? undefined : keys.get(name),
    });
    const { text } = await reply(llm);
    expect(text).toBe("from openai");
    expect(openrouterSent).toEqual([]);
    expect(await moves()).toEqual([
      { route: "reply", off: "openrouter", to: "openai", why: "key_missing" },
    ]);
  });
});

describe("a refusal is not a failure (section 6)", () => {
  it("ends the turn when OpenRouter's moderation declines the message, and never shops it to OpenAI", async () => {
    openrouterAnswers = byModel({
      [opus]: () =>
        errorResponse(
          403,
          `${opus} requires moderation on OpenRouter. Your input was flagged for "violence".`
        ),
    });
    const { llm, moves } = founders();
    const { text, error } = await reply(llm);
    expect(text).toBeUndefined();
    expect(error).toMatchObject({ reason: "refused" });
    expect(askedOf()).toEqual([opus]);
    expect(openai.requests).toEqual([]);
    expect(await moves()).toEqual([]);
  });
});

describe("a group chat never reaches OpenRouter (BV1)", () => {
  // The room's words ride in a group's turn, and the founders' best model is for their own chats.
  it("answers a founder's group on OpenAI's own reply route, with OpenRouter ready and nothing sent to it", async () => {
    const { llm, moves } = founders();
    const { text, error } = await reply(llm, { inGroup: true });
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(openrouterSent).toEqual([]);
    expect(openai.requests.map((request) => request.body.model)).toEqual([
      terra,
    ]);
    // Nothing moved: OpenAI is a group's first adapter, not a fallback.
    expect(await moves()).toEqual([]);
  });

  it("still answers the founders' own chat on Opus beside it", async () => {
    const { llm } = founders();
    expect((await reply(llm, { inGroup: false })).text).toBe(`from ${opus}`);
    expect(askedOf()).toEqual([opus]);
  });
});

/**
 * A streamed answer whose first words go at once and whose rest, or something in its place, goes
 * `laterMs` after, failing as a real response body does once its request is aborted.
 */
function startedThen(
  model: string,
  init: RequestInit | undefined,
  laterMs: number,
  rest?: string
) {
  const [processing = "", firstWords = "", ...after] = chatStream(
    model,
    `from ${model}`
  ).split(/(?<=\n\n)/u);
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        const signal = init?.signal;
        signal?.addEventListener(
          "abort",
          () => {
            try {
              controller.error(signal.reason);
            } catch {
              // Already closed.
            }
          },
          { once: true }
        );
        controller.enqueue(encoder.encode(processing + firstWords));
        await new Promise((resolve) => {
          setTimeout(resolve, laterMs);
        });
        if (signal?.aborted) return;
        controller.enqueue(encoder.encode(rest ?? after.join("")));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } }
  );
}

describe("a reply that began in time is Opus's to finish (BV2)", () => {
  // The chain gives OpenRouter half the reply's time to begin. A reply is held until it is whole,
  // so that half once covered all of it, and a long answer already coming was thrown away.
  it("is never thrown away for OpenAI's once its first words came, however long the rest takes", async () => {
    openrouterAnswers = (model, init) =>
      Promise.resolve(startedThen(model, init, 1200));
    const quick = foundersOnOpus({
      "attestations.openrouter-no-logging": noLogging,
      "markets.us.overrides.llm.routes.openrouter.reply": {
        budgetMs: 2000,
        firstOutputMs: 800,
      },
    });
    const { llm, moves } = founders({ file: quick });
    const { text, error } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe(`from ${opus}`);
    expect(askedOf()).toEqual([opus]);
    expect(openai.requests).toEqual([]);
    expect(await moves()).toEqual([]);
  });
});

describe("a reply begun and then lost still reaches OpenAI (BV2)", () => {
  // Nothing of a held reply reaches the person until it is whole, so one that began and then failed
  // late, on every model OpenRouter has, leaves OpenAI the whole of its time, never just what is left.
  it("moves to OpenAI with no error shown when everything on OpenRouter began and then failed", async () => {
    openrouterAnswers = (model, init) =>
      Promise.resolve(startedThen(model, init, 1500, failedMidStream(model)));
    const quick = foundersOnOpus({
      "attestations.openrouter-no-logging": noLogging,
      "markets.us.overrides.llm.routes.openrouter.reply": {
        budgetMs: 2000,
        firstOutputMs: 800,
      },
    });
    const { llm, moves } = founders({ file: quick });
    const { text, error } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(askedOf()[0]).toBe(opus);
    expect(openai.requests.map((request) => request.body.model)).toEqual([
      terra,
    ]);
    expect((await moves()).map((move) => [move.off, move.to])).toEqual([
      ["openrouter", "openai"],
    ]);
  });
});

describe("a reply that turns to tools on Opus has its tools route's time (BV2)", () => {
  // A reply that says it needs tools runs again with them on OpenRouter's coordinator table. That
  // run had only what was left of the reply's own budget, so a slow first tool call failed the turn
  // with no time left for OpenAI: it now has its own route's budget, as a lone adapter's run does.
  it("lets the run with tools answer after the reply's budget, with nothing failed or moved", async () => {
    openrouterAnswers = (model, init) => {
      const body = z
        .looseObject({ tools: z.array(z.unknown()).optional() })
        .parse(JSON.parse(z.string().parse(init?.body)));
      return Promise.resolve(
        (body.tools?.length ?? 0) > 0
          ? startedThen(
              model,
              init,
              2500,
              toolCallStream(model, "kept_results", "{}")
            )
          : streamResponse(chatStream(model, "[[work]]"))
      );
    };
    const quick = foundersOnOpus({
      "attestations.openrouter-no-logging": noLogging,
      "markets.us.overrides.llm.routes.openrouter.reply": {
        budgetMs: 2000,
        firstOutputMs: 800,
      },
      "markets.us.overrides.llm.routes.openrouter.coordinator": {
        budgetMs: 6000,
        firstOutputMs: 4000,
      },
    });
    const { llm, moves } = founders({ file: quick });
    const binding = await llm.runtimeModel({ route: "reply" }, ctl());
    let error: unknown;
    const result = streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
      tools: {
        kept_results: tool({
          description: "What was kept.",
          inputSchema: z.object({}),
        }),
      },
      onError: ({ error: cause }) => {
        error = cause;
      },
    });
    const called = await Promise.resolve(result.toolCalls).then(
      (calls) => calls.map((call) => call.toolName),
      () => []
    );
    expect(error).toBeUndefined();
    expect(called).toEqual(["kept_results"]);
    expect(askedOf()).toEqual([opus, opus]);
    expect(openai.requests).toEqual([]);
    expect(await moves()).toEqual([]);
  });
});

/**
 * OpenRouter's documented error inside a stream it began with a 200: an `error` beside the chunk,
 * and `finish_reason: "error"`.
 */
function failedMidStream(model: string) {
  return `data: ${JSON.stringify({
    id: "gen-fake-failed",
    provider: "Amazon Bedrock",
    model,
    object: "chat.completion.chunk",
    created: 1_794_560_000,
    error: {
      code: "server_error",
      message: "Provider disconnected unexpectedly",
    },
    choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
  })}\n\ndata: [DONE]\n\n`;
}

describe("OpenRouter's error inside a stream it began (BV3)", () => {
  it("is a failure and never a cut-off reply: Opus once more, then Sonnet answers whole", async () => {
    openrouterAnswers = (model, init) =>
      Promise.resolve(
        model === opus
          ? startedThen(model, init, 0, failedMidStream(model))
          : answered(model, true)
      );
    const { llm, moves } = founders();
    const { text, error, observations } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe(`from ${sonnet}`);
    expect(askedOf()).toEqual([opus, opus, sonnet]);
    expect(
      observations.flatMap((observation) =>
        observation.type === "tier_degraded"
          ? [[observation.setting, observation.asked, observation.sent]]
          : []
      )
    ).toContainEqual(["model", opus, sonnet]);
    expect(openai.requests).toEqual([]);
    expect(await moves()).toEqual([]);
  });

  it("moves to OpenAI with no error shown when every model fails so, and the founders hear why", async () => {
    openrouterAnswers = (model, init) =>
      Promise.resolve(startedThen(model, init, 0, failedMidStream(model)));
    const { llm, moves } = founders();
    const { text, error } = await reply(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(askedOf()).toEqual([opus, opus, sonnet, sonnet]);
    expect(openai.requests.map((request) => request.body.model)).toEqual([
      terra,
    ]);
    expect(await moves()).toEqual([
      { route: "reply", off: "openrouter", to: "openai", why: "outage" },
    ]);
  });
});

describe("a quick question never reaches OpenRouter (BV4)", () => {
  // Every quick question in the tree names its family. One that did not was asked of every adapter
  // any route names, so OpenAI failing handed it to OpenRouter: it is asked on its own route now.
  it("asks one with no family on its own route's chain, so OpenAI failing never hands it on", async () => {
    openai.script({ kind: "http", status: 503 });
    const { llm } = founders();
    await expect(
      llm.decide(
        {
          route: "triage",
          input: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
          questions: [
            testQuestion({ id: "q", kind: "predicate", prompt: "Is it?" }),
          ],
        },
        ctl()
      )
    ).rejects.toBeInstanceOf(Error);
    expect(openai.requests.length).toBeGreaterThan(0);
    expect(openrouterSent).toEqual([]);
  });
});
