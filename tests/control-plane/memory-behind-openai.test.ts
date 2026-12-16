/**
 * The memory route behind OpenAI (the fallback routes round, decisions MFA3 to MFA5): the look back
 * after a turn, a moment's note, the nightly tidy and the rest of the quiet work on `memory` answer
 * through OpenRouter's same model when OpenAI cannot, and only then. The real file, which names
 * `openrouter-fallback` as the internal stack of `in`, `au` and `us`, through the real composition,
 * gate, adapters, meter and route layer, on the founders' market `us` at `internal`, against a fake
 * OpenAI and a fake OpenRouter. Every key and every person is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { openrouterModelPrice } from "@adapters/llm/openrouter/prices";
import type { CostLedgerRow } from "@compose/metering";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { openaiRoutes } from "@config/models";
import { alertRules } from "@config/settings";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { deployedTriageQuestions } from "@core/control-plane/question-digest";
import { runDoctor } from "@core/control-plane/doctor";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { policyVersionOf } from "@core/control-plane/version";
import { jsonValueSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import type { OverrideEntry } from "@core/control-plane/overrides";
import type { Ctl } from "@core/ports/common";
import type { MetricPoint } from "@core/ports/telemetry";
import { evaluateAlerts, pagesNow } from "@core/telemetry/alerts";
import type { AlertMeasure, AlertState } from "@core/telemetry/alerts";
import { everySignoff, readEverySignoff } from "@tests/helpers/compliance";
import {
  chatCompletion,
  chatStream,
  errorResponse,
  streamResponse,
} from "@tests/helpers/fake-openrouter";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { foundersOnTheirOwnStack } from "@tests/helpers/founders-on-opus";
import { planeWith } from "../../scripts/lib/model-swap";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const luna = openaiRoutes.memory.model;
const lunaThere = `openai/${luna}`;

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

let openrouterAsked: string[] = [];
let openaiAsked: string[] = [];
let openrouterAnswers: (
  sent: Sent,
  init: RequestInit | undefined
) => Promise<Response>;

/** OpenRouter's answer, streamed or whole as it was asked. */
function fromOpenrouter(sent: Sent, text = "from openrouter") {
  return Promise.resolve(
    sent.stream === true
      ? streamResponse(chatStream(sent.model, text))
      : Response.json(chatCompletion(sent.model, text))
  );
}

