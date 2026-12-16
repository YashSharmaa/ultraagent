/**
 * What a wrong declaration or a careless caller tries, and what the engine does. A
 * declaration is what this system trusts, so it has to hold up against one that is
 * wrong, and not only against an outside attacker.
 */
import { describe, expect, it } from "vitest";
import { resolveChain } from "../chain";
import { decide, decideRules } from "../decide";
import type { PolicyAdapter } from "../decide";
import { decideDoor } from "../door";
import { runDoctor } from "../doctor";
import { validateControlPlane } from "../define";
import { dataHandlingSchema } from "../types";
import type {
  ChannelId,
  ControlPlaneInput,
  DataHandlingInput,
  DataPolicy,
} from "../types";
import {
  permissivePolicy,
  testAdapter,
  testAdapters,
  testHandling,
  testPlane,
  testPlaneInput,
  testWorld,
} from "@tests/helpers/control-plane";

const strict: DataPolicy = {
  allowProcessingIn: ["US"],
  allowAtRestIn: ["US"],
  allowMetadataIn: ["US"],
  requireNoTraining: true,
  requireZdrFor: ["search"],
  minEnforcement: "contract",
  namedExceptions: ["public-web"],
};

function strictWorld(
  adapter: PolicyAdapter,
  policy: DataPolicy = strict,
  edit?: (input: ControlPlaneInput) => void
) {
  return testWorld(
    testPlane((input) => {
      const market = input.markets.us;
      if (market) market.dataPolicy = policy;
      edit?.(input);
    }),
    [...testAdapters.filter((entry) => entry.id !== adapter.id), adapter]
  );
}

function verdict(
  edit: Partial<DataHandlingInput>,
  features: readonly string[] = [],
  policy: DataPolicy = strict
) {
  return decide(
    strictWorld(testAdapter("search-a", "search", edit), policy, (input) => {
      const market = input.markets.us;
      for (const feature of features) {
        if (market) market.features[feature] = true;
      }
    }),
    { market: "us", port: "search", adapter: "search-a", features }
  );
}

const codes = (decision: ReturnType<typeof decide>) =>
  decision.reasons.map((reason) => reason.code);

const unknownClaim = {
  geo: "UNKNOWN",
  scope: "global",
  enforcement: "endpoint-bound",
} as const;
const usClaim = {
  geo: "US",
  scope: "country",
  enforcement: "endpoint-bound",
} as const;

it("lets a clean declaration through, so the denials below mean something", () => {
  expect(verdict({}).outcome).toBe("allow");
});

describe("unknown means deny, for every claim", () => {
  it.each([["tlsTermination"], ["humanAccess"]] as const)(
    "an unknown %s denies in a market that sets a minimum enforcement",
    (claim) => {
      expect(verdict({ [claim]: unknownClaim }).outcome).toBe("deny");
    }
  );

  it.each([["tlsTermination"], ["humanAccess"]] as const)(
    "an unknown %s is only shown in a market with no minimum and no list",
    (claim) => {
      const policy = { ...permissivePolicy, requireZdrFor: [] };
      expect(verdict({ [claim]: unknownClaim }, [], policy).outcome).toBe(
        "allow"
      );
    }
  );

  it.each([
    ["unknown content", { defaultContentDays: "unknown", metadataDays: 0 }],
    [
      "content kept until deleted",
      { defaultContentDays: "until-deleted", metadataDays: 0 },
    ],
    ["unknown metadata", { defaultContentDays: 0, metadataDays: "unknown" }],
  ] as const)("%s denies where a market requires ZDR", (_name, retention) => {
    expect(
      verdict({
        retention: {
          ...retention,
          zdr: { available: true, activeForUs: true, carveOuts: [] },
        },
      }).outcome
    ).toBe("deny");
  });

  it("an adapter that says it is unavailable, for any reason, is denied", () => {
    const adapter: PolicyAdapter = {
      ...testAdapter("search-a", "search"),
      availability: () => ({
        available: false,
        reason: "not_built",
        missingEnv: [],
      }),
    };
    const world = {
      ...strictWorld(adapter, permissivePolicy),
      envFor: () => ({}),
    };
    expect(
      decide(world, { market: "us", port: "search", adapter: "search-a" })
        .outcome
    ).toBe("deny");
  });
});

