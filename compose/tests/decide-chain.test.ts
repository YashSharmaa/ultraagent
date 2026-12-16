/**
 * Real wiring for quick decisions: the real gate, policy and recorder, the real vendor adapter on
 * a real local server speaking its wire format, and a fixture standing in for the next on the chain.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { typesafeDefinition } from "@adapters/llm/typesafe/definition";
import { createComposition } from "@compose/stack";
import type { ControlPlaneInput, DecisionRow } from "@core/control-plane/types";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import { defineAdapter, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { DecideRequest, LlmPort } from "@core/ports/llm";
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import {
  betaSubject,
  permissivePolicy,
  testHandling,
  testNow,
  testPlane,
} from "@tests/helpers/control-plane";
import { testQuestion } from "@tests/helpers/questions";
import { fixturePrompts } from "@tests/helpers/registered-text";

const operator = "bbbbbbbbbbbbbbbb";

let fake: FakeTypesafe;
let answeredByNext: DecideRequest[];
let decisions: DecisionRow[];
let accountFailures: string[];
/** The kind each report named (BAL2): a 402 is credit run out. */
let accountKinds: (string | undefined)[];

beforeAll(async () => {
  fake = await startFakeTypesafe();
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.calls.length = 0;
  fake.rule(undefined);
  fake.outcomes([]);
  answeredByNext = [];
  decisions = [];
  accountFailures = [];
  accountKinds = [];
});

function nextVendor(): AnyAdapterDefinition {
  return defineAdapter({
    handling: testHandling("next-vendor", "llm"),
    create: (): LlmPort => ({
      decide(request) {
        answeredByNext.push(request);
        return Promise.resolve({
          answers: [],
          usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
        });
      },
      complete: () => Promise.reject(new PortError("x", "not used")),
      runtimeModel: () => Promise.reject(new PortError("x", "not used")),
    }),
  });
}

/**
 * The vendor's declaration as a deployment with a zero-retention agreement in writing sets it:
 * `activeForUs` and `contractRef` both, and no `open-retention` exception.
 */
const typesafeWithAgreement = {
  ...typesafeDefinition,
  handling: {
    ...typesafeDefinition.handling,
    retention: {
      ...typesafeDefinition.handling.retention,
      zdr: {
        ...typesafeDefinition.handling.retention.zdr,
        activeForUs: true,
        contractRef: "The deployment's own agreement, by its reference",
      },
    },
    namedExceptions: [],
  },
} satisfies AnyAdapterDefinition;

/** A beta market, a market at internal and a live one, each with the same chain. */
function compose(
  edit?: (input: ControlPlaneInput) => void,
  vendor: AnyAdapterDefinition = typesafeDefinition
) {
  const route = { model: "jev-1.14.0", firstOutputMs: 300 };
  const file = testPlane((input) => {
    const { main } = input.stacks;
    const table = main?.llm.routes["llm-a"];
    if (main && table) {
      main.llm.adapters = ["next-vendor"];
      main.llm.routes = { "next-vendor": table };
      main.llm.decide = { message: ["typesafe", "next-vendor"] };
      main.llm.decideModels = { typesafe: route };
    }
    const policy = {
      ...permissivePolicy,
      namedExceptions: [...permissivePolicy.namedExceptions, "open-retention"],
    } satisfies typeof permissivePolicy;
    for (const market of Object.values(input.markets)) {
      market.dataPolicy = policy;
      market.overrides = {};
    }
    const { us } = input.markets;
    if (us) {
      input.markets.in = {
        ...us,
        status: "internal",
        countries: ["IN"],
        dataPolicy: policy,
      };
    }
    input.routeEvals = [];
    edit?.(input);
  });
  return createComposition({
    file,
    registry: [vendor, nextVendor()],
    readEnv: (name) =>
      name === "TYPESAFE_API_KEY" ? "fake-typesafe-key" : undefined,
    production: false,
    // The test words its own questions and texts as fixtures, which the gate holds here alone
    // (decision PRG95).
    measuredPrompts: fixturePrompts,
    fetch: fake.fetch,
    now: () => testNow,
    decisionSink: (rows) => {
      decisions.push(...rows);
      return Promise.resolve();
    },
    onAccountFailure: (adapter, _market, kind) => {
      accountFailures.push(adapter);
      accountKinds.push(kind);
    },
  });
}

function callAs(market: string, subject?: string): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(5000),
    correlationHash: subject,
    trace: { traceId: "a".repeat(32) },
  };
}

const request: DecideRequest = {
  route: "triage",
  family: "message",
  input: [{ role: "user", content: [{ type: "text", text: "made-up words" }] }],
  questions: [
    testQuestion({ id: "plain", kind: "predicate", prompt: "Is it plain?" }),
  ],
  oneJudgment: [
    testQuestion({ id: "one", kind: "predicate", prompt: "Is it one thing?" }),
  ],
};