const toVendors: typeof fetch = (input, init) => {
  const { hostname, pathname } = new URL(
    input instanceof Request ? input.url : input
  );
  if (hostname === "openrouter.ai") {
    const sent = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    openrouterAsked.push(sent.model);
    return openrouterAnswers(sent, init);
  }
  if (hostname === "api.openai.com") {
    if (pathname.endsWith("/responses")) {
      openaiAsked.push(
        sentSchema.parse(JSON.parse(z.string().parse(init?.body))).model
      );
    }
    return openai.fetch(input, init);
  }
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

beforeEach(() => {
  openrouterAsked = [];
  openaiAsked = [];
  openrouterAnswers = (sent) => fromOpenrouter(sent);
  openai.requests.length = 0;
  openai.script({ kind: "text", text: "from openai" });
});

/** Made up here, at run time, so no key is ever written down. */
const keys = new Map([
  ["OPENROUTER_API_KEY", ["made", "up", "openrouter", "key"].join("-")],
  ["OPENAI_API_KEY", ["made", "up", "openai", "key"].join("-")],
]);
const founder = ["made", "up", "founder"].join("-");

function sum(all: readonly MetricPoint[], name: string, adapter: string) {
  return all
    .filter((point) => point.name === name && point.labels.adapter === adapter)
    .reduce((total, point) => total + point.value, 0);
}

/** The founders' market at `internal`, as their running bot composes it, with what it kept. */
function founders(
  options: {
    readonly file?: ControlPlane;
    readonly rows?: readonly OverrideEntry[];
  } = {}
) {
  const points: MetricPoint[] = [];
  const costs: CostLedgerRow[] = [];
  const accountFailures: string[] = [];
  const composition = createComposition({
    file: options.file ?? controlPlane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: toVendors,
    readEnv: (name) => keys.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([
        { path: "markets.us.status", value: "internal" },
        ...(options.rows ?? []),
      ]),
    onAccountFailure: (adapter) => {
      accountFailures.push(adapter);
    },
    writeCost: (row) => {
      costs.push(row);
      return Promise.resolve();
    },
    readSpend: ({ subjectRef, market, windowStart }) => {
      const counted = costs.filter(
        (row) =>
          row.subjectRef === subjectRef &&
          row.market === market &&
          row.at >= windowStart
      );
      return Promise.resolve({
        knownMicros: counted.reduce(
          (total, row) => total + (row.costMicros ?? 0),
          0
        ),
        unknownCalls: counted.filter((row) => row.costMicros === undefined)
          .length,
      });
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
    composition,
    llm: composition.stackFor("us", { asDeployment: true }).llm,
    accountFailures,
    costs,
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
      await composition.meter.flush();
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

/** The look back's own limit, as `open-loops.ts` sets it on its call. */
function ctl(ms = 20_000): Ctl {
  return {
    market: "us",
    signal: AbortSignal.timeout(ms),
    correlationHash: founder,
  };
}

/** One call on the memory route as the look back makes it: what it said, or how it failed. */
async function lookBack(
  llm: ReturnType<typeof founders>["llm"],
  options: { readonly inGroup?: boolean; readonly ms?: number } = {}
) {
  const started = Date.now();
  try {
    const { text } = await llm.complete(
      {
        route: "memory",
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "made-up lines to read back" }],
          },
        ],
        maxOutputTokens: 300,
        // As the look back states it for a direct chat (`open-loops.ts`).
        inGroup: options.inGroup ?? false,
      },
      ctl(options.ms)
    );
    return { text, error: undefined, ms: Date.now() - started };
  } catch (error) {
    return { text: undefined, error, ms: Date.now() - started };
  }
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
const rateLimited: FakeReply = {
  kind: "http",
  status: 429,
  body: {
    error: {
      message: "Rate limit reached for requests",
      type: "requests",
      code: "rate_limit_exceeded",
    },
  },
};
const withdrawn: FakeReply = {
  kind: "http",
  status: 404,
  body: {
    error: {
      message: `The model \`${luna}\` does not exist or you do not have access to it.`,
      type: "invalid_request_error",
      code: "model_not_found",
    },
  },
};

/** The memory route's limits on OpenAI made short, so a test can wait a hang out. */
const quick = () =>
  planeWith(controlPlane, [
    [
      "markets.us.overrides.llm.routes.openai.memory",
      { budgetMs: 3000, firstOutputMs: 600 },
    ],
  ]);

describe("as the file stands, OpenAI answers the memory route exactly as before (MFA3)", () => {
  it("puts memory behind OpenAI on the founders' stack, and triage and the judge on OpenAI alone", () => {
    const routes =
      controlPlane.stacks["openrouter-fallback"]?.llm.routeAdapters;
    expect(routes?.memory).toEqual(["openai", "openrouter"]);
    expect(routes?.triage).toBeUndefined();
    expect(routes?.judge).toBeUndefined();
  });

  it("goes to OpenAI alone with the very request the founders' own stack sent, and OpenRouter hears nothing", async () => {
    const { llm, moves } = founders();
    const seen = await lookBack(llm);
    expect(seen.text).toBe("from openai");
    expect(openrouterAsked).toEqual([]);
    expect(await moves()).toEqual([]);
    const sentHere = openai.requests.map((request) => request.body);
    openai.requests.length = 0;
    await lookBack(founders({ file: foundersOnTheirOwnStack() }).llm);
    expect(sentHere).toEqual(openai.requests.map((request) => request.body));
  });
});

/** One look back with OpenAI failing so every time: what the caller and the founders saw. */
async function withOpenaiFailing(reply: FakeReply, file?: ControlPlane) {
  openai.script(reply);
  const seen = founders({ file });
  const result = await lookBack(seen.llm);
  return {
    ...result,
    openrouter: [...openrouterAsked],
    moves: await seen.moves(),
    spend: await seen.spend(),
    accountFailures: seen.accountFailures,
  };
}

describe("every way OpenAI cannot answer moves the call to OpenRouter's same model, unseen (MFA3)", () => {
  // An outage's tries were sent and never answered, so nobody can say OpenAI did not bill them:
  // the meter counts each as unknown, as on every route (`noResponseReason`).
  it.each([
    ["out of credit", quotaGone, "out_of_credit", 0],
    ["refusing its key (401)", { kind: "http", status: 401 }, "key_refused", 0],
    ["refusing its key (403)", { kind: "http", status: 403 }, "key_refused", 0],
    ["down", { kind: "http", status: 503 }, "outage", 2],
    ["answering 429 for long", rateLimited, "rate_limited", 0],
    ["saying the model is withdrawn", withdrawn, "outage", 0],
  ] as const)(
    "%s: OpenRouter answers with Luna, the caller sees no error, one move is counted and priced at OpenRouter's list",
    async (_case, reply, why, unanswered) => {
      const seen = await withOpenaiFailing(reply);
      expect(seen.error).toBeUndefined();
      expect(seen.text).toBe("from openrouter");
      expect(seen.openrouter).toEqual([lunaThere]);
      expect(seen.moves).toEqual([
        { route: "memory", off: "openai", to: "openrouter", why },
      ]);
      expect(seen.spend.openaiMicros).toBe(0);
      expect(seen.spend.openrouterMicros).toBeGreaterThan(0);
      expect(seen.spend.unpriced).toBe(unanswered);
    }
  );

  it("a 429 asking a long wait is not sat out with OpenRouter behind: it answers at once (ORV1, MFV2)", async () => {
    const seen = await withOpenaiFailing({
      ...rateLimited,
      headers: { "retry-after": "5" },
    });
    expect(seen.text).toBe("from openrouter");
    expect(seen.ms).toBeLessThan(2000);
    expect(seen.moves.map((move) => move.why)).toEqual(["rate_limited"]);
  });

  it("out of credit: the account path hears it once, which is AL6's one page for the cause", async () => {
    const seen = await withOpenaiFailing(quotaGone);
    expect(new Set(seen.accountFailures)).toEqual(new Set(["openai"]));
  });

  // 3,145 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it(
    "hanging past its first-output limit: OpenRouter answers inside the caller's own wait, and OpenAI is let go first",
    { timeout: 15_000 },
    async () => {
      openai.script({ kind: "hang" });
      const { llm, moves } = founders({ file: quick() });
      const seen = await lookBack(llm, { ms: 5000 });
      expect(seen.error).toBeUndefined();
      expect(seen.text).toBe("from openrouter");
      expect(seen.ms).toBeLessThan(5000);
      expect(openrouterAsked).toEqual([lunaThere]);
      expect((await moves()).map((move) => move.why)).toEqual(["timed_out"]);
    }
  );

  it("alone, as on beta and live, a hung OpenAI keeps the route's whole wait: the 12 s is only for OpenRouter behind it (MFV2)", async () => {
    expect(openaiRoutes.memory.budgetMs).toBeUndefined();
    openai.script({ kind: "hang" });
    const { llm } = founders({ file: foundersOnTheirOwnStack() });
    const seen = await lookBack(llm, { ms: 14_000 });
    expect(seen.text).toBeUndefined();
    expect(openrouterAsked).toEqual([]);
    expect(seen.ms).toBeGreaterThanOrEqual(13_500);
  }, 20_000);

  it("hanging, with the route's limits as the file sets them: OpenRouter still answers inside the look back's 20 s", async () => {
    openai.script({ kind: "hang" });
    const { llm } = founders();
    const seen = await lookBack(llm);
    expect(seen.error).toBeUndefined();
    expect(seen.text).toBe("from openrouter");
    expect(seen.ms).toBeLessThan(20_000);
  }, 25_000);
});

describe("the move is metered at OpenRouter's price, and the ceiling still stops the call (MFA3)", () => {
  it("charges the fallback at OpenRouter's list for Luna, on the founder", async () => {
    openai.script(quotaGone);
    const { llm, costs, composition } = founders();
    await lookBack(llm);
    await composition.meter.flush();
    const row = costs.find((each) => each.adapter === "openrouter");
    expect(row).toMatchObject({
      adapter: "openrouter",
      route: "memory",
      subjectRef: founder,
    });
    expect(row?.costMicros).toBe(
      openrouterModelPrice({
        kind: "model",
        state: "finished",
        model: lunaThere,
        // The fake's own usage: 12 in, 3 out.
        inputTokens: 12,
        outputTokens: 3,
      })
    );
    expect(costs.filter((each) => each.adapter === "openai")).toEqual(
      costs.filter(
        (each) => each.adapter === "openai" && (each.costMicros ?? 0) === 0
      )
    );
  });

  // 3,279 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it(
    "counts what OpenRouter charged toward the founder's ceiling, and stops the next call before either vendor",
    { timeout: 15_000 },
    async () => {
      openai.script(quotaGone);
      // A long look back, so its price is whole micros: 50,000 in and 2,000 out.
      openrouterAnswers = (sent) =>
        Promise.resolve(
          sent.stream === true
            ? streamResponse(
                chatStream(sent.model, "from openrouter", {
                  prompt_tokens: 50_000,
                  completion_tokens: 2000,
                })
              )
            : Response.json(
                chatCompletion(sent.model, "from openrouter", {
                  prompt_tokens: 50_000,
                  completion_tokens: 2000,
                })
              )
        );
      const { llm, composition } = founders({
        rows: [{ path: "markets.us.spend.ceilingMicros", value: 1000 }],
      });
      const first = await lookBack(llm);
      expect(first.text).toBe("from openrouter");
      await composition.meter.flush();
      // The meter keeps a reading for 3 s (G34: one call past the ceiling at most), so wait it out.
      await new Promise((resolve) => setTimeout(resolve, 3100));
      expect(await composition.meter.spendState("us", founder)).toBe("ceiling");
      openrouterAsked = [];
      openaiAsked = [];
      const stopped = await lookBack(llm);
      expect(stopped.text).toBeUndefined();
      expect(stopped.error).toMatchObject({ code: "spend.ceiling" });
      expect(openrouterAsked).toEqual([]);
      expect(openaiAsked).toEqual([]);
    }
  );
});

