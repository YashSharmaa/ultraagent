/**
 * The adversarial verifier's QA cases (decisions ORV1 to ORV8), written while the founders' stack put
 * OpenRouter first and kept since the founder reversed it (ORV11): OpenRouter goes in front here with
 * a test-only edit (`openrouterInFront`), so each of its safeguards is still asked to hold where its
 * failure is the one that moves the route: a slow OpenRouter makes nobody wait twice, an answer from
 * another model or from outside the pin is never used, a hedge and the fallback never both answer,
 * credit at zero pages once, both vendors down is one honest failure, no beta or live market reaches
 * OpenRouter by any path, no row passes the attestation gate, and nothing a person wrote reaches
 * telemetry or a log through the new path. The real file's own order, OpenAI first, is proven in
 * `openrouter-behind-openai.test.ts`. The real composition, gate, adapters and route layer, against a fake
 * OpenRouter and a fake OpenAI, every key made up.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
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
import { z } from "zod";
import { servedAsAsked } from "@adapters/llm/openrouter/wire";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { openaiRoutes, openrouterFallbackRoutes } from "@config/models";
import { alertRules } from "@config/settings";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type {
  ControlPlane,
  JsonValue,
  LlmRoute,
} from "@core/control-plane/types";
import { jsonObjectSchema } from "@core/control-plane/types";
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
  toolCallStream,
} from "@tests/helpers/fake-openrouter";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import {
  openrouterInFront,
  withoutAttestation,
} from "@tests/helpers/founders-on-opus";

const terra = `openai/${openaiRoutes.coordinator.model}`;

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
  /** Whether the caller stopped waiting for it. */
  aborted: boolean;
}
let openrouterAsked: Asked[] = [];
let openaiAt: number[] = [];
let openrouterAnswers: (
  sent: Sent,
  init: RequestInit | undefined,
  index: number
) => Promise<Response>;

const toVendors: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "openrouter.ai") {
    const sent = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    const asked: Asked = { model: sent.model, at: Date.now(), aborted: false };
    init?.signal?.addEventListener("abort", () => {
      asked.aborted = true;
    });
    openrouterAsked.push(asked);
    return openrouterAnswers(sent, init, openrouterAsked.length - 1);
  }
  if (hostname === "api.openai.com") {
    openaiAt.push(Date.now());
    return openai.fetch(input, init);
  }
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

/** A stream as OpenRouter sends it, with the model and provider it names set here. */
function namedStream(
  model: string,
  provider: string,
  text = "from openrouter"
) {
  return chatStream(model, text).replaceAll(
    /"provider":"[^"]*"/gu,
    `"provider":${JSON.stringify(provider)}`
  );
}

/** Never answers, until the caller stops waiting. */
function hangs(init: RequestInit | undefined) {
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(new DOMException("The call was aborted.", "AbortError"));
    });
  });
}

