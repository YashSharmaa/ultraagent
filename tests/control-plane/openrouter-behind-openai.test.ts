/**
 * The founders on OpenAI direct, with OpenRouter behind it and the same models (decisions ORV9 to
 * ORV14; the founder, 2026-11-17, about 19:25 IST: "Open router. Now let's make it as a fallback
 * system. Let's keep OpenAI as the primary"). The real file as it stands, which names
 * `openrouter-fallback` as the internal stack of `in`, `au` and `us` and holds all three of the
 * adapter's attestations, through the real composition, gate, adapters and route layer, on the
 * founders' market `us` at `internal`, against a fake OpenAI and a fake OpenRouter. Each case is one
 * way OpenAI cannot answer, or one of our own safeguards asked to hold. Every key is made up.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { openaiRoutes } from "@config/models";
import { alertRules } from "@config/settings";
import { publicStatement } from "@core/compliance/public-record";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, LlmRoute } from "@core/control-plane/types";
import type { OverrideEntry } from "@core/control-plane/overrides";
import type { Ctl } from "@core/ports/common";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { MetricPoint } from "@core/ports/telemetry";
import { evaluateAlerts, pagesNow } from "@core/telemetry/alerts";
import type {
  AlertEvent,
  AlertMeasure,
  AlertState,
} from "@core/telemetry/alerts";
import { readEverySignoff } from "@tests/helpers/compliance";
import {
  chatStream,
  errorResponse,
  streamResponse,
} from "@tests/helpers/fake-openrouter";
import {
  startFakeOpenai,
  textStreamEvents,
  toolStreamEvents,
} from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import {
  foundersOnTheirOwnStack,
  withoutAttestation,
} from "@tests/helpers/founders-on-opus";
import { planeWith } from "../../scripts/lib/model-swap";
import {
  keepAttestationDaysAsWritten,
  madeUpAttestations,
} from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const terra = openaiRoutes.coordinator.model;
const luna = "gpt-6-luna";
/** The route's own fallback on OpenAI, tried before OpenRouter on a failure of the model's. */
const coordinatorBehind = openaiRoutes.coordinator.fallbacks?.[0] ?? "";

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
});
type Sent = z.infer<typeof sentSchema>;

interface Asked {
  readonly model: string;
  readonly at: number;
  aborted: boolean;
}
let openrouterAsked: Asked[] = [];
let openaiAsked: Asked[] = [];
let openrouterAnswers: (
  sent: Sent,
  init: RequestInit | undefined
) => Promise<Response>;
/** A test's own answer for OpenAI's call, or nothing to let the fake server answer as scripted. */
let openaiAnswers: (
  sent: Sent,
  init: RequestInit | undefined,
  index: number
) => Promise<Response> | undefined;

function noted(list: Asked[], sent: Sent, init: RequestInit | undefined) {
  const asked: Asked = { model: sent.model, at: Date.now(), aborted: false };
  init?.signal?.addEventListener("abort", () => {
    asked.aborted = true;
  });
  list.push(asked);
}

const toVendors: typeof fetch = (input, init) => {
  const { hostname, pathname } = new URL(
    input instanceof Request ? input.url : input
  );
  if (hostname === "openrouter.ai") {
    const sent = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    noted(openrouterAsked, sent, init);
    return openrouterAnswers(sent, init);
  }
  if (hostname === "api.openai.com") {
    if (pathname.endsWith("/responses")) {
      const sent = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
      noted(openaiAsked, sent, init);
      const own = openaiAnswers(sent, init, openaiAsked.length - 1);
      if (own) return own;
    }
    return openai.fetch(input, init);
  }
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

beforeEach(() => {
  openrouterAsked = [];
  openaiAsked = [];
  openrouterAnswers = (sent) =>
    Promise.resolve(streamResponse(chatStream(sent.model, "from openrouter")));
  openaiAnswers = () => undefined;
  openai.requests.length = 0;
  openai.script({ kind: "text", text: "from openai" });
});

/** OpenAI's stream as these events, which then breaks off as a dropped connection does. */
function cutOff(events: readonly string[]) {
  const encoder = new TextEncoder();
  let sent = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = events[sent];
        sent += 1;
        if (next === undefined) {
          controller.error(new TypeError("terminated"));
          return;
        }
        controller.enqueue(encoder.encode(next));
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}

/** Answers after `ms`, unless the caller stops waiting first. */
function after(
  ms: number,
  init: RequestInit | undefined,
  answer: () => Promise<Response> | Response
) {
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(answer());
    }, ms);
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("The call was aborted.", "AbortError"));
    });
  });
}