describe("with OpenRouter failing too, the caller gets the route's own honest failure, not a hang (ORV6, ORV14)", () => {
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
      "its new-account limit is hit",
      () =>
        errorResponse(
          429,
          `Rate limit exceeded: new-account-rpm/${lunaThere}. Rate limit reached: new accounts are limited to 20 requests per minute for this model.`
        ),
    ],
    ["it is down too", () => errorResponse(503, "Service unavailable")],
  ] as const)(
    "%s: one failure, said as OpenAI's, as on the founders' own stack",
    async (_case, answer) => {
      const down: FakeReply = { kind: "http", status: 503 };
      openai.script(down);
      const before = await lookBack(
        founders({ file: foundersOnTheirOwnStack() }).llm
      );
      openai.script(down);
      openrouterAnswers = () => Promise.resolve(answer());
      const seen = await lookBack(founders().llm);
      expect(openrouterAsked.length).toBeGreaterThan(0);
      expect(seen.text).toBeUndefined();
      expect(String(seen.error)).toBe(String(before.error));
    }
  );

  // 4,059 ms at the gate's own load: the caller's own 4 s limit runs out in it, so the 5 s default left 1 s (B2T3).
  it(
    "both hanging: the call ends at the caller's own limit, with nothing left waiting",
    { timeout: 15_000 },
    async () => {
      openai.script({ kind: "hang" });
      openrouterAnswers = (_sent, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The call was aborted.", "AbortError"));
          });
        });
      const seen = await lookBack(founders({ file: quick() }).llm, {
        ms: 4000,
      });
      expect(seen.text).toBeUndefined();
      expect(seen.error).toBeDefined();
      expect(seen.ms).toBeLessThan(4000 + 500);
    }
  );
});

