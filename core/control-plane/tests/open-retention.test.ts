/**
 * A vendor whose terms set no limit on how long it keeps what it reads. It takes a person's words
 * only from a market at `internal`, on a declared exception, until an agreement is on record.
 */
import { describe, expect, it } from "vitest";
import {
  decideChainsOf,
  llmAdaptersHoldingWords,
  resolveChain,
  retentionGaps,
} from "@core/control-plane/chain";
import { decide } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type {
  ControlPlaneInput,
  DataHandlingInput,
  DataPolicy,
  DecideFamily,
} from "@core/control-plane/types";
import {
  betaSubject,
  permissivePolicy,
  testAdapter,
  testAdapters,
  testPlane,
  testPlaneInput,
  testWorld,
} from "@tests/helpers/control-plane";

const route = { model: "quick-test" };
const healthy = {
  applied: [],
  rejected: [],
  shadowedEnvPaths: [],
  loosenedByEnv: [],
};

const openRetention: Partial<DataHandlingInput> = {
  retention: {
    defaultContentDays: "no-fixed-limit",
    zdr: { available: true, activeForUs: false, carveOuts: [] },
    metadataDays: "unknown",
  },
  namedExceptions: [
    {
      id: "open-retention",
      covers: ["retention"],
      note: "Its terms name no period, and our own testers' words go there.",
    },
  ],
};

const quickVendor = (edit?: Partial<DataHandlingInput>) =>
  testAdapter("quick", "llm", { ...openRetention, ...edit });

