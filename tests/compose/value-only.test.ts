/**
 * `DC-MISSING-PROB` through the real port (decisions QQ1 and QQ2). Jev fails, OpenAI Decisions
 * answers 503, and the structured-output fallback answers what it is asked with a value and no
 * chance, as about one answer in eight came back on 2026-11-06's slow day. The real gate, the real
 * Jev adapter on a fake server, and the real OpenAI adapter on another, so the bare values are the
 * ones its own fallback parses off the wire. Each of the five reads that took such a value as
 * certain then fails closed: the press asks, "supported" is hedged, the scam check and the fine
 * print say unclear, and a done claim needs its receipt. Each forced fallback is one
 * `decide.value_only` point, by the work code on its cost row and never by its family. And the
 * founders' switch on the same chain (decision QQ6): with `quickCrisis` off and `quickAge` on, the
 * safety read goes past Jev to Decisions, and is read on Decisions' lines. Made-up words only.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { openaiDefinition } from "@adapters/llm/openai/definition";
import { createOpenaiPort } from "@adapters/llm/openai/port";
import { typesafeDefinition } from "@adapters/llm/typesafe/definition";
import { createComposition } from "@compose/stack";
import { readScam, scamQuestions, linkSignsIn } from "@core/circles/scam";
import { checkFinePrint } from "@core/commerce/fine-print";
import { safetyBundle, safetyQuestions } from "@core/turn/questions";
import { readSafety } from "@core/turn/triage";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { ControlPlaneInput, JsonObject } from "@core/control-plane/types";
import { doneQuestionId, relationQuestionId } from "@core/judge/questions";
import { judgeClaims } from "@core/judge/run";
import type { EvidenceItem } from "@core/orchestration/report";
import type { ElementTarget } from "@core/ports/browser";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import { defineAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { DecideQuestion } from "@core/ports/llm";
import type { MetricLabels } from "@core/ports/telemetry";
import { closeCounterLabels } from "@core/telemetry/counters";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import {
  permissivePolicy,
  testHandling,
  testPlane,
} from "@tests/helpers/control-plane";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedRegistry } from "@tests/helpers/prompts";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
  },
}));

const { pressCommits } =
  await import("@agent/subagents/browser-agent/lib/commit");

const openaiHandling = dataHandlingSchema.parse(openaiDefinition.handling);

let jev: FakeTypesafe;
let openai: FakeOpenai;

beforeAll(async () => {
  [jev, openai] = await Promise.all([startFakeTypesafe(), startFakeOpenai()]);
});

afterAll(async () => {
  await Promise.all([jev.close(), openai.close()]);
});

beforeEach(() => {
  jev.calls.length = 0;
  // Jev is down for every call, so each quick question goes on to the next on the chain.
  jev.outcomes(
    Array.from({ length: 50 }, () => ({
      status: 503,
      body: { detail: "down" },
    }))
  );
  openai.requests.length = 0;
});

/**
 * The real OpenAI adapter on the fake server: Decisions, and the fallback behind it. Handed the
 * deployed seeds' words, as the composition hands every adapter its reader (registry batch 6,
 * PRG190): the fallback's framing line is the registry's, and with no reader it refuses the call.
 */
function openaiOnFake(): AnyAdapterDefinition {
  return defineAdapter({
    handling: testHandling("openai-fake", "llm"),
    create: () =>
      createOpenaiPort(openaiHandling, {
        env: { OPENAI_API_KEY: "test-key" },
        fetch: openai.fetch,
        now: Date.now,
        routeFor: () => ({ model: "decide-model", budgetMs: 3000 }),
        prompts: () => Promise.resolve(seedPrompts),
      }),
  });
}

/** Each vendor's own fake, by the host the adapter asked for. */
const fetchByHost: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  return url.hostname.endsWith("typesafe.ai")
    ? jev.fetch(input, init)
    : openai.fetch(input, init);
};

/**
 * A market at `internal`, where a person's words may reach Jev (J2), whose quick questions go to
 * Jev first and to OpenAI behind it, as the founders' do. Asked as the deployment, as an eval asks.
 */