describe("a founder's group stays on OpenAI alone (BV1, MFA5)", () => {
  it("a group's look back never reaches OpenRouter, even with OpenAI out of credit, and nothing counts as moved", async () => {
    openai.script(quotaGone);
    const { llm, moves } = founders();
    const seen = await lookBack(llm, { inGroup: true });
    expect(openrouterAsked).toEqual([]);
    expect(seen.text).toBeUndefined();
    expect(seen.error).toBeDefined();
    expect(await moves()).toEqual([]);
  });

  it("a one-off call that does not say whether it holds a group's words is read as a group's (MFV3)", async () => {
    openai.script(quotaGone);
    const { llm, moves } = founders();
    await expect(
      llm.complete(
        {
          route: "memory",
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: "made-up lines to read back" }],
            },
          ],
          maxOutputTokens: 300,
        },
        ctl()
      )
    ).rejects.toBeInstanceOf(Error);
    expect(openrouterAsked).toEqual([]);
    expect(await moves()).toEqual([]);
  });

  it("the founder's own look back beside it does reach OpenRouter", async () => {
    openai.script(quotaGone);
    const seen = await lookBack(founders().llm, { inGroup: false });
    expect(seen.text).toBe("from openrouter");
  });
});

/** An hour of minute ticks on these measures, and every page that went out. */
function pagesOver(measures: readonly AlertMeasure[]) {
  const start = Date.parse("2026-11-18T14:00:00Z");
  let states: readonly AlertState[] = [];
  const pages: string[] = [];
  for (let minute = 0; minute < 60; minute += 1) {
    const result = evaluateAlerts({
      rules: alertRules,
      measures,
      states,
      now: start + minute * 60_000,
    });
    states = result.states;
    pages.push(
      ...result.events
        .filter((event) => pagesNow(event))
        .map((event) => `${event.rule} ${event.scope}`)
    );
  }
  return pages;
}