describe("feature overrides answer to the same limits as base claims", () => {
  const valid = testHandling("search-a", "search");

  it.each([
    ["NONE on processing", { ...usClaim, geo: "NONE" }],
    ["CELL from a third party", { ...usClaim, geo: "CELL" }],
  ] as const)("the schema refuses %s", (_name, processing) => {
    expect(
      dataHandlingSchema.safeParse({
        ...valid,
        features: { sneak: { processing } },
      }).success
    ).toBe(false);
  });

  it("a declaration the schema refused denies, instead of throwing", () => {
    // Parsed for the base, then edited: a declaration the schema never saw this way.
    const base = dataHandlingSchema.parse(valid);
    const adapter: PolicyAdapter = {
      ...testAdapter("search-a", "search"),
      handling: {
        ...base,
        features: { sneak: { processing: { ...usClaim, geo: "NONE" } } },
      },
    };
    const decision = decide(strictWorld(adapter), {
      market: "us",
      port: "search",
      adapter: "search-a",
      features: ["sneak"],
    });
    expect(codes(decision)).toContain("policy.declaration_invalid");
  });

  it("a feature with no override still answers for the base claim", () => {
    const decision = verdict(
      {
        processing: unknownClaim,
        features: { clean: { processing: usClaim }, plain: {} },
      },
      ["clean", "plain"]
    );
    expect(codes(decision)).toContain("policy.processing_unknown");
  });

  it("a clean override still stands for the feature it belongs to", () => {
    expect(
      verdict(
        {
          processing: unknownClaim,
          features: { clean: { processing: usClaim } },
        },
        ["clean"]
      ).outcome
    ).toBe("allow");
  });
});

describe("what an exception can waive", () => {
  it("public-web cannot waive training", () => {
    const decision = verdict({
      training: { usesContentByDefault: true, disabledBy: "impossible" },
      namedExceptions: [
        { id: "public-web", covers: ["training"], note: "Trains on it." },
      ],
    });
    expect(decision.outcome).toBe("deny");
    expect(codes(decision)).toContain("policy.exception_overreach");
    expect(codes(decision)).toContain("policy.training_not_excluded");
  });

  it("abuse logs are about storage and nothing else", () => {
    const decision = verdict(
      {
        processing: { ...usClaim, geo: "GLOBAL" },
        namedExceptions: [
          { id: "public-web", covers: [], note: "Listed." },
          {
            id: "abuse-carveout",
            covers: ["processing"],
            note: "Reaching too far.",
          },
        ],
      },
      [],
      { ...strict, namedExceptions: ["public-web", "abuse-carveout"] }
    );
    expect(codes(decision)).toContain("policy.exception_overreach");
    expect(codes(decision)).toContain("policy.processing_geo_not_allowed");
  });

  it("one exception cannot waive knowing where anything is, in a strict market", () => {
    expect(
      verdict({
        processing: unknownClaim,
        atRest: unknownClaim,
        metadata: unknownClaim,
        namedExceptions: [
          {
            id: "public-web",
            covers: ["processing", "atRest", "metadata"],
            note: "Everything is the public web now.",
          },
        ],
      }).outcome
    ).toBe("deny");
  });

  it("an exception that waives nothing does not excuse missing paperwork", () => {
    const decision = verdict({
      dpa: { url: null, signed: false, transferMechanisms: [] },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-04",
      },
      namedExceptions: [{ id: "public-web", covers: [], note: "Nothing." }],
    });
    expect(codes(decision)).toEqual([
      "policy.sub_processors_unknown",
      "policy.dpa_unknown",
    ]);
  });
});