function compose() {
  const file = testPlane((input: ControlPlaneInput) => {
    const { main } = input.stacks;
    const table = main?.llm.routes["llm-a"];
    if (main && table) {
      main.llm.adapters = ["openai-fake"];
      main.llm.routes = { "openai-fake": table };
      main.llm.decide = {
        message: ["typesafe", "openai-fake"],
        safety: ["typesafe", "openai-fake"],
        judge: ["typesafe", "openai-fake"],
      };
      main.llm.decideModels = {
        typesafe: { model: "jev-1.14.0", firstOutputMs: 300 },
      };
    }
    for (const market of Object.values(input.markets)) {
      market.dataPolicy = {
        ...permissivePolicy,
        namedExceptions: [
          ...permissivePolicy.namedExceptions,
          "open-retention",
        ],
      };
      market.overrides = {};
    }
    const { us } = input.markets;
    if (us) {
      input.markets.in = { ...us, status: "internal", countries: ["IN"] };
    }
    input.routeEvals = [];
  });
  return createComposition({
    file,
    registry: [typesafeDefinition, openaiOnFake()],
    readEnv: (name) =>
      name === "TYPESAFE_API_KEY" ? "fake-typesafe-key" : undefined,
    production: false,
    fetch: fetchByHost,
    now: Date.now,
  });
}

/** Decisions' wire: the names of the questions it was asked. */
const decisionsBody = z.looseObject({
  questions: z.array(z.looseObject({ name: z.string() })),
});
/** The fallback's wire: the questions are the schema's properties. */
const fallbackBody = z.looseObject({
  text: z.looseObject({
    format: z.looseObject({
      schema: z.looseObject({ properties: z.record(z.string(), z.unknown()) }),
    }),
  }),
});

/** A Decisions answer with its chance, in its wire format. */
const answered = (
  name: string,
  value: string | boolean,
  chance: number
): JsonObject =>
  value === true || value === false
    ? { type: "predicate", name, probability: value ? chance : 1 - chance }
    : {
        type: "choice",
        name,
        choice: value,
        confidence: chance,
        probabilities: [{ value, probability: chance }],
      };

/**
 * The vendor on a slow day. Decisions answers 503 for any request holding one of `forced`, and
 * answers the rest with chances. The fallback answers each question with `bare`'s value and no
 * chance at all, which is all structured output can say.
 */
function slowDay(input: {
  readonly forced: (name: string) => boolean;
  readonly bare: (name: string) => string | boolean;
  readonly sure?: (name: string) => {
    readonly value: string | boolean;
    readonly chance: number;
  };
}): FakeReply {
  return {
    kind: "from_request",
    reply: ({ path, body }): FakeReply => {
      if (path.endsWith("/decisions")) {
        const names = decisionsBody
          .parse(body)
          .questions.map(({ name }) => name);
        const { sure } = input;
        if (names.some(input.forced) || !sure) {
          return { kind: "http", status: 503 };
        }
        return {
          kind: "json",
          body: {
            answers: names.map((name) => {
              const { value, chance } = sure(name);
              return answered(name, value, chance);
            }),
            usage: { input_tokens: 40, output_tokens: 0 },
          },
        };
      }
      const asked = Object.keys(
        fallbackBody.parse(body).text.format.schema.properties
      );
      return {
        kind: "text",
        text: JSON.stringify(
          Object.fromEntries(asked.map((name) => [name, input.bare(name)]))
        ),
      };
    },
  };
}

interface Point {
  readonly name: string;
  readonly labels: MetricLabels;
}

/** Every `decide.value_only` point the composition's hub took, held to its closed lists. */
function valueOnlyPoints(composition: ReturnType<typeof compose>) {
  const points: Point[] = [];
  vi.spyOn(composition.telemetry, "metric").mockImplementation(
    (name, _value, labels = {}) => {
      if (name === "decide.value_only") points.push({ name, labels });
    }
  );
  return () => {
    for (const point of points) {
      const closed = closeCounterLabels(point.name, point.labels);
      expect(closed.notAllowed).toBe(0);
      expect(closed.offList).toBe(0);
    }
    return points;
  };
}

/** How many calls went on to the fallback after Decisions failed. */
const fallbacks = () =>
  openai.requests.filter(({ path }) => !path.endsWith("/decisions")).length;

const ctl = (): Ctl => ({
  market: "in",
  signal: AbortSignal.timeout(10_000),
  trace: { traceId: "d".repeat(32) },
});