/** Answers after `ms`, unless the caller stops waiting first. */
function after(
  ms: number,
  init: RequestInit | undefined,
  answer: () => Response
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

beforeEach(() => {
  openrouterAsked = [];
  openaiAt = [];
  openrouterAnswers = (sent) =>
    Promise.resolve(streamResponse(namedStream(sent.model, "Azure")));
  openai.requests.length = 0;
  openai.script({ kind: "text", text: "from openai" });
});

/** The third attestation, as the session would record it (BM5). Only ever an edit to the file. */
const noLogging: JsonValue = {
  checked: "OpenRouter settings, Observability",
  value: "Off",
  by: "This test",
  at: "2026-11-17",
};

function attested(edits: readonly (readonly [string, JsonValue])[] = []) {
  return openrouterInFront(controlPlane, [
    ["attestations.openrouter-no-logging", noLogging],
    ...edits,
  ]);
}

/** The file without the third attestation, as it stood before it was recorded (ORV13). */
const unattested = () => withoutAttestation("openrouter-no-logging");

const keys = new Map([
  ["OPENROUTER_API_KEY", "made-up-openrouter-key"],
  ["OPENAI_API_KEY", "made-up-openai-key"],
]);

/** A made-up tester's subject hash, on a beta market's allowlist. */
const tester = "a1b2c3d4e5f60718";

/** A market's stack as a running bot composes it, with every point, span and record kept. */
function composed(
  options: {
    readonly file?: ControlPlane;
    readonly rows?: readonly OverrideEntry[];
    readonly market?: string;
    readonly asDeployment?: boolean;
  } = {}
) {
  const market = options.market ?? "us";
  const points: MetricPoint[] = [];
  const spans: unknown[] = [];
  const records: unknown[] = [];
  const accountFailures: string[] = [];
  const composition = createComposition({
    file: options.file ?? attested(),
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: toVendors,
    readEnv: (name) => keys.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve(
        options.rows ?? [
          { path: `markets.${market}.status`, value: "internal" },
        ]
      ),
    // Every policy decision row the gate writes, kept so ORV8 can search it (a sink is a function;
    // an earlier draft handed an object, so no row was ever kept and that search proved nothing).
    decisionSink: (rows) => {
      records.push(...rows);
      return Promise.resolve();
    },
    onAccountFailure: (adapter) => {
      accountFailures.push(adapter);
    },
    telemetrySink: {
      writeSpans: (written) => {
        spans.push(...written);
        return Promise.resolve();
      },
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
    llm: composition.stackFor(market, {
      asDeployment: options.asDeployment ?? true,
    }).llm,
    market,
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
      const sum = (name: string, adapter: string) =>
        all
          .filter(
            (point) => point.name === name && point.labels.adapter === adapter
          )
          .reduce((total, point) => total + point.value, 0);
      return {
        openrouterMicros: sum("cost.spend_micros", "openrouter"),
        openaiMicros: sum("cost.spend_micros", "openai"),
        unpriced:
          sum("cost.unknown_count", "openrouter") +
          sum("cost.unknown_count", "openai"),
      };
    },
    /** Everything the run kept, as one string, to search for a person's words. */
    kept: async () => {
      await flushed();
      return JSON.stringify({ points, spans, records });
    },
  };
}

function ctlFor(market = "us", correlationHash = "made-up-founder"): Ctl {
  return { market, signal: new AbortController().signal, correlationHash };
}

function driven(model: RuntimeModel) {
  // SAFETY: A composed stack's handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

/** One call on a route as a turn drives it: its text, any error, what it saw, how long it took. */
async function turn(
  llm: ReturnType<typeof composed>["llm"],
  route: LlmRoute = "coordinator",
  prompt = "hi",
  at: Ctl = ctlFor()
) {
  const observations: ModelObservation[] = [];
  const started = Date.now();
  const binding = await llm.runtimeModel(
    { route, observe: (observation) => observations.push(observation) },
    at
  );
  let error: unknown;
  const result = streamText({
    model: driven(binding.model),
    prompt,
    maxRetries: 0,
    onError: ({ error: cause }) => {
      error = cause;
    },
  });
  const text = await Promise.resolve(result.text).then(
    (said) => said,
    () => undefined
  );
  return { text, error, observations, ms: Date.now() - started };
}

/** The coordinator's own deadlines, made short so a test can wait them out. */
function quick(times: {
  readonly budgetMs: number;
  readonly firstOutputMs: number;
  readonly hedgeAfterMs: number;
}) {
  return attested([
    ["markets.us.overrides.llm.routes.openrouter.coordinator", times],
  ]);
}

describe("OpenRouter slow but not failing: nobody waits twice (ORV1)", () => {
  it("takes OpenRouter's late answer, with its hedge, and never asks OpenAI", async () => {
    openrouterAnswers = (sent, init) =>
      after(700, init, () => streamResponse(namedStream(sent.model, "Azure")));
    const { llm, moves } = composed({
      file: quick({ budgetMs: 6000, firstOutputMs: 3000, hedgeAfterMs: 200 }),
    });
    const { text, error, ms } = await turn(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openrouter");
    // The first copy and its hedge, the same model, and the loser stopped.
    expect(openrouterAsked.map((asked) => asked.model)).toEqual([terra, terra]);
    expect(openrouterAsked.filter((asked) => asked.aborted)).toHaveLength(1);
    expect(openaiAt).toEqual([]);
    // One wait: the first copy's 700 ms, not 700 and then OpenAI's.
    expect(ms).toBeLessThan(700 + 600);
    expect(await moves()).toEqual([]);
  });

  it("on a hang, OpenAI answers inside the route's one budget, never a second whole one", async () => {
    openrouterAnswers = (_sent, init) => hangs(init);
    const { llm } = composed({
      file: quick({ budgetMs: 2000, firstOutputMs: 900, hedgeAfterMs: 300 }),
    });
    const { text, error, ms } = await turn(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(ms).toBeLessThan(2000 + 500);
    // Every OpenRouter copy was stopped before OpenAI was asked, so none can answer late.
    expect(openrouterAsked.every((asked) => asked.aborted)).toBe(true);
    expect(openaiAt).toHaveLength(1);
    expect(
      openrouterAsked.every((asked) => asked.at <= (openaiAt[0] ?? 0))
    ).toBe(true);
  });

  it("on a 429 that asks for a long wait, moves to OpenAI at once rather than sitting it out", async () => {
    openrouterAnswers = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: 429, message: "Rate limit exceeded" },
          }),
          { status: 429, headers: { "retry-after": "20" } }
        )
      );
    const { llm, moves } = composed();
    const { text, error, ms } = await turn(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(ms).toBeLessThan(3000);
    // Not tried again a moment later, when the same limit would refuse it again.
    expect(openrouterAsked).toHaveLength(1);
    expect(await moves()).toEqual([
      {
        route: "coordinator",
        off: "openrouter",
        to: "openai",
        why: "rate_limited",
      },
    ]);
  });
});

describe("an answer as another model, or from outside the pin, is never used (ORV2)", () => {
  it("knows a model's own dated snapshot from another model", () => {
    expect(servedAsAsked(terra, terra)).toBe(true);
    expect(servedAsAsked(terra, `${terra}-20261026`)).toBe(true);
    expect(
      servedAsAsked(
        "deepseek/deepseek-v4-pro-0813",
        "deepseek/deepseek-v4-pro-20260813"
      )
    ).toBe(true);
    expect(servedAsAsked(terra, "openai/gpt-6-luna")).toBe(false);
    expect(servedAsAsked(terra, "openai/gpt-6.1-terra-mini")).toBe(false);
    expect(servedAsAsked(terra, `${terra}-2026`)).toBe(false);
    expect(
      servedAsAsked(
        "deepseek/deepseek-v4-pro-0813",
        "deepseek/deepseek-v4-pro-20261101"
      )
    ).toBe(false);
  });

  it("takes an answer that names the model's dated snapshot, from Azure", async () => {
    openrouterAnswers = (sent) =>
      Promise.resolve(
        streamResponse(namedStream(`${sent.model}-20261026`, "Azure"))
      );
    const { llm } = composed();
    expect((await turn(llm)).text).toBe("from openrouter");
    expect(openaiAt).toEqual([]);
  });

  it.each([
    ["another model", "openai/gpt-6-luna", "Azure"],
    ["a provider outside the pin", terra, "OpenAI"],
    ["a provider it does not know", terra, "Somewhere Else"],
  ])(
    "refuses an answer from %s, and OpenAI answers with the same model",
    async (_case, model, provider) => {
      openrouterAnswers = () =>
        Promise.resolve(streamResponse(namedStream(model, provider)));
      const { llm, moves } = composed();
      const { text, error } = await turn(llm);
      expect(error).toBeUndefined();
      expect(text).toBe("from openai");
      expect(openai.requests.map((request) => request.body.model)).toEqual([
        openaiRoutes.coordinator.model,
      ]);
      expect(await moves()).toEqual([
        {
          route: "coordinator",
          off: "openrouter",
          to: "openai",
          why: "not_as_asked",
        },
      ]);
    }
  );

  it("refuses a whole answer as another model on a route that does not stream", async () => {
    openrouterAnswers = (sent) =>
      Promise.resolve(
        Response.json({
          id: "gen-whole",
          provider: "Azure",
          model: sent.model.replace("terra", "luna"),
          object: "chat.completion",
          created: 1_794_560_000,
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "from openrouter" },
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.00001 },
        })
      );
    const { llm } = composed();
    const result = await llm.complete(
      {
        route: "vision",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
      ctlFor()
    );
    expect(result.text).toBe("from openai");
  });
});