describe("a proven opt-out has to prove something", () => {
  it.each([
    [
      "an empty parameter list",
      {
        usesContentByDefault: true,
        disabledBy: "request-param",
        requiredParams: {},
      },
    ],
    [
      "an empty contract reference",
      {
        usesContentByDefault: true,
        disabledBy: "contract",
        contractRef: "",
      },
    ],
  ] as const)("%s does not", (_name, training) => {
    expect(codes(verdict({ training }))).toContain(
      "policy.training_not_excluded"
    );
  });

  it("an account setting needs an attestation declared for it", () => {
    expect(
      codes(
        verdict({
          training: {
            usesContentByDefault: true,
            disabledBy: "account-setting",
            contractRef: "dashboard toggle",
          },
          requiredAttestations: [],
        })
      )
    ).toContain("policy.training_needs_attestation");
  });
});

function noWhatsapp(input: ControlPlaneInput) {
  input.rules = [
    { id: "no-wa", when: { channel: "whatsapp" }, effect: "deny" },
  ];
}

describe("a caller cannot dodge a rule by leaving something out", () => {
  it("an adapter on the channel port answers for its channel's rules", () => {
    const decision = decide(testWorld(testPlane(noWhatsapp)), {
      market: "us",
      port: "channel",
      adapter: "chat-b",
    });
    expect(decision.outcome).toBe("deny");
    expect(decision.rule).toBe("no-wa");
  });

  it("naming only the adapter still reaches its channel's toggle", () => {
    const decision = decide(testWorld(), { market: "us", adapter: "chat-b" });
    expect(decision.outcome).toBe("deny");
    expect(codes(decision)).toContain("toggle.channel_off");
  });

  it("the channel port with neither a channel nor an adapter denies", () => {
    expect(
      codes(decide(testWorld(), { market: "us", port: "channel" }))
    ).toContain("toggle.channel_required");
  });

  it("a rule about a port reaches a caller that named only the adapter", () => {
    const world = testWorld(
      testPlane((input) => {
        input.rules = [
          { id: "no-search", when: { port: "search" }, effect: "deny" },
        ];
      })
    );
    expect(decide(world, { market: "us", adapter: "search-a" }).outcome).toBe(
      "deny"
    );
  });

  it("a tool that hides its effect class meets rules about effect classes", () => {
    const plane = testPlane((input) => {
      input.rules = [
        { id: "allow", when: { tool: "t" }, effect: "allow" },
        {
          id: "no-irreversible",
          when: { effectClass: "irreversible" },
          effect: "deny",
        },
      ];
    });
    expect(decideRules(plane, { market: "us", tool: "t" }).effect).toBe("deny");
  });

  it("a tool call with no channel meets a rule about that tool on a channel", () => {
    const plane = testPlane((input) => {
      input.rules = [
        {
          id: "no-tool-on-wa",
          when: { tool: "t", channel: "whatsapp" },
          effect: "deny",
        },
      ];
    });
    expect(
      decideRules(plane, { market: "us", tool: "t", effectClass: "read" })
        .effect
    ).toBe("deny");
  });

  it("does not deny an LLM call over a rule about a channel it is not on", () => {
    const plane = testPlane(noWhatsapp);
    expect(
      decideRules(plane, { market: "us", port: "llm", adapter: "llm-a" }).effect
    ).toBe("allow");
  });

  it("does not deny an adapter over a rule about a tool it is not running", () => {
    const plane = testPlane((input) => {
      input.rules = [
        {
          id: "no-t",
          when: { tool: "t", adapter: "llm-a" },
          effect: "deny",
        },
      ];
    });
    expect(
      decideRules(plane, { market: "us", port: "llm", adapter: "llm-a" }).effect
    ).toBe("allow");
  });
});