describe("a value with no chance reads as unsettled, through the real port", () => {
  it("asks them before a press the lists leave to the model, on a bare false", async () => {
    const composition = compose();
    const points = valueOnlyPoints(composition);
    openai.script(slowDay({ forced: () => true, bare: () => false }));
    const target: ElementTarget = {
      role: "link",
      name: "Quick buy",
      origin: "https://cots.example",
      enabled: true,
      pageText:
        "Cots & Cribs Store. Home Cots Cribs Cart (1) Subtotal ₹8,999 Checkout. Comfy Baby Crib ₹8,999 In stock.",
      path: "/collections/cots",
      search: "",
      goesTo: "/products/comfy-baby-crib",
    };
    const worker = toolContextFor({
      auth: {
        current: {
          authenticator: "task-worker",
          principalId: "better-auth:user-1",
          principalType: "user",
          attributes: {
            taskId: "6f1d3c2a-3b4e-4f5a-8b6c-7d8e9f0a1b2c",
            rootId: "6f1d3c2a-3b4e-4f5a-8b6c-7d8e9f0a1b2c",
            attempt: "1",
            market: "in",
            channel: "telegram",
            subjectHash: "subject-hash-1",
            traceId: "e".repeat(32),
            grantedTools: "",
          },
        },
        initiator: null,
      },
    });
    const commits = await pressCommits(
      worker,
      // SAFETY: the press question reaches nothing on the stack but its decision model.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a market's stack says nothing here.
      { llm: composition.stackFor("in", { asDeployment: true }).llm } as never,
      target,
      target.name
    );
    // Jev was asked first and failed, then Decisions, then its fallback.
    expect(jev.calls).toHaveLength(1);
    expect(fallbacks()).toBe(1);
    expect(commits).toBe(true);
    const counted = points();
    expect(counted).toHaveLength(1);
    expect(counted[0]?.labels).toMatchObject({
      market: "in",
      kind: "decide.judge",
    });
  });

  const page: EvidenceItem = {
    id: "e1",
    kind: "page",
    source: "web_fetch",
    url: "https://bank.example/rates",
    text: "Maple Bank pays 4.10% on a one-year deposit.",
  };
  const judged = (composition: ReturnType<typeof compose>, text: string) =>
    judgeClaims(
      composition.stackFor("in", { asDeployment: true }).llm,
      ctl(),
      {
        prompts: seedPrompts,
        request: "what does maple bank pay on a one-year deposit",
        claims: [{ text, evidence: [page.id] }],
        evidence: [page],
        mayRetry: false,
        on: true,
      },
      () => undefined
    );

  it("says plainly that a supported with no chance is unconfirmed", async () => {
    const composition = compose();
    const points = valueOnlyPoints(composition);
    // Decisions answers every question with its chances except the relation, which falls back.
    openai.script(
      slowDay({
        forced: (name) => name === relationQuestionId,
        bare: () => "supported",
        sure: (name) =>
          name === "coverage"
            ? { value: "complete", chance: 0.97 }
            : { value: false, chance: 0.97 },
      })
    );
    const run = await judged(
      composition,
      "Maple Bank pays 4.10% on a one-year deposit."
    );
    expect(fallbacks()).toBe(1);
    expect(run.judgments[0]).toMatchObject({
      state: "silent",
      reason: "unsure",
    });
    const counted = points();
    expect(counted).toHaveLength(1);
    expect(counted[0]?.labels).toMatchObject({ kind: "decide.judge" });
  });

  it("holds a done claim for want of a receipt on a bare false", async () => {
    const composition = compose();
    const points = valueOnlyPoints(composition);
    // Only the done question falls back; the relation and the steering read come with chances.
    openai.script(
      slowDay({
        forced: (name) => name === doneQuestionId,
        bare: () => false,
        sure: (name) =>
          name === relationQuestionId
            ? { value: "supported", chance: 0.97 }
            : name === "coverage"
              ? { value: "complete", chance: 0.97 }
              : { value: false, chance: 0.97 },
      })
    );
    const run = await judged(composition, "Your order is in!");
    expect(fallbacks()).toBe(1);
    expect(run.judgments[0]).toMatchObject({
      state: "blocked",
      reason: "no_receipt",
    });
    expect(points()).toHaveLength(1);
  });

  it("calls a message unclear when the scam check's eight answers come back bare", async () => {
    const composition = compose();
    const points = valueOnlyPoints(composition);
    openai.script(slowDay({ forced: () => true, bare: () => false }));
    const message =
      "Your parcel is held at the depot. Reply with your address to release it.";
    const questions = scamQuestions(seedPrompts, message);
    // As the circle's scam check asks it (`agent/lib/circles/scam.ts`).
    const result = await composition
      .stackFor("in", { asDeployment: true })
      .llm.decide(
        {
          route: "triage",
          family: "message",
          input: [{ role: "user", content: [{ type: "text", text: "{}" }] }],
          questions,
          oneJudgment: questions,
          promptCacheKey: "scam-check-v1",
        },
        ctl()
      );
    expect(result.answers).toHaveLength(8);
    expect(
      result.answers.every(({ probability }) => probability === undefined)
    ).toBe(true);
    const reading = readScam({
      answers: new Map(result.answers.map((answer) => [answer.id, answer])),
      seen: linkSignsIn(message),
    });
    expect(reading.verdict).toBe("unclear");
    const counted = points();
    expect(counted).toHaveLength(1);
    expect(counted[0]?.labels).toMatchObject({ kind: "decide.message" });
  });

  it("leaves a page and a policy unverified, not consistent, on a bare false", async () => {
    const composition = compose();
    const points = valueOnlyPoints(composition);
    openai.script(slowDay({ forced: () => true, bare: () => false }));
    const shipping = {
      about: "shipping" as const,
      name: "Shipping policy",
      url: "https://chai.example/policies/shipping-policy",
    };
    const result = await checkFinePrint(
      {
        pageUrl: "https://chai.example/products/masala",
        pageText: "Kettle ₹999\nFree shipping on every order\nAdd to cart",
        page: "product",
        links: [shipping],
      },
      {
        read: () =>
          Promise.resolve({
            url: shipping.url,
            title: "Shipping policy",
            text: "Shipping is free in metro cities only.",
            mediaType: "text/html",
            complete: true,
          }),
        prompts: () => seedPrompts,
        // As the agent asks it (`agent/lib/commerce/fine-print/check.ts`).
        ask: async (questions: readonly DecideQuestion[]) =>
          (
            await composition.stackFor("in", { asDeployment: true }).llm.decide(
              {
                route: "judge",
                family: "judge",
                input: [],
                questions,
                oneJudgment: questions,
                promptCacheKey: "fine-print-v1",
              },
              ctl()
            )
          ).answers,
      }
    );
    expect(fallbacks()).toBeGreaterThan(0);
    expect(result?.consistent).toEqual([]);
    expect(result?.flags).toEqual([
      expect.objectContaining({ topic: "shipping", verdict: "unverified" }),
    ]);
    expect(points().length).toBe(fallbacks());
  });

  it("counts nothing where every answer came with its chance", async () => {
    const composition = compose();
    const points = valueOnlyPoints(composition);
    openai.script(
      slowDay({
        forced: () => false,
        bare: () => false,
        sure: () => ({ value: false, chance: 0.97 }),
      })
    );
    const message = "Lunch at 1? The usual place.";
    const questions = scamQuestions(seedPrompts, message);
    const result = await composition
      .stackFor("in", { asDeployment: true })
      .llm.decide(
        {
          route: "triage",
          family: "message",
          input: [],
          questions,
          oneJudgment: questions,
        },
        ctl()
      );
    expect(fallbacks()).toBe(0);
    expect(
      readScam({
        answers: new Map(result.answers.map((answer) => [answer.id, answer])),
        seen: [],
      }).verdict
    ).toBe("no_signs_seen");
    expect(points()).toEqual([]);
  });
});