/** OpenAI's own answer as a stream, made here rather than by the fake server. */
function openaiText(model: string, text = "from openai") {
  return new Response(textStreamEvents(model, text).join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/** OpenAI's 429 when the organisation's credit is gone, as its API words it. */
const quotaGone: FakeReply = {
  kind: "http",
  status: 429,
  body: {
    error: {
      message:
        "You exceeded your current quota, please check your plan and billing details.",
      type: "insufficient_quota",
      param: null,
      code: "insufficient_quota",
    },
  },
};

const keys = new Map([
  ["OPENROUTER_API_KEY", "made-up-openrouter-key"],
  ["OPENAI_API_KEY", "made-up-openai-key"],
]);

/** What these points add up to for one name and one adapter. */
function sum(all: readonly MetricPoint[], name: string, adapter: string) {
  return all
    .filter((point) => point.name === name && point.labels.adapter === adapter)
    .reduce((total, point) => total + point.value, 0);
}

/** The founders' market at `internal`, as their running bot composes it, with what it kept. */
function founders(
  options: {
    readonly file?: ControlPlane;
    readonly readEnv?: (name: string) => string | undefined;
    readonly rows?: readonly OverrideEntry[];
  } = {}
) {
  const points: MetricPoint[] = [];
  const accountFailures: string[] = [];
  const composition = createComposition({
    file: options.file ?? controlPlane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: toVendors,
    readEnv: options.readEnv ?? ((name) => keys.get(name)),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve(
        options.rows ?? [{ path: "markets.us.status", value: "internal" }]
      ),
    onAccountFailure: (adapter) => {
      accountFailures.push(adapter);
    },
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  const flushed = async () => {
    await composition.flushObservability();
    return points;
  };
  return {
    llm: composition.stackFor("us", { asDeployment: true }).llm,
    accountFailures,
    moves: async () =>
      (await flushed())
        .filter((point) => point.name === "model.route_moved")
        .map((point) => ({
          route: point.labels.route,
          off: point.labels.adapter,
          to: point.labels.result,
          why: point.labels.kind,
        })),
    spend: async () => {
      const all = await flushed();
      return {
        openaiMicros: sum(all, "cost.spend_micros", "openai"),
        openrouterMicros: sum(all, "cost.spend_micros", "openrouter"),
        unpriced:
          sum(all, "cost.unknown_count", "openai") +
          sum(all, "cost.unknown_count", "openrouter"),
      };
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

/** One call on a route as a turn drives it: its text, every error the framework heard, and more. */
async function turn(
  llm: ReturnType<typeof founders>["llm"],
  route: LlmRoute = "coordinator"
) {
  const observations: ModelObservation[] = [];
  const started = Date.now();
  const binding = await llm.runtimeModel(
    { route, observe: (observation) => observations.push(observation) },
    ctl()
  );
  const errors: unknown[] = [];
  const result = streamText({
    model: driven(binding.model),
    prompt: "hi",
    maxRetries: 0,
    onError: ({ error }) => {
      errors.push(error);
    },
  });
  const text = await Promise.resolve(result.text).then(
    (said) => said,
    () => undefined
  );
  return {
    text,
    errors,
    ms: Date.now() - started,
    failedOver: observations.flatMap((observation) =>
      observation.type === "failover" ? [observation.reason] : []
    ),
    degraded: observations.flatMap((observation) =>
      observation.type === "tier_degraded" ? [observation.sent] : []
    ),
  };
}

const modelsOf = (list: readonly Asked[]) => list.map((asked) => asked.model);

/** The coordinator's own deadlines on OpenAI made short, so a test can wait them out. */
function quick(times: {
  readonly budgetMs: number;
  readonly firstOutputMs: number;
  readonly hedgeAfterMs: number;
}) {
  return planeWith(controlPlane, [
    ["markets.us.overrides.llm.routes.openai.coordinator", times],
  ]);
}

describe("as the file stands, OpenAI answers every route exactly as before (ORV11)", () => {
  it("names openrouter-fallback in the founders' three markets, OpenAI first on the five routes", () => {
    const served = buildEffectiveControlPlane({
      file: controlPlane,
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
    }).plane;
    for (const market of ["us", "au", "in"]) {
      expect([market, served.markets[market]?.stack]).toEqual([
        market,
        "openrouter-fallback",
      ]);
    }
    expect(
      controlPlane.stacks["openrouter-fallback"]?.llm.routeAdapters
    ).toEqual({
      reply: ["openai", "openrouter"],
      coordinator: ["openai", "openrouter"],
      deep: ["openai", "openrouter"],
      vision: ["openai", "openrouter"],
      // The fallback routes round: memory passed its eval on both (MFA3).
      memory: ["openai", "openrouter"],
    });
    expect(controlPlane.stacks["openrouter-fallback"]?.internalOnly).toBe(true);
  });

  it("rests on the third attestation, which the operator records from their own account", () => {
    expect(controlPlane.attestations["openrouter-no-logging"]).toMatchObject({
      value: "Off",
      at: madeUpAttestations["openrouter-no-logging"].at,
    });
  });

  it.each(["reply", "coordinator", "deep"] as const)(
    "%s goes to OpenAI alone, with the very request the founders' own stack sent, and OpenRouter hears nothing",
    async (route) => {
      const { llm, moves } = founders();
      const { text, errors } = await turn(llm, route);
      expect(errors).toEqual([]);
      expect(text).toBe("from openai");
      expect(openrouterAsked).toEqual([]);
      expect(await moves()).toEqual([]);
      const sentHere = openai.requests.map((request) => request.body);
      openai.requests.length = 0;
      await turn(founders({ file: foundersOnTheirOwnStack() }).llm, route);
      expect(sentHere).toEqual(openai.requests.map((request) => request.body));
    }
  );

  it("the browser worker has nothing behind it on OpenRouter: when OpenAI cannot answer, the step fails as it does today", async () => {
    openai.script({ kind: "http", status: 401 });
    const { text, errors } = await turn(founders().llm, "browserWorker");
    expect(text ?? "").toBe("");
    expect(errors).toHaveLength(1);
    expect(openrouterAsked).toEqual([]);
  });

  it("compaction has nothing behind it on OpenRouter: when OpenAI cannot answer, the summary fails as it does today", async () => {
    openai.script({ kind: "http", status: 401 });
    await expect(
      founders().llm.complete(
        {
          route: "compaction",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        },
        ctl()
      )
    ).rejects.toThrow("No model on this route answered");
    expect(openrouterAsked).toEqual([]);
  });
});

/** One coordinator turn with OpenAI failing so every time: what the person and founders saw. */
async function withOpenaiFailing(reply: FakeReply, file?: ControlPlane) {
  openai.script(reply);
  const { llm, moves, spend, accountFailures } = founders({ file });
  const seen = await turn(llm);
  return {
    ...seen,
    openai: modelsOf(openaiAsked),
    openrouter: modelsOf(openrouterAsked),
    moves: await moves(),
    spend: await spend(),
    accountFailures,
  };
}

/** OpenRouter's answer with the same model, no error shown, the turn tagged and the move counted. */
function answeredBehind(why: string, openaiTried: readonly string[]) {
  return {
    text: "from openrouter",
    errors: [],
    openai: openaiTried,
    openrouter: [`openai/${terra}`],
    moves: [{ route: "coordinator", off: "openai", to: "openrouter", why }],
  };
}

describe("every way OpenAI cannot answer moves the call to OpenRouter's same model, unseen (ORV12)", () => {
  it("credit gone (insufficient_quota): at once, without the route's other model, and nothing charged to OpenAI", async () => {
    const seen = await withOpenaiFailing(quotaGone);
    // The account's failure, so no other OpenAI model can help: one call, then OpenRouter.
    expect(seen).toMatchObject(answeredBehind("out_of_credit", [terra]));
    expect(seen.failedOver).toEqual(["billing"]);
    expect(seen.spend.openaiMicros).toBe(0);
    expect(seen.spend.openrouterMicros).toBeGreaterThan(0);
    expect(seen.spend.unpriced).toBe(0);
    // The account path hears it, which is AL6's one page for the cause.
    expect(new Set(seen.accountFailures)).toEqual(new Set(["openai"]));
  });

  it("a 401 on the key: at once, said as the key", async () => {
    const seen = await withOpenaiFailing({ kind: "http", status: 401 });
    expect(seen).toMatchObject(answeredBehind("key_refused", [terra]));
  });

  it("a 403 on the key: at once, said as the key", async () => {
    const seen = await withOpenaiFailing({ kind: "http", status: 403 });
    expect(seen).toMatchObject(answeredBehind("key_refused", [terra]));
  });

  it("an outage: OpenAI's two tries at its model and two at the route's own fallback, then OpenRouter", async () => {
    const seen = await withOpenaiFailing({ kind: "http", status: 503 });
    expect(seen).toMatchObject(
      answeredBehind("outage", [
        terra,
        terra,
        coordinatorBehind,
        coordinatorBehind,
      ])
    );
    expect(seen.spend.openaiMicros).toBe(0);
  });

  it("a 429 that outlasts the route's patience: the same order, said as a rate limit", async () => {
    const seen = await withOpenaiFailing({
      kind: "http",
      status: 429,
      body: {
        error: {
          message: "Rate limit reached for requests",
          type: "requests",
          code: "rate_limit_exceeded",
        },
      },
    });
    expect(seen).toMatchObject(
      answeredBehind("rate_limited", [
        terra,
        terra,
        coordinatorBehind,
        coordinatorBehind,
      ])
    );
  });

  it("a model OpenAI no longer serves: the route's own fallback on OpenAI answers first, and OpenRouter is not asked", async () => {
    openai.script({
      kind: "from_request",
      reply: (request) =>
        request.body.model === terra
          ? {
              kind: "http",
              status: 404,
              body: {
                error: {
                  message: `The model \`${terra}\` does not exist or you do not have access to it.`,
                  type: "invalid_request_error",
                  code: "model_not_found",
                },
              },
            }
          : { kind: "text", text: "from openai" },
    });
    const { llm, moves } = founders();
    const seen = await turn(llm);
    expect(seen.text).toBe("from openai");
    expect(seen.errors).toEqual([]);
    expect(modelsOf(openaiAsked)).toEqual([terra, coordinatorBehind]);
    expect(seen.degraded).toEqual([coordinatorBehind]);
    expect(openrouterAsked).toEqual([]);
    expect(await moves()).toEqual([]);
  });

  it("no model of the route served on OpenAI: OpenRouter answers with the route's own model", async () => {
    const seen = await withOpenaiFailing({
      kind: "http",
      status: 404,
      body: {
        error: {
          message: "The model does not exist or you do not have access to it.",
          type: "invalid_request_error",
          code: "model_not_found",
        },
      },
    });
    expect(seen).toMatchObject(
      answeredBehind("outage", [terra, coordinatorBehind])
    );
  });

  it("a hang: OpenRouter answers inside the route's one budget, and every OpenAI call is stopped first", async () => {
    openai.script({ kind: "hang" });
    const { llm, moves } = founders({
      file: quick({ budgetMs: 4000, firstOutputMs: 1500, hedgeAfterMs: 600 }),
    });
    const seen = await turn(llm);
    expect(seen.errors).toEqual([]);
    expect(seen.text).toBe("from openrouter");
    expect(seen.ms).toBeLessThan(4000 + 600);
    expect(openaiAsked.length).toBeGreaterThan(0);
    expect(openaiAsked.every((asked) => asked.aborted)).toBe(true);
    expect(modelsOf(openrouterAsked)).toEqual([`openai/${terra}`]);
    expect(
      openaiAsked.every((asked) => asked.at <= (openrouterAsked[0]?.at ?? 0))
    ).toBe(true);
    expect((await moves()).map((move) => move.why)).toEqual(["timed_out"]);
  });

  it("a stream cut off before any word: tried again, then OpenRouter, with nothing shown", async () => {
    openaiAnswers = (sent) =>
      Promise.resolve(cutOff(textStreamEvents(sent.model, "").slice(0, 2)));
    const { llm, moves } = founders();
    const seen = await turn(llm);
    expect(seen.errors).toEqual([]);
    expect(seen.text).toBe("from openrouter");
    expect(modelsOf(openrouterAsked)).toEqual([`openai/${terra}`]);
    expect((await moves()).map((move) => move.why)).toEqual(["outage"]);
  });

  it("a stream cut off after its first words: those words were let go, so it ends as on main, once (known issue)", async () => {
    openaiAnswers = (sent) =>
      Promise.resolve(
        cutOff(textStreamEvents(sent.model, "from openai, cut", 3).slice(0, 5))
      );
    const { llm } = founders();
    const seen = await turn(llm);
    openaiAnswers = (sent) =>
      Promise.resolve(
        cutOff(textStreamEvents(sent.model, "from openai, cut", 3).slice(0, 5))
      );
    const before = await turn(
      founders({ file: foundersOnTheirOwnStack() }).llm
    );
    expect(seen.errors).toHaveLength(1);
    expect(endedWith(seen.errors)).toEqual(endedWith(before.errors));
    expect(openrouterAsked).toEqual([]);
  });

  it("a tool call cut off mid-stream: never run, and OpenRouter answers the turn", async () => {
    openaiAnswers = (sent) =>
      Promise.resolve(
        cutOff(
          toolStreamEvents(sent.model, "time_at", '{"show_in":"Tok').slice(0, 3)
        )
      );
    const { llm } = founders();
    const ran: string[] = [];
    const binding = await llm.runtimeModel({ route: "coordinator" }, ctl());
    const errors: unknown[] = [];
    const result = streamText({
      model: driven(binding.model),
      prompt: "what time is it in Tokyo",
      maxRetries: 0,
      stopWhen: ({ steps }) => steps.length >= 3,
      onError: ({ error }) => {
        errors.push(error);
      },
      tools: {
        time_at: {
          description: "Work out a time.",
          inputSchema: z.object({ show_in: z.string() }),
          execute: ({ show_in: place }: { show_in: string }) => {
            ran.push(place);
            return Promise.resolve("10:00");
          },
        },
      },
    });
    expect(await result.text).toBe("from openrouter");
    expect(errors).toEqual([]);
    expect(ran).toEqual([]);
  });
});

describe("a fallen-over turn runs nothing twice (ORV12)", () => {
  it("a tool OpenAI's step ran is not run again when OpenRouter takes the next step", async () => {
    openaiAnswers = (sent, _init, index) =>
      index === 0
        ? Promise.resolve(
            new Response(
              toolStreamEvents(
                sent.model,
                "time_at",
                '{"show_in":"Tokyo"}'
              ).join(""),
              { status: 200, headers: { "content-type": "text/event-stream" } }
            )
          )
        : Promise.resolve(errorResponse(401, "Incorrect API key provided"));
    const { llm, spend } = founders();
    const ran: string[] = [];
    const binding = await llm.runtimeModel({ route: "coordinator" }, ctl());
    const result = streamText({
      model: driven(binding.model),
      prompt: "what time is it in Tokyo",
      maxRetries: 0,
      stopWhen: ({ steps }) => steps.length >= 3,
      tools: {
        time_at: {
          description: "Work out a time.",
          inputSchema: z.object({ show_in: z.string() }),
          execute: ({ show_in: place }: { show_in: string }) => {
            ran.push(place);
            return Promise.resolve("10:00");
          },
        },
      },
    });
    expect(await result.text).toBe("from openrouter");
    expect(ran).toEqual(["Tokyo"]);
    expect(modelsOf(openrouterAsked)).toEqual([`openai/${terra}`]);
    // OpenAI's first step was answered and charged once; OpenRouter's step once.
    const spent = await spend();
    expect(spent.unpriced).toBe(0);
  });

  it("a whole tool call from OpenAI is run at most once, even when its stream then breaks", async () => {
    openaiAnswers = (sent, _init, index) =>
      index === 0
        ? Promise.resolve(
            cutOff(
              toolStreamEvents(
                sent.model,
                "time_at",
                '{"show_in":"Tokyo"}'
              ).slice(0, 5)
            )
          )
        : undefined;
    const { llm } = founders();
    const ran: string[] = [];
    const binding = await llm.runtimeModel({ route: "coordinator" }, ctl());
    const result = streamText({
      model: driven(binding.model),
      prompt: "what time is it in Tokyo",
      maxRetries: 0,
      stopWhen: ({ steps }) => steps.length >= 3,
      tools: {
        time_at: {
          description: "Work out a time.",
          inputSchema: z.object({ show_in: z.string() }),
          execute: ({ show_in: place }: { show_in: string }) => {
            ran.push(place);
            return Promise.resolve("10:00");
          },
        },
      },
    });
    await Promise.resolve(result.text).catch(() => undefined);
    expect(ran.length).toBeLessThanOrEqual(1);
  });
});

describe("OpenAI slow but not failing keeps the call (ORV9)", () => {
  it("waits for a reply's first word as long as OpenAI alone would (8 s), not an even split of 15 s", async () => {
    // Every OpenAI copy, the first and its hedge, starts to answer 7.8 s after it was asked: past
    // half the reply's 15 s, inside its own 8 s for a first word.
    openaiAnswers = (sent, init) =>
      after(7800, init, () => openaiText(sent.model));
    const { llm, moves } = founders();
    const seen = await turn(llm, "reply");
    expect(seen.errors).toEqual([]);
    expect(seen.text).toBe("from openai");
    expect(openrouterAsked).toEqual([]);
    expect(await moves()).toEqual([]);
  }, 20_000);

  it("takes OpenAI's answer past its hedge line, and never asks OpenRouter", async () => {
    openaiAnswers = (sent, init) =>
      after(900, init, () => openaiText(sent.model));
    const { llm, moves } = founders({
      file: quick({ budgetMs: 6000, firstOutputMs: 3000, hedgeAfterMs: 300 }),
    });
    const seen = await turn(llm);
    expect(seen.text).toBe("from openai");
    expect(seen.ms).toBeLessThan(900 + 600);
    expect(openrouterAsked).toEqual([]);
    expect(await moves()).toEqual([]);
  });

  it("returns to OpenAI on the very next call once it answers again", async () => {
    openaiAnswers = (_sent, _init, index) =>
      index === 0
        ? Promise.resolve(errorResponse(401, "Incorrect API key provided"))
        : undefined;
    const { llm } = founders();
    expect((await turn(llm)).text).toBe("from openrouter");
    expect((await turn(llm)).text).toBe("from openai");
    expect((await turn(llm, "reply")).text).toBe("from openai");
    expect(openrouterAsked).toHaveLength(1);
  });
});

describe("the hedge and the fallback never both answer (ORV12)", () => {
  it("lets OpenAI's hedge copy answer when the first copy fails, and asks OpenRouter nothing", async () => {
    openaiAnswers = (sent, init, index) =>
      index === 0
        ? after(400, init, () => errorResponse(503, "Service unavailable"))
        : after(300, init, () => openaiText(sent.model, "from the hedge"));
    const { llm, spend } = founders({
      file: quick({ budgetMs: 6000, firstOutputMs: 3000, hedgeAfterMs: 200 }),
    });
    const seen = await turn(llm);
    expect(seen.errors).toEqual([]);
    expect(seen.text).toBe("from the hedge");
    expect(openrouterAsked).toEqual([]);
    expect((await spend()).openrouterMicros).toBe(0);
  });

  it("asks OpenRouter once, after every OpenAI copy has ended, when they all fail", async () => {
    openaiAnswers = (_sent, init) =>
      after(300, init, () => errorResponse(503, "Service unavailable"));
    const { llm } = founders({
      file: quick({ budgetMs: 8000, firstOutputMs: 3000, hedgeAfterMs: 200 }),
    });
    const seen = await turn(llm);
    expect(seen.text).toBe("from openrouter");
    expect(openrouterAsked).toHaveLength(1);
    expect(
      openaiAsked.every((asked) => asked.at <= (openrouterAsked[0]?.at ?? 0))
    ).toBe(true);
  });
});

describe("an answer from OpenRouter as another model is never used (ORV2, ORV12)", () => {
  it("refuses it, and the route's next model there answers as itself", async () => {
    openai.script(quotaGone);
    openrouterAnswers = (sent) =>
      Promise.resolve(
        streamResponse(
          chatStream(
            sent.model === `openai/${terra}` ? `openai/${luna}` : sent.model,
            `from ${sent.model}`
          )
        )
      );
    const { llm } = founders();
    const seen = await turn(llm);
    expect(seen.errors).toEqual([]);
    expect(seen.text).toBe(`from openai/${coordinatorBehind}`);
    expect(modelsOf(openrouterAsked)).toEqual([
      `openai/${terra}`,
      `openai/${coordinatorBehind}`,
    ]);
  });

  it("ends with the honest line, once, when every answer there names another model", async () => {
    openai.script(quotaGone);
    openrouterAnswers = () =>
      Promise.resolve(streamResponse(chatStream(`openai/${luna}`, "wrong")));
    const { llm } = founders();
    const seen = await turn(llm);
    expect(seen.text ?? "").not.toContain("wrong");
    expect(seen.errors).toHaveLength(1);
  });
});

/** The same coordinator turn on the founders' own stack before this change: what failing looks like. */
async function failingOnTheirOwnStack(reply: FakeReply) {
  openai.script(reply);
  const seen = await turn(founders({ file: foundersOnTheirOwnStack() }).llm);
  openaiAsked = [];
  return seen;
}

/** The error a turn ended with, as the person's channel reads it: its kind and its code. */
function endedWith(errors: readonly unknown[]) {
  return errors.map((error) =>
    error instanceof Error
      ? { name: error.name, message: error.message }
      : String(error)
  );
}

describe("when OpenRouter cannot help, a failed OpenAI call ends as it does today (ORV14)", () => {
  const down: FakeReply = { kind: "http", status: 503 };

  it.each([
    [
      "its key is missing",
      {
        readEnv: (name: string) =>
          name === "OPENROUTER_API_KEY" ? undefined : keys.get(name),
      },
    ],
    [
      "an attestation is unmet",
      { file: withoutAttestation("openrouter-no-logging") },
    ],
  ] as const)("%s: OpenRouter is never asked", async (_case, options) => {
    const before = await failingOnTheirOwnStack(down);
    openai.script(down);
    const { llm, moves } = founders(options);
    const seen = await turn(llm);
    expect(openrouterAsked).toEqual([]);
    expect(seen.text).toBe(before.text);
    expect(endedWith(seen.errors)).toEqual(endedWith(before.errors));
    expect(seen.errors).toHaveLength(1);
    // OpenAI was the route's first adapter and served, so nothing moved.
    expect(await moves()).toEqual([]);
  });

  it.each([
    [
      "its credit is gone",
      () =>
        errorResponse(
          402,
          "Insufficient credits. Add more using https://openrouter.ai/credits"
        ),
    ],
    [
      "its new-account rate limit is hit",
      () =>
        errorResponse(
          429,
          `Rate limit exceeded: new-account-rpm/openai/${terra}. Rate limit reached: new accounts are limited to 20 requests per minute for this model.`
        ),
    ],
    ["it is down too", () => errorResponse(503, "Service unavailable")],
  ] as const)(
    "%s: the honest line, once, said as OpenAI's failure",
    async (_case, answer) => {
      const before = await failingOnTheirOwnStack(down);
      openai.script(down);
      openrouterAnswers = () => Promise.resolve(answer());
      const { llm } = founders();
      const seen = await turn(llm);
      expect(openrouterAsked.length).toBeGreaterThan(0);
      expect(seen.text).toBe(before.text);
      expect(seen.errors).toHaveLength(1);
      expect(endedWith(seen.errors)).toEqual(endedWith(before.errors));
    }
  );
});

describe("OpenAI's credit gone for an hour pages once (ORV5, ORV12)", () => {
  it("AL6 for OpenAI's account, and no AL22 page per route beside it", () => {
    const minute = 60_000;
    const start = Date.parse("2026-11-17T14:00:00Z");
    const routes = ["reply", "coordinator", "deep", "vision"];
    let states: readonly AlertState[] = [];
    const events: AlertEvent[] = [];
    for (let index = 0; index < 60; index += 1) {
      const measures: AlertMeasure[] = [
        {
          rule: "AL6",
          scope: "adapter:openai",
          incidentOpen: true,
          unauthorized: 0,
        },
        ...routes.map((route): AlertMeasure => ({
          rule: "AL22",
          scope: `route:${route}.openai.openrouter.out_of_credit`,
          moved: 3,
        })),
      ];
      const result = evaluateAlerts({
        rules: alertRules,
        measures,
        states,
        now: start + index * minute,
      });
      states = result.states;
      events.push(...result.events);
    }
    expect(
      events
        .filter((event) => pagesNow(event))
        .map((event) => `${event.rule} ${event.scope}`)
    ).toEqual(["AL6 adapter:openai"]);
  });

  it("pages AL22 once for an outage that moves the routes, and not again within the day", () => {
    const minute = 60_000;
    const start = Date.parse("2026-11-17T14:00:00Z");
    let states: readonly AlertState[] = [];
    const pages: string[] = [];
    for (let index = 0; index < 60; index += 1) {
      const result = evaluateAlerts({
        rules: alertRules,
        measures: [
          {
            rule: "AL22",
            scope: "route:coordinator.openai.openrouter.outage",
            moved: 2,
          },
        ],
        states,
        now: start + index * minute,
      });
      states = result.states;
      pages.push(
        ...result.events
          .filter((event) => pagesNow(event))
          .map((event) => event.scope)
      );
    }
    expect(pages).toEqual(["route:coordinator.openai.openrouter.outage"]);
  });
});

describe("no beta or live market reaches OpenRouter (ORV12)", () => {
  it.each(["beta", "live"] as const)(
    "a founders' market at %s runs openai-direct, and OpenRouter is never asked even when OpenAI fails",
    async (status) => {
      openai.script(quotaGone);
      const { llm } = founders({
        rows: [{ path: "markets.us.status", value: status }],
      });
      const seen = await turn(llm);
      expect(seen.errors).toHaveLength(1);
      expect(openrouterAsked).toEqual([]);
    }
  );
});

describe("the trust page names OpenRouter where it may answer the founders, and only there (ORF8, ORV13)", () => {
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
      now: Date.parse("2026-11-17T14:00:00Z"),
      production: true,
      envFor: (adapter) =>
        Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"])),
    });
  };

  it("lists it for the founders' three markets as the file stands, with Azure behind it", () => {
    const line = statementOf(controlPlane).vendors.find(
      (vendor) => vendor.adapter === "openrouter"
    );
    expect(line?.markets.toSorted()).toEqual(["au", "in", "us"]);
    expect(line?.handling.processing.note).toContain("Azure");
  });

  it("leaves it off once the third attestation is taken out", () => {
    expect(
      statementOf(withoutAttestation("openrouter-no-logging")).vendors.map(
        (vendor) => vendor.adapter
      )
    ).not.toContain("openrouter");
  });
});