describe("who answers a quick question, with the real declaration, which records no agreement", () => {
  it("a beta market never reaches the vendor with a person's words, and the next answers", async () => {
    const composition = compose();
    await composition
      .stackFor("ca")
      .llm.decide(request, callAs("ca", betaSubject));
    expect(fake.calls).toEqual([]);
    expect(answeredByNext).toHaveLength(1);
    expect(answeredByNext[0]?.questions[0]?.id).toBe("plain");
    await composition.flushDecisions();
    expect(
      decisions.filter(
        ({ adapter, reason }) =>
          adapter === "typesafe" && reason === "policy.retention_open_ended"
      )
    ).toHaveLength(1);
  });

  it("a live market never does either, and says so once however many messages come", async () => {
    const composition = compose();
    const { llm } = composition.stackFor("us");
    await llm.decide(request, callAs("us"));
    await llm.decide(request, callAs("us"));
    expect(fake.calls).toEqual([]);
    expect(answeredByNext).toHaveLength(2);
    await composition.flushDecisions();
    expect(
      decisions.filter(({ adapter }) => adapter === "typesafe")
    ).toHaveLength(1);
  });

  it("a call that holds nothing a person wrote may go to it from any market", async () => {
    const composition = compose();
    await composition
      .stackFor("us")
      .llm.decide({ ...request, holdsNoPersonWords: true }, callAs("us"));
    expect(fake.calls).toHaveLength(1);
    expect(answeredByNext).toEqual([]);
  });

  it("a market at internal sends it the one-judgment questions, as an exception on the record", async () => {
    const composition = compose();
    const { llm } = composition.stackFor("in", { asDeployment: true });
    const result = await llm.decide(request, callAs("in", operator));
    expect(result.asked).toBe("one_judgment");
    expect(Object.keys(fake.calls[0]?.body.questions ?? {})).toEqual(["one"]);
    await composition.flushDecisions();
    expect(
      decisions.find(({ outcome }) => outcome === "exception")?.reason
    ).toBe("open-retention");
  });
});

/**
 * The gate line a recorded agreement changes: with zero retention declared active and its
 * reference recorded (and the master agreement's own use of customer data kept as a carve-out),
 * the declaration reaches Jev at every status, on no exception, where without one beta and live
 * go to the next on the chain.
 */
describe("who answers a quick question, for a deployment that records a zero-retention agreement", () => {
  it.each([
    ["ca", betaSubject],
    ["us", undefined],
  ] as const)(
    "%s, above internal, sends it a person's words and the next is not asked",
    async (market, subject) => {
      const composition = compose(undefined, typesafeWithAgreement);
      const result = await composition
        .stackFor(market)
        .llm.decide(request, callAs(market, subject));
      expect(result.asked).toBe("one_judgment");
      expect(fake.calls).toHaveLength(1);
      expect(answeredByNext).toEqual([]);
      await composition.flushDecisions();
      expect(
        decisions.filter(
          ({ reason }) =>
            reason === "policy.retention_open_ended" ||
            reason === "open-retention"
        )
      ).toEqual([]);
    }
  );

  it("a market at internal sends it the same, and no exception is on the record", async () => {
    const composition = compose(undefined, typesafeWithAgreement);
    const { llm } = composition.stackFor("in", { asDeployment: true });
    const result = await llm.decide(request, callAs("in", operator));
    expect(result.asked).toBe("one_judgment");
    expect(fake.calls).toHaveLength(1);
    await composition.flushDecisions();
    expect(decisions.filter(({ outcome }) => outcome === "exception")).toEqual(
      []
    );
  });
});

describe("when the vendor fails", () => {
  const atInternal = () => compose().stackFor("in", { asDeployment: true }).llm;

  it.each([429, 529, 500, 422])(
    "%i goes to the next on the chain, which gets the words it was measured on",
    async (status) => {
      fake.outcomes([{ status }]);
      const result = await atInternal().decide(request, callAs("in", operator));
      expect(answeredByNext).toHaveLength(1);
      expect(answeredByNext[0]?.questions[0]?.id).toBe("plain");
      // The answer says it is the failover's, so a reading whose yes counts from a measured arm
      // alone holds on it (OA20).
      expect(result.answeredBy).toBe("next-vendor");
    }
  );

  it("an answer from the first on the chain names it", async () => {
    const result = await atInternal().decide(request, callAs("in", operator));
    expect(answeredByNext).toEqual([]);
    expect(result.answeredBy).toBe("typesafe");
  });

  it("a hung call goes to the next, inside the route's limit", async () => {
    fake.outcomes([{ hangMs: 3000 }]);
    const started = Date.now();
    await atInternal().decide(request, callAs("in", operator));
    expect(answeredByNext).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("an account with nothing left goes to the next, and an operator hears", async () => {
    fake.outcomes([{ status: 402 }]);
    await atInternal().decide(request, callAs("in", operator));
    expect(answeredByNext).toHaveLength(1);
    expect(accountFailures).toEqual(["typesafe"]);
    expect(accountKinds).toEqual(["out_of_credit"]);
  });

  it("with nobody left it is an error, and never an answer of no", async () => {
    fake.outcomes([{ status: 529 }]);
    const composition = compose((input) => {
      const { main } = input.stacks;
      if (main) main.llm.decide = { message: ["typesafe"] };
    });
    await expect(
      composition
        .stackFor("in", { asDeployment: true })
        .llm.decide(request, callAs("in", operator))
    ).rejects.toMatchObject({ code: "llm.unavailable" });
  });
});

describe("the kill switch", () => {
  it("reaches the very next call, and the next on the chain answers", async () => {
    const composition = compose((input) => {
      input.adapters = { typesafe: { enabled: false } };
    });
    await composition
      .stackFor("in", { asDeployment: true })
      .llm.decide(request, callAs("in", operator));
    expect(fake.calls).toEqual([]);
    expect(answeredByNext).toHaveLength(1);
  });
});