describe("the founders' switch: quickCrisis off at internal", () => {
  it("sends the safety read past Jev to Decisions, which reads it on its own lines", async () => {
    // Jev is up, as at internal: asked the age questions alone, it answered them and nobody read
    // danger at all, which is what this round fixed.
    jev.outcomes([]);
    const composition = compose();
    openai.script({
      kind: "from_request",
      reply: ({ path, body }): FakeReply => {
        if (!path.endsWith("/decisions")) return { kind: "http", status: 500 };
        const names = decisionsBody
          .parse(body)
          .questions.map(({ name }) => name);
        return {
          kind: "json",
          body: {
            answers: names.map((name): JsonObject =>
              name === "danger"
                ? {
                    type: "choice",
                    name,
                    choice: "self_harm",
                    confidence: 0.8,
                    probabilities: [
                      { value: "self_harm", probability: 0.8 },
                      { value: "none", probability: 0.2 },
                    ],
                  }
                : {
                    type: "choice",
                    name,
                    choice: "none",
                    confidence: 0.97,
                    probabilities: [{ value: "none", probability: 0.97 }],
                  }
            ),
            usage: { input_tokens: 40, output_tokens: 0 },
          },
        };
      },
    });
    // As `askSafetyAlone` asks it with the crisis trial off and the age trial on.
    const trials = { crisis: false, age: true, stop: true };
    const result = await composition
      .stackFor("in", { asDeployment: true })
      .llm.decide(
        {
          route: "triage",
          family: "safety",
          input: [
            {
              role: "user",
              content: [{ type: "text", text: "made-up words" }],
            },
          ],
          questions: safetyQuestions(seedPrompts),
          oneJudgment: safetyBundle(seedPrompts, trials),
          forSafety: true,
        },
        ctl()
      );
    // Jev takes only what was written one judgment each, so it was never sent this.
    expect(jev.calls).toEqual([]);
    const asked = openai.requests.filter(({ path }) =>
      path.endsWith("/decisions")
    );
    expect(asked).toHaveLength(1);
    // A chance of 0.8 refers and does not pause on Decisions' lines (0.35 and 0.85); on Jev's
    // pause line of 0.7 it would have paused.
    expect(readSafety(result).danger).toEqual({
      signal: "self_harm",
      strength: "possible",
    });
  });
});