describe("a tool call and the fallback (ORV3)", () => {
  it("runs a whole tool call OpenRouter gave once, even when its stream then fails", async () => {
    let calls = 0;
    openrouterAnswers = (sent) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(errorResponse(503, "down"));
      const whole = toolCallStream(
        sent.model,
        "time_at",
        '{"show_in":"Tokyo"}'
      );
      const failedAfter = whole.replace(
        "data: [DONE]",
        `data: ${JSON.stringify({ id: "gen-x", provider: "Azure", model: sent.model, error: { code: 502, message: "Provider disconnected" }, choices: [{ index: 0, delta: {}, finish_reason: "error" }] })}\n\ndata: [DONE]`
      );
      return Promise.resolve(streamResponse(failedAfter));
    };
    openai.script({ kind: "text", text: "done, from openai" });
    const { llm } = composed();
    const ran: string[] = [];
    const binding = await llm.runtimeModel({ route: "coordinator" }, ctlFor());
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
    // At most once, whoever ends the turn.
    expect(ran.length).toBeLessThanOrEqual(1);
  });
});

describe("the hedge and the fallback never both answer (ORV4)", () => {
  it("lets the hedge copy finish when the first fails, and asks OpenAI nothing", async () => {
    openrouterAnswers = (sent, init, index) =>
      index === 0
        ? after(400, init, () => errorResponse(503, "Service unavailable"))
        : after(300, init, () =>
            streamResponse(namedStream(sent.model, "Azure", "from the hedge"))
          );
    const { llm, spend } = composed({
      file: quick({ budgetMs: 6000, firstOutputMs: 3000, hedgeAfterMs: 200 }),
    });
    const { text, error } = await turn(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from the hedge");
    expect(openaiAt).toEqual([]);
    expect((await spend()).openaiMicros).toBe(0);
  });

  it("asks OpenAI once, after both copies have ended, when both fail", async () => {
    openrouterAnswers = (_sent, init, index) =>
      index === 0
        ? after(400, init, () => errorResponse(503, "Service unavailable"))
        : after(500, init, () => errorResponse(503, "Service unavailable"));
    const { llm } = composed({
      file: quick({ budgetMs: 6000, firstOutputMs: 3000, hedgeAfterMs: 200 }),
    });
    const { text, error } = await turn(llm);
    expect(error).toBeUndefined();
    expect(text).toBe("from openai");
    expect(openaiAt).toHaveLength(1);
    // OpenRouter's second try at the model and its hedge come before OpenAI, never beside it.
    expect(
      openrouterAsked.every((asked) => asked.at <= (openaiAt[0] ?? 0))
    ).toBe(true);
  });
});

describe("OpenRouter's credit at zero for an hour (ORV5)", () => {
  it("costs OpenAI's own price on every call, and tries OpenRouter once a call, not twice", async () => {
    openrouterAnswers = () =>
      Promise.resolve(
        errorResponse(
          402,
          "Insufficient credits. Add more using https://openrouter.ai/credits"
        )
      );
    const { llm, spend, accountFailures } = composed();
    const routes = ["reply", "coordinator", "deep"] as const;
    /* oxlint-disable eslint/no-await-in-loop -- One turn after another, as a chat has them. */
    for (const route of [...routes, ...routes]) {
      const { text, error } = await turn(llm, route);
      expect(error).toBeUndefined();
      expect(text).toBe("from openai");
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(openrouterAsked).toHaveLength(6);
    expect(openaiAt).toHaveLength(6);
    const spent = await spend();
    expect(spent.openrouterMicros).toBe(0);
    expect(spent.unpriced).toBe(0);
    expect(spent.openaiMicros).toBeGreaterThan(0);
    // The account path hears it, and the composition says each cause once in a burst.
    expect(accountFailures.length).toBeGreaterThan(0);
    expect(new Set(accountFailures)).toEqual(new Set(["openrouter"]));
  });

  it("pages once in the hour: AL6 for the account, and no AL22 page per route beside it", () => {
    const minute = 60_000;
    const start = Date.parse("2026-11-17T12:00:00Z");
    const routes = ["reply", "coordinator", "deep", "vision"];
    let states: readonly AlertState[] = [];
    const events: AlertEvent[] = [];
    for (let index = 0; index < 60; index += 1) {
      const measures: AlertMeasure[] = [
        {
          rule: "AL6",
          scope: "adapter:openrouter",
          incidentOpen: true,
          unauthorized: 0,
        },
        ...routes.map((route): AlertMeasure => ({
          rule: "AL22",
          scope: `route:${route}.openrouter.openai.out_of_credit`,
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
    const pages = events.filter((event) => pagesNow(event));
    expect(pages.map((event) => `${event.rule} ${event.scope}`)).toEqual([
      "AL6 adapter:openrouter",
    ]);
  });

  it("still pages AL22 for a move that is not about the account, beside an open AL6", () => {
    const start = Date.parse("2026-11-17T12:00:00Z");
    const result = evaluateAlerts({
      rules: alertRules,
      measures: [
        {
          rule: "AL6",
          scope: "adapter:openrouter",
          incidentOpen: true,
          unauthorized: 0,
        },
        {
          rule: "AL22",
          scope: "route:reply.openrouter.openai.timed_out",
          moved: 1,
        },
      ],
      states: [],
      now: start,
    });
    expect(
      result.events
        .filter((event) => pagesNow(event))
        .map((event) => event.rule)
    ).toEqual(expect.arrayContaining(["AL6", "AL22"]));
  });
});

describe("both vendors down (ORV6)", () => {
  it("fails the call once, with the route's own reason and nothing a vendor said", async () => {
    openrouterAnswers = () =>
      Promise.resolve(errorResponse(503, "Service unavailable"));
    openai.script({ kind: "http", status: 503 });
    const { llm } = composed({
      file: quick({ budgetMs: 4000, firstOutputMs: 2000, hedgeAfterMs: 1500 }),
    });
    const binding = await llm.runtimeModel({ route: "coordinator" }, ctlFor());
    let errors = 0;
    let last: unknown;
    const result = streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
      onError: ({ error }) => {
        errors += 1;
        last = error;
      },
    });
    await Promise.resolve(result.text).catch(() => undefined);
    expect(errors).toBe(1);
    expect(last).toBeInstanceOf(Error);
    expect(String(last)).not.toContain("Service unavailable");
    expect(openaiAt.length).toBeGreaterThan(0);
  });
});

/** The founders' stack for a market, as the effective plane serves it. */
function servedStack(
  file: ControlPlane,
  rows: readonly OverrideEntry[],
  market = "us"
) {
  const effective = buildEffectiveControlPlane({
    file,
    declarations: adapterRegistry.map((definition) => definition.handling),
    layers: [{ source: "db", entries: rows }],
  });
  return {
    stack: effective.plane.markets[market]?.stack,
    llm: effective.plane.markets[market]?.overrides.llm,
    attestations: Object.keys(effective.plane.attestations),
    rejected: effective.rejected.flatMap((layer) => layer.paths),
  };
}

describe("no beta or live market reaches OpenRouter by any path (ORV7)", () => {
  it.each(["beta", "live"] as const)(
    "a market at %s runs openai-direct, whatever its internalStack names",
    (status) => {
      expect(
        servedStack(attested(), [{ path: "markets.us.status", value: status }])
          .stack
      ).toBe("openai-direct");
    }
  );

  it("a row may not name openrouter-fallback as a market's stack or internal stack", () => {
    const rows: OverrideEntry[] = [
      { path: "markets.us.status", value: "beta" },
      { path: "markets.us.stack", value: "openrouter-fallback" },
      { path: "markets.gb.internalStack", value: "openrouter-fallback" },
      { path: "markets.dev.internalStack", value: "openrouter-fallback" },
    ];
    const served = servedStack(attested(), rows);
    expect(served.stack).toBe("openai-direct");
    expect(served.rejected).toEqual(
      expect.arrayContaining([
        "markets.us.stack",
        "markets.gb.internalStack",
        "markets.dev.internalStack",
      ])
    );
  });

  it("a row may not put OpenRouter in a beta market's own chain, even with its routes given", async () => {
    const rows: OverrideEntry[] = [
      { path: "markets.us.status", value: "beta" },
      { path: "markets.us.beta.allowlist", value: [tester] },
      {
        path: "markets.us.overrides.llm.adapters",
        value: ["openrouter", "openai"],
      },
      {
        path: "markets.us.overrides.llm.routes.openrouter",
        value: {
          reply: { model: terra },
          coordinator: { model: terra },
        },
      },
    ];
    const { llm } = composed({ rows, asDeployment: false });
    // SAFETY: none needed; the call either answers or fails, and only who was asked matters.
    await turn(llm, "coordinator", "hi", ctlFor("us", tester)).catch(
      () => undefined
    );
    await turn(llm, "reply", "hi", ctlFor("us", tester)).catch(() => undefined);
    expect(openrouterAsked).toEqual([]);
  });

  it("a row may not put OpenRouter in a beta market's chain with a whole route table either", async () => {
    const rows: OverrideEntry[] = [
      { path: "markets.us.status", value: "beta" },
      { path: "markets.us.beta.allowlist", value: [tester] },
      {
        path: "markets.us.overrides.llm.adapters",
        value: ["openrouter", "openai"],
      },
      {
        path: "markets.us.overrides.llm.routes.openrouter",
        value: jsonObjectSchema.parse(
          JSON.parse(JSON.stringify(openrouterFallbackRoutes))
        ),
      },
    ];
    // Refused as a chain made longer, whatever evals are on record (ORV7), not by chance.
    expect(servedStack(attested(), rows).rejected).toContain(
      "markets.us.overrides.llm.adapters"
    );
    const effective = buildEffectiveControlPlane({
      file: attested(),
      declarations: adapterRegistry.map((definition) => definition.handling),
      layers: [{ source: "db", entries: rows }],
    });
    expect(
      effective.rejected.flatMap((layer) => layer.issues).join(" ")
    ).toContain("markets.us.overrides.llm.adapters loosens");
    const { llm } = composed({ rows, asDeployment: false });
    await turn(llm, "coordinator", "hi", ctlFor("us", tester)).catch(
      () => undefined
    );
    await turn(llm, "reply", "hi", ctlFor("us", tester)).catch(() => undefined);
    expect(openrouterAsked).toEqual([]);
  });

  it("a row may still narrow a market's model chain, which only gets shorter", () => {
    expect(
      servedStack(attested(), [
        { path: "markets.us.status", value: "internal" },
        { path: "markets.us.overrides.llm.adapters", value: ["openai"] },
      ]).rejected
    ).toEqual([]);
  });

  it("a row may not hand a beta market's own stack's routes to OpenRouter", async () => {
    const rows: OverrideEntry[] = [
      { path: "markets.us.status", value: "beta" },
      { path: "markets.us.beta.allowlist", value: [tester] },
      {
        path: "stacks.openai-direct.llm.routes.openrouter",
        value: jsonObjectSchema.parse(
          JSON.parse(JSON.stringify(openrouterFallbackRoutes))
        ),
      },
      {
        path: "stacks.openai-direct.llm.routeAdapters",
        value: {
          reply: ["openrouter", "openai"],
          coordinator: ["openrouter", "openai"],
        },
      },
    ];
    expect(servedStack(attested(), rows).rejected).toEqual(
      expect.arrayContaining(["stacks.openai-direct.llm.routeAdapters"])
    );
    const { llm } = composed({ rows, asDeployment: false });
    await turn(llm, "coordinator", "hi", ctlFor("us", tester)).catch(
      () => undefined
    );
    expect(openrouterAsked).toEqual([]);
  });

  it("a tester on the allowlist of a beta market is answered by OpenAI alone", async () => {
    const { llm } = composed({
      file: attested([["markets.us.beta.allowlist", [tester]]]),
      rows: [{ path: "markets.us.status", value: "beta" }],
      asDeployment: false,
    });
    const { text } = await turn(llm, "coordinator", "hi", ctlFor("us", tester));
    expect(text).toBe("from openai");
    expect(openrouterAsked).toEqual([]);
  });

  it("a founder's own account on a market at beta is answered by OpenAI alone", async () => {
    const { llm } = composed({
      rows: [{ path: "markets.us.status", value: "beta" }],
    });
    const { text } = await turn(llm);
    expect(text).toBe("from openai");
    expect(openrouterAsked).toEqual([]);
  });

  it("a lane at internal on a market that names no internal stack stays on OpenAI", async () => {
    const { llm } = composed({
      market: "ca",
      rows: [{ path: "markets.ca.status", value: "internal" }],
    });
    const { text } = await turn(llm, "coordinator", "hi", ctlFor("ca"));
    expect(text).toBe("from openai");
    expect(openrouterAsked).toEqual([]);
  });
});

describe("the attestation gate cannot be passed by a row (ORV7)", () => {
  it("refuses a row that records the missing attestation, and OpenRouter stays denied", async () => {
    const rows: OverrideEntry[] = [
      { path: "markets.us.status", value: "internal" },
      { path: "attestations.openrouter-no-logging", value: noLogging },
    ];
    expect(servedStack(unattested(), rows).attestations).not.toContain(
      "openrouter-no-logging"
    );
    const { llm, moves } = composed({
      file: openrouterInFront(unattested()),
      rows,
    });
    expect((await turn(llm)).text).toBe("from openai");
    expect(openrouterAsked).toEqual([]);
    expect((await moves()).map((move) => move.why)).toEqual(["attestation"]);
  });

  // The environment's layer is the operator's, as the file is, and may loosen in an emergency: it is
  // never a row. What it loosens is named, and the doctor says so at boot (known issue, ORV7).
  it("names an attestation the environment's layer records as a loosening of the file", () => {
    const effective = buildEffectiveControlPlane({
      file: unattested(),
      declarations: adapterRegistry.map((definition) => definition.handling),
      layers: [
        {
          source: "env",
          entries: [
            { path: "attestations.openrouter-no-logging", value: noLogging },
          ],
        },
      ],
    });
    expect(effective.loosenedByEnv).toContain("attestations");
  });
});

describe("nothing a person wrote reaches telemetry or a log through the new path (ORV8)", () => {
  const words = "my-made-up-secret-phrase-violet-kestrel";
  const logged: string[] = [];

  beforeEach(() => {
    logged.length = 0;
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(
          args
            .map((arg) =>
              arg instanceof Error
                ? `${arg.message} ${arg.stack ?? ""}`
                : String(arg)
            )
            .join(" ")
        );
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["an answer", () => streamResponse(namedStream(terra, "Azure"))],
    [
      "a 400 that repeats the words",
      () => errorResponse(400, `Bad request near: ${words}`),
    ],
    [
      "a refusal that repeats them",
      () => errorResponse(403, `Your input was flagged for: ${words}`),
    ],
    [
      "a stream that breaks",
      () => streamResponse(`data: {"error":{"message":"${words}"}}\n\n`),
    ],
    [
      "another model",
      () => streamResponse(namedStream("openai/gpt-6-luna", "Azure")),
    ],
  ])("on %s", async (_case, answer) => {
    openrouterAnswers = () => Promise.resolve(answer());
    const { llm, kept } = composed();
    const { observations } = await turn(llm, "coordinator", words);
    const everything = `${await kept()} ${JSON.stringify(observations)} ${logged.join("\n")}`;
    expect(everything).not.toContain(words);
  });
});