describe("the operators hear once (ORV5, MFA3)", () => {
  it("an outage across many look backs is one AL22 page, not one a call", async () => {
    openai.script({ kind: "http", status: 503 });
    const { llm, moves } = founders();
    /* oxlint-disable eslint/no-await-in-loop -- A founder's turns come one after another. */
    for (let call = 0; call < 5; call += 1) await lookBack(llm);
    /* oxlint-enable eslint/no-await-in-loop */
    const moved = await moves();
    expect(moved).toHaveLength(5);
    expect(
      pagesOver([
        {
          rule: "AL22",
          scope: "route:memory.openai.openrouter.outage",
          moved: moved.length,
        },
      ])
    ).toEqual(["AL22 route:memory.openai.openrouter.outage"]);
  });

  it("credit gone for an hour is AL6 alone, with memory and the four routes moving beside it", () => {
    const routes = ["reply", "coordinator", "deep", "vision", "memory"];
    expect(
      pagesOver([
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
      ])
    ).toEqual(["AL6 adapter:openai"]);
  });
});

describe("the doctor holds each route to an eval where it is answered (MFA1, MFA3)", () => {
  const declarations = adapterRegistry.map((definition) => definition.handling);
  /** What the doctor says of the founders' market at `internal` about route evals. */
  const unevaluated = (file: ControlPlane) => {
    const plane = buildEffectiveControlPlane({
      file,
      declarations,
      layers: [
        {
          source: "db",
          entries: [{ path: "markets.us.status", value: "internal" }],
        },
      ],
    }).plane;
    return runDoctor(
      {
        plane,
        policyVersion: policyVersionOf(plane, declarations),
        catalog: buildAdapterCatalog(adapterRegistry),
        now: Date.parse("2026-11-18T12:00:00Z"),
        production: false,
        signoffs: everySignoff,
      },
      { rejected: [], shadowedEnvPaths: [] }
    )
      .findings.filter(
        (finding) =>
          finding.market === "us" &&
          finding.code === "market.route_not_evaluated"
      )
      .map((finding) => finding.detail);
  };

  it("finds every route on record as the file stands, and asks nothing of OpenRouter on triage or the judge, which it never answers", () => {
    expect(unevaluated(controlPlane)).toEqual([]);
  });

  it("asks for OpenRouter's memory pass, which the move rests on", () => {
    const file = planeWith(controlPlane, [
      [
        "routeEvals",
        controlPlane.routeEvals
          .filter(
            (record) =>
              !(record.adapter === "openrouter" && record.route === "memory")
          )
          .map((record) => jsonValueSchema.parse(record)),
      ],
    ]);
    expect(unevaluated(file)).toEqual([
      expect.stringContaining('route "memory" on "openrouter"'),
    ]);
  });

  // The judge asks through its own family, never the route's chain: an adapter put there is held
  // to the judge's own eval, which OpenRouter failed 3 of 21, not to triage's (MFV1).
  it("asks a judge pass of OpenRouter put in the judge's family, where triage's would not do", () => {
    const file = planeWith(controlPlane, [
      [
        "stacks.openrouter-fallback.llm.decide.judge",
        ["typesafe", "openai", "openrouter"],
      ],
      [
        "routeEvals",
        [
          ...controlPlane.routeEvals.map((record) =>
            jsonValueSchema.parse(record)
          ),
          {
            adapter: "openrouter",
            route: "triage",
            model: lunaThere,
            at: "2026-11-18",
            passed: 3,
            total: 3,
            questions: deployedTriageQuestions,
          },
        ],
      ],
    ]);
    expect(unevaluated(file)).toEqual([
      expect.stringContaining(
        `the judge's questions on "openrouter": model "${lunaThere}" has no route eval on record`
      ),
    ]);
  });

  it("asks the judge's family for OpenAI's judge pass, and Jev, which answers quick questions alone, for triage's", () => {
    const file = planeWith(controlPlane, [
      [
        "routeEvals",
        controlPlane.routeEvals
          .filter(
            (record) =>
              !(record.adapter === "openai" && record.route === "judge")
          )
          .map((record) => jsonValueSchema.parse(record)),
      ],
    ]);
    expect(unevaluated(file)).toEqual([
      expect.stringContaining(`the judge's questions on "openai"`),
    ]);
  });
});