/** Quick questions go to the vendor first, and policy says who can reach it. */
function plane(edit?: (input: ControlPlaneInput) => void) {
  return testPlane((input) => {
    const { main } = input.stacks;
    if (main) {
      main.llm.decide = { message: ["quick", "llm-a"] };
      main.llm.decideModels = { quick: route };
    }
    const policy: DataPolicy = {
      ...permissivePolicy,
      namedExceptions: [...permissivePolicy.namedExceptions, "open-retention"],
    };
    for (const market of Object.values(input.markets)) {
      market.dataPolicy = policy;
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
    input.routeEvals = [
      ...(input.routeEvals ?? []),
      {
        adapter: "quick",
        route: "triage",
        model: "quick-test",
        at: "2026-11-05",
        passed: 1,
        total: 1,
      },
    ];
    edit?.(input);
  });
}

function world(
  edit?: (input: ControlPlaneInput) => void,
  vendor = quickVendor()
) {
  return testWorld(plane(edit), [...testAdapters, vendor]);
}

const messageFamily: DecideFamily = "message";
const asked = {
  decideFamily: messageFamily,
  betaAllowlisted: true,
  internalSubject: true,
};

const chainOf = (
  from: ReturnType<typeof world>,
  market: string,
  options: { readonly carriesPersonWords?: boolean } = {}
) =>
  resolveChain(from, market, "llm", { ...asked, ...options }).chain.map(
    ({ adapter }) => adapter
  );

describe("a vendor with no limit on what it keeps", () => {
  it("is kept off a person's words in a beta market, and the next on the chain answers", () => {
    const here = world();
    const resolution = resolveChain(here, "ca", "llm", {
      decideFamily: "message",
      betaAllowlisted: true,
    });
    expect(resolution.chain.map(({ adapter }) => adapter)).toEqual(["llm-a"]);
    expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe(
      "policy.retention_open_ended"
    );
  });

  it("is kept off them in a live market", () => {
    expect(chainOf(world(), "us")).toEqual(["llm-a"]);
  });

  it("counts a call that says nothing about what it holds as holding them", () => {
    const decision = decide(world(), {
      market: "us",
      port: "llm",
      adapter: "quick",
      decideFamily: "message",
    });
    expect(decision.outcome).toBe("deny");
  });

  it("can answer what holds nothing a person wrote, anywhere", () => {
    expect(chainOf(world(), "us", { carriesPersonWords: false })).toEqual([
      "quick",
      "llm-a",
    ]);
  });

  it("takes them from a market at internal, on the exception, and that is on the record", () => {
    const here = world();
    const resolution = resolveChain(here, "in", "llm", asked);
    expect(resolution.chain.map(({ adapter }) => adapter)).toEqual([
      "quick",
      "llm-a",
    ]);
    expect(resolution.chain[0]?.decision.exceptions).toEqual([
      { id: "open-retention", adapter: "quick", covers: ["retention"] },
    ]);
  });

  it("uses no exception at a market at internal when the call holds no words", () => {
    const decision = decide(world(), {
      market: "in",
      port: "llm",
      adapter: "quick",
      decideFamily: "message",
      carriesPersonWords: false,
      internalSubject: true,
    });
    expect(decision.outcome).toBe("allow");
    expect(decision.exceptions).toEqual([]);
  });

  it("needs the market to list the exception, even at internal", () => {
    const here = world((input) => {
      if (input.markets.in) {
        input.markets.in.dataPolicy = permissivePolicy;
      }
    });
    const resolution = resolveChain(here, "in", "llm", asked);
    expect(resolution.chain.map(({ adapter }) => adapter)).toEqual(["llm-a"]);
    expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe(
      "policy.named_exception_not_listed"
    );
  });

  it("cannot be waved through by a declaration that asks a different exception to cover it", () => {
    const vendor = quickVendor({
      namedExceptions: [
        {
          id: "abuse-carveout",
          covers: ["retention"],
          note: "Asks for what it cannot have.",
        },
      ],
    });
    const decision = decide(world(undefined, vendor), {
      market: "us",
      port: "llm",
      adapter: "quick",
      decideFamily: "message",
    });
    expect(decision.reasons.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        "policy.exception_overreach",
        "policy.retention_open_ended",
      ])
    );
  });

  it("needs evidence as well as a flag: active with no agreement named is still open", () => {
    const vendor = quickVendor({
      retention: {
        defaultContentDays: "no-fixed-limit",
        zdr: { available: true, activeForUs: true, carveOuts: [] },
        metadataDays: "unknown",
      },
    });
    expect(chainOf(world(undefined, vendor), "us")).toEqual(["llm-a"]);
  });

  it("reaches any market once an agreement is on its declaration", () => {
    const vendor = quickVendor({
      retention: {
        defaultContentDays: "no-fixed-limit",
        zdr: {
          available: true,
          activeForUs: true,
          carveOuts: [],
          contractRef: "https://vendor.example/zdr-agreement",
        },
        metadataDays: "unknown",
      },
    });
    const here = world(undefined, vendor);
    expect(chainOf(here, "us")).toEqual(["quick", "llm-a"]);
    expect(chainOf(here, "ca")).toEqual(["quick", "llm-a"]);
    // And it no longer needs the exception, so it does not say it used one.
    expect(
      resolveChain(here, "in", "llm", asked).chain[0]?.decision.exceptions
    ).toEqual([]);
  });

  it("takes synthetic text in a dev market, with no exception", () => {
    const here = testWorld(plane(), [...testAdapters, quickVendor()], {
      production: false,
    });
    const resolution = resolveChain(here, "dev", "llm", asked);
    expect(resolution.chain.map(({ adapter }) => adapter)).toEqual([
      "quick",
      "llm-a",
    ]);
    expect(resolution.chain[0]?.decision.exceptions).toEqual([]);
  });

  it("is unreachable with no key, in favour of the next on the chain", () => {
    const here = {
      ...world(),
      envFor: () => ({}),
    };
    expect(chainOf(here, "in")).toContain("llm-a");
  });
});

describe("the kill switch", () => {
  it("takes it off everywhere, within the next decision", () => {
    const here = world((input) => {
      input.adapters = { quick: { enabled: false } };
    });
    const resolution = resolveChain(here, "in", "llm", asked);
    expect(resolution.chain.map(({ adapter }) => adapter)).toEqual(["llm-a"]);
    expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe(
      "toggle.adapter_off"
    );
  });

  it("takes it off one market, and a database row may do either", () => {
    const here = world((input) => {
      if (input.markets.in)
        input.markets.in.adapters = { quick: { enabled: false } };
    });
    expect(chainOf(here, "in")).toEqual(["llm-a"]);
    const file = plane();
    const applied = buildEffectiveControlPlane({
      file,
      declarations: [],
      layers: [
        {
          source: "db",
          entries: [{ path: "adapters.quick.enabled", value: false }],
        },
      ],
    });
    expect(applied.rejected).toEqual([]);
    expect(applied.plane.adapters.quick?.enabled).toBe(false);
  });
});