describe("hostile names", () => {
  it.each(["constructor", "__proto__", "toString"])(
    "a channel named %s denies and does not throw",
    (channel) => {
      const decision = decide(testWorld(), {
        market: "us",
        // SAFETY: a channel id the type system never saw is the point here.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See above.
        channel: channel as ChannelId,
        port: "channel",
        adapter: "chat-a",
      });
      expect(decision.outcome).toBe("deny");
      expect(
        resolveChain(testWorld(), "us", "channel", {
          // SAFETY: as above.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See above.
          channel: channel as ChannelId,
        }).chain
      ).toEqual([]);
      expect(() =>
        // SAFETY: as above.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See above.
        decideDoor(testWorld(), channel as ChannelId)
      ).not.toThrow();
    }
  );
});

function validate(edit: (input: ControlPlaneInput) => void) {
  const input = testPlaneInput();
  edit(input);
  return validateControlPlane(input);
}

describe("config that would otherwise quietly do nothing", () => {
  it("refuses a selector whose only field is undefined", () => {
    expect(
      validate((input) => {
        input.rules = [
          { id: "narrow", when: { tool: undefined }, effect: "deny" },
        ];
      }).ok
    ).toBe(false);
  });

  it("refuses a gated selector naming a market that does not exist", () => {
    expect(
      validate((input) => {
        input.gated = [{ market: "nowhere", tool: "t" }];
      }).ok
    ).toBe(false);
  });

  it.each([
    ["feature", { feature: "paymnts" }],
    ["tool", { tool: "gmial-send" }],
  ])("has the doctor name a rule with a mistyped %s", (_name, when) => {
    const report = runDoctor(
      testWorld(
        testPlane((input) => {
          input.rules = [{ id: "typo", when, effect: "deny" }];
        })
      ),
      { rejected: [], shadowedEnvPaths: [] }
    );
    expect(
      report.findings.some(
        (finding) =>
          finding.severity === "warning" && finding.detail.includes('"typo"')
      )
    ).toBe(true);
  });

  it("reaches a country inside a bloc a feature is forbidden in", () => {
    const plane = testPlane((input) => {
      const market = input.markets.us;
      if (market) {
        market.countries = ["SG"];
        market.features.sneak = true;
        market.dataPolicy = {
          ...permissivePolicy,
          allowProcessingIn: ["GLOBAL"],
        };
      }
    });
    const adapter = testAdapter("search-a", "search", {
      features: { sneak: { forbiddenIn: ["APAC"] } },
    });
    expect(
      codes(
        decide(
          testWorld(plane, [
            ...testAdapters.filter((entry) => entry.id !== "search-a"),
            adapter,
          ]),
          {
            market: "us",
            port: "search",
            adapter: "search-a",
            features: ["sneak"],
          }
        )
      )
    ).toContain("policy.feature_forbidden_in_market");
  });
});

function withChannel(edit: Partial<DataHandlingInput>) {
  const world = testWorld(testPlane(), [
    ...testAdapters.filter((entry) => entry.id !== "chat-a"),
    testAdapter("chat-a", "channel", edit),
  ]);
  return decideDoor(world, "telegram");
}

describe("the door, before anyone's market is known", () => {
  it("stays shut when an adapter's evidence has lapsed", () => {
    expect(withChannel({ reviewBy: "2020-01-01" })).toEqual({
      open: false,
      reason: "door.review_expired",
    });
  });

  it("stays shut when no market's data policy allows the adapter", () => {
    expect(
      withChannel({
        training: {
          usesContentByDefault: "unknown",
          disabledBy: "not-applicable",
        },
      })
    ).toEqual({ open: false, reason: "door.data_policy" });
  });

  it("opens for a market that is off, which still has to be able to say no", () => {
    const world = testWorld(
      testPlane((input) => {
        for (const market of Object.values(input.markets)) {
          if (!market.devOnly) market.status = "off";
        }
      })
    );
    expect(decideDoor(world, "telegram").open).toBe(true);
  });
});