describe("what a row cannot do", () => {
  it("cannot add the exception to a market that does not list it", () => {
    const file = plane((input) => {
      if (input.markets.in) input.markets.in.dataPolicy = permissivePolicy;
    });
    const applied = buildEffectiveControlPlane({
      file,
      declarations: [],
      layers: [
        {
          source: "db",
          entries: [
            {
              path: "markets.in.dataPolicy.namedExceptions",
              value: ["open-retention"],
            },
          ],
        },
      ],
    });
    expect(applied.rejected.length).toBeGreaterThan(0);
    expect(applied.plane.markets.in?.dataPolicy.namedExceptions).not.toContain(
      "open-retention"
    );
  });
});

describe("a chain per family and market", () => {
  it("lets a market give one family its own chain", () => {
    const here = world((input) => {
      if (input.markets.in) {
        input.markets.in.overrides = {
          llm: { decide: { message: ["llm-b"] } },
        };
      }
    });
    expect(chainOf(here, "in")).toEqual(["llm-b"]);
    expect(chainOf(here, "us")).toEqual(["llm-a"]);
  });

  it("sends a family nobody listed to the market's model chain", () => {
    const here = world();
    expect(
      resolveChain(here, "in", "llm", {
        ...asked,
        decideFamily: "picture",
      }).chain.map(({ adapter }) => adapter)
    ).toEqual(["llm-a", "llm-b"]);
  });

  it("says who answers what, and a turn's chain knows nothing of it", () => {
    const here = plane();
    expect(decideChainsOf(here, "us").get("quick")).toEqual(["message"]);
    expect(
      resolveChain(world(), "in", "llm", {
        betaAllowlisted: true,
        internalSubject: true,
      }).chain.map(({ adapter }) => adapter)
    ).toEqual(["llm-a", "llm-b"]);
  });

  it("refuses a chain whose adapter has no model on the stack", () => {
    const input = testPlaneInput();
    const { main } = input.stacks;
    if (main) main.llm.decide = { message: ["nobody"] };
    expect(() => testPlane((edit) => Object.assign(edit, input))).toThrow(
      /answers "message" questions and has no model/u
    );
  });
});

describe("who hears about it", () => {
  it("names the gap for a market it is kept off, and for one on the exception", () => {
    const here = world();
    expect(retentionGaps(here, "us")).toEqual([
      { adapter: "quick", families: ["message"], standing: "kept_off" },
    ]);
    expect(retentionGaps(here, "in")).toEqual([
      { adapter: "quick", families: ["message"], standing: "on_exception" },
    ]);
    const { findings } = runDoctor(here, healthy);
    const codes = findings.map(({ code, market }) => `${code}:${market ?? ""}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        "market.vendor_retention_gap:us",
        "market.vendor_retention_gap:ca",
        "market.vendor_retention_exception:in",
        "adapter.retention_open_ended:",
      ])
    );
  });

  it("says nothing once the agreement is recorded", () => {
    const vendor = quickVendor({
      retention: {
        defaultContentDays: "no-fixed-limit",
        zdr: {
          available: true,
          activeForUs: true,
          carveOuts: [],
          contractRef: "https://vendor.example/zdr-agreement",
        },
        metadataDays: "unknown",
      },
    });
    const { findings } = runDoctor(world(undefined, vendor), healthy);
    expect(findings.filter(({ code }) => code.includes("retention"))).toEqual(
      []
    );
  });

  it("does not count a vendor it is kept off among who holds their words", () => {
    const here = world();
    expect(llmAdaptersHoldingWords(here, "us")).toEqual(["llm-a", "llm-b"]);
    expect(llmAdaptersHoldingWords(here, "in")).toEqual([
      "llm-a",
      "llm-b",
      "quick",
    ]);
  });

  it("makes a model chain refuse it, because it cannot write", () => {
    const vendor = { ...quickVendor(), decideOnly: true };
    const here = world((input) => {
      const main = input.stacks.main;
      const table = main?.llm.routes["llm-a"];
      if (main && table) {
        main.llm.routes.quick = table;
        main.llm.adapters = ["quick", "llm-a"];
      }
    }, vendor);
    const { findings } = runDoctor(here, healthy);
    expect(findings.map(({ detail }) => detail).join(" ")).toMatch(
      /only answers quick questions, so it cannot be on a model chain/u
    );
  });

  it("keeps the beta subject the allowlist let in on the next vendor too", () => {
    const here = world();
    const resolution = resolveChain(here, "ca", "llm", {
      decideFamily: "message",
      betaAllowlisted: betaSubject.length > 0,
    });
    expect(resolution.error).toBeNull();
  });
});
