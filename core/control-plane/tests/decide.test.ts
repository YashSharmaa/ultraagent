import { describe, expect, it } from "vitest";
import {
  buildAdapterCatalog,
  decide,
  decideMarketStatus,
  decideRules,
} from "@core/control-plane/decide";
import type { PolicyAction } from "@core/control-plane/decide";
import { resolveChain } from "@core/control-plane/chain";
import type {
  ActionSelector,
  DataHandlingInput,
  DataPolicy,
} from "@core/control-plane/types";
import {
  permissivePolicy,
  testAdapter,
  testAdapters,
  testNow,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";

const searchAction: PolicyAction = {
  market: "us",
  port: "search",
  adapter: "search-a",
};

function codes(decision: { readonly reasons: readonly { code: string }[] }) {
  return decision.reasons.map((reason) => reason.code);
}

/** Decide `search-a` in `us` with one change to its declaration. */
function decideWithHandling(
  edit: Partial<DataHandlingInput>,
  policyEdit?: Partial<DataPolicy>,
  now = testNow
) {
  const plane = testPlane((input) => {
    const us = input.markets.us;
    if (us && policyEdit)
      us.dataPolicy = { ...permissivePolicy, ...policyEdit };
  });
  const adapters = [
    ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
    testAdapter("search-a", "search", edit),
  ];
  return decide(testWorld(plane, adapters, { now }), searchAction);
}

describe("a denied market", () => {
  // Its channels are off in the real config, and the door answers first, so nothing else would
  // show this step had stopped refusing.
  it("refuses a denied market with every channel on, for anyone at all", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) {
        us.status = "deny";
        us.channels = {
          telegram: { enabled: true },
          imessage: { enabled: true },
          whatsapp: { enabled: true },
        };
      }
    });
    for (const subject of [
      { betaAllowlisted: false, internalSubject: false },
      { betaAllowlisted: true, internalSubject: true },
    ]) {
      expect(
        decideMarketStatus(
          { plane, production: true, now: Date.now() },
          { market: "us", ...subject }
        ).map((reason) => reason.code)
      ).toEqual(["market.deny"]);
    }
  });
});

const allow = { id: "a", when: { tool: "t" }, effect: "allow" } as const;
const approve = {
  id: "b",
  when: { tool: "t" },
  effect: "require_approval",
} as const;
const deny = { id: "c", when: { tool: "t" }, effect: "deny" } as const;

function verdict(
  rules: readonly (typeof allow | typeof approve | typeof deny)[]
) {
  return decideRules(
    testPlane((input) => {
      input.rules = [...rules];
    }),
    { market: "us", tool: "t", effectClass: "read" }
  );
}

function withFeature(feature: DataHandlingInput["features"][string]) {
  return testAdapter("search-a", "search", { features: { web: feature } });
}

function attested(value: string, at: string) {
  return testPlane((input) => {
    input.attestations = {
      "org-sharing": { checked: "Share data", value, by: "Founder", at },
    };
  });
}

describe("step 1, market status", () => {
  it("denies an unknown market, with nothing stored beyond dedupe", () => {
    const decision = decide(testWorld(), { market: "atlantis" });
    expect(decision.outcome).toBe("deny");
    expect(decision.deniedAt).toBe("market");
    expect(codes(decision)).toEqual(["market.unknown"]);
    expect(decision.storage).toBe("dedupe-only");
  });

  it("denies an off market, and stores nothing beyond dedupe", () => {
    const decision = decide(testWorld(), { market: "eu" });
    expect(codes(decision)).toEqual(["market.off"]);
    expect(decision.storage).toBe("dedupe-only");
  });

  it("denies a waitlist market, which may still keep the waitlist entry", () => {
    const decision = decide(testWorld(), { market: "nz" });
    expect(codes(decision)).toEqual(["market.waitlist"]);
    expect(decision.storage).toBe("normal");
  });

  it("requires an allowlist entry in beta", () => {
    expect(codes(decide(testWorld(), { market: "ca" }))).toEqual([
      "market.beta_not_allowlisted",
    ]);
    expect(
      decide(testWorld(), { market: "ca", betaAllowlisted: true }).outcome
    ).toBe("allow");
  });

  it("hides a dev market in production and fails closed by default", () => {
    expect(codes(decide(testWorld(), { market: "dev" }))).toEqual([
      "market.dev_only",
    ]);
    expect(
      decide(testWorld(undefined, undefined, { production: false }), {
        market: "dev",
      }).outcome
    ).toBe("allow");
  });

  it("reports market status first when everything else is wrong too", () => {
    const decision = decide(testWorld(), {
      market: "eu",
      channel: "whatsapp",
      port: "search",
      adapter: "ghost",
      features: ["payments"],
    });
    expect(decision.deniedAt).toBe("market");
    expect(decision.reasons[0]?.code).toBe("market.off");
    // The rest still show, so one explain fixes everything at once.
    expect(codes(decision)).toContain("toggle.channel_off");
    expect(codes(decision)).toContain("toggle.feature_off");
    expect(codes(decision)).toContain("availability.not_registered");
  });
});

// Exploit: config tables are plain objects, so a bare lookup finds the prototype.
describe("names that exist on every object", () => {
  const prototypeNames = [
    "constructor",
    "toString",
    "__proto__",
    "hasOwnProperty",
  ];

  it.each(prototypeNames)("treats the market %s as unknown", (market) => {
    const decision = decide(testWorld(), { market, port: "search" });
    expect(decision.outcome).toBe("deny");
    expect(codes(decision)).toEqual(["market.unknown"]);
    expect(
      resolveChain(testWorld(), market, "search").error?.reasons[0]?.code
    ).toBe("market.unknown");
  });

  it.each(prototypeNames)("treats the feature %s as off", (feature) => {
    const decision = decide(testWorld(), {
      ...searchAction,
      features: [feature],
    });
    expect(decision.outcome).toBe("deny");
    expect(codes(decision)).toEqual([
      "toggle.feature_unlisted",
      "policy.feature_undeclared",
    ]);
  });

  it.each(prototypeNames)(
    "treats the adapter %s as unregistered",
    (adapter) => {
      const decision = decide(testWorld(), {
        market: "us",
        port: "search",
        adapter,
      });
      expect(decision.outcome).toBe("deny");
      expect(codes(decision)).toContain("availability.not_registered");
    }
  );

  it("does not take an attestation from the prototype", () => {
    const decision = decide(
      testWorld(undefined, [
        ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
        testAdapter("search-a", "search", {
          requiredAttestations: [
            { id: "constructor", check: "x", expected: "y" },
          ],
        }),
      ]),
      searchAction
    );
    expect(codes(decision)).toEqual(["policy.attestation_missing"]);
  });
});

describe("step 2, toggles", () => {
  it("treats an unlisted channel or feature as off", () => {
    expect(
      codes(decide(testWorld(), { market: "us", channel: "imessage" }))
    ).toEqual(["toggle.channel_unlisted"]);
    expect(
      codes(decide(testWorld(), { market: "us", features: ["teleport"] }))
    ).toEqual(["toggle.feature_unlisted"]);
  });

  it("denies a channel or feature that is listed and off", () => {
    expect(
      codes(decide(testWorld(), { market: "us", channel: "whatsapp" }))
    ).toEqual(["toggle.channel_off"]);
    expect(
      codes(decide(testWorld(), { market: "us", features: ["payments"] }))
    ).toEqual(["toggle.feature_off"]);
  });

  it("denies an adapter the market does not list", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) us.overrides = { search: ["search-b"] };
    });
    expect(codes(decide(testWorld(plane), searchAction))).toEqual([
      "toggle.adapter_unlisted",
    ]);
  });

  it("denies an adapter switched off for one market", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) us.adapters = { "search-a": { enabled: false } };
    });
    expect(codes(decide(testWorld(plane), searchAction))).toEqual([
      "toggle.adapter_off",
    ]);
    expect(
      decide(testWorld(plane), { ...searchAction, market: "au" }).outcome
    ).toBe("allow");
  });

  it("lets a global kill switch beat a market that says enabled", () => {
    const plane = testPlane((input) => {
      input.adapters = { "search-a": { enabled: false } };
      const us = input.markets.us;
      if (us) us.adapters = { "search-a": { enabled: true } };
    });
    expect(codes(decide(testWorld(plane), searchAction))).toEqual([
      "toggle.adapter_off",
    ]);
  });
});

describe("step 3, rules", () => {
  it("makes deny beat require_approval beat allow, in any order", () => {
    for (const rules of [
      [allow, approve, deny],
      [deny, approve, allow],
      [approve, deny, allow],
    ]) {
      expect(verdict(rules)).toMatchObject({ effect: "deny", rule: "c" });
    }
    for (const rules of [
      [allow, approve],
      [approve, allow],
    ]) {
      expect(verdict(rules)).toMatchObject({
        effect: "require_approval",
        rule: "b",
      });
    }
    expect(verdict([allow])).toMatchObject({ effect: "allow", rule: "a" });
  });

  it("denies a gated action with no matching rule", () => {
    const decision = decide(testWorld(), {
      market: "us",
      tool: "send_email",
      effectClass: "reversible",
    });
    expect(decision.outcome).toBe("deny");
    expect(codes(decision)).toEqual(["rules.no_match_on_gated"]);
  });

  it("allows a gated action once a rule says so", () => {
    const plane = testPlane((input) => {
      input.rules = [
        {
          id: "allow-reversible",
          when: { effectClass: "reversible" },
          effect: "allow",
        },
      ];
    });
    const decision = decide(testWorld(plane), {
      market: "us",
      tool: "send_email",
      effectClass: "reversible",
    });
    expect(decision.outcome).toBe("allow");
    expect(decision.rule).toBe("allow-reversible");
  });

  // Exploit: a tool that omits its effect class must not skip the gate.
  it("denies a tool that does not state its effect class", () => {
    expect(
      codes(decide(testWorld(), { market: "us", tool: "mystery" }))
    ).toEqual(["rules.no_match_on_gated"]);
  });

  // Exploit: emptying the gated list must not switch off the gate.
  it("keeps anything with an effect gated even if config gates nothing", () => {
    const plane = testPlane((input) => {
      input.gated = [];
    });
    for (const effectClass of ["reversible", "irreversible"] as const) {
      expect(
        codes(
          decide(testWorld(plane), { market: "us", tool: "t", effectClass })
        )
      ).toEqual(["rules.no_match_on_gated"]);
    }
  });

  // Exploit: an allow rule must not waive approval on what cannot be undone.
  it.each<[string, ActionSelector]>([
    ["by tool", { tool: "buy" }],
    ["by effect class", { effectClass: "irreversible" }],
    ["by market", { market: "us" }],
  ])("refuses an allow rule on an irreversible action, %s", (_name, when) => {
    const plane = testPlane((input) => {
      input.rules = [{ id: "sneaky", when, effect: "allow" }];
    });
    const decision = decide(testWorld(plane), {
      market: "us",
      tool: "buy",
      effectClass: "irreversible",
    });
    expect(decision.outcome).toBe("deny");
    expect(codes(decision)).toEqual(["rules.irreversible_needs_approval"]);
  });

  it("still asks for approval when an allow rule matches too", () => {
    const plane = testPlane((input) => {
      input.rules = [
        { id: "sneaky", when: { tool: "buy" }, effect: "allow" },
        {
          id: "approve",
          when: { effectClass: "irreversible" },
          effect: "require_approval",
        },
      ];
    });
    expect(
      decide(testWorld(plane), {
        market: "us",
        tool: "buy",
        effectClass: "irreversible",
      }).outcome
    ).toBe("require_approval");
  });

  it("lets an ungated read through with no rule", () => {
    expect(
      decide(testWorld(), { market: "us", tool: "look", effectClass: "read" })
        .outcome
    ).toBe("allow");
  });

  it("ignores a disabled rule, so a rule is a one-line toggle", () => {
    const plane = testPlane((input) => {
      input.rules = [
        { id: "off", when: { tool: "t" }, effect: "deny", enabled: false },
      ];
    });
    expect(
      decide(testWorld(plane), { market: "us", tool: "t", effectClass: "read" })
        .outcome
    ).toBe("allow");
  });

  it("returns the outcome require_approval only when nothing else fails", () => {
    const plane = testPlane((input) => {
      input.rules = [
        {
          id: "approve-irreversible",
          when: { effectClass: "irreversible" },
          effect: "require_approval",
        },
      ];
    });
    const buy = {
      market: "us",
      tool: "buy",
      effectClass: "irreversible",
    } as const;
    expect(decide(testWorld(plane), buy)).toMatchObject({
      outcome: "require_approval",
      rule: "approve-irreversible",
    });
    // An off market cannot be approved past.
    expect(decide(testWorld(plane), { ...buy, market: "eu" }).outcome).toBe(
      "deny"
    );
  });

  it.each<[string, ActionSelector, PolicyAction, boolean]>([
    ["market", { market: "us" }, { market: "us" }, true],
    ["market, another", { market: "us" }, { market: "au" }, false],
    ["notMarket", { notMarket: ["eu", "ca"] }, { market: "us" }, true],
    ["notMarket, listed", { notMarket: ["us"] }, { market: "us" }, false],
    [
      "channel",
      { channel: "telegram" },
      { market: "us", channel: "telegram" },
      true,
    ],
    ["channel, absent", { channel: "telegram" }, { market: "us" }, false],
    ["port", { port: "search" }, { market: "us", port: "search" }, true],
    ["port, other", { port: "search" }, { market: "us", port: "llm" }, false],
    ["adapter", { adapter: "a" }, { market: "us", adapter: "a" }, true],
    [
      "adapter, list",
      { adapter: ["a", "b"] },
      { market: "us", adapter: "b" },
      true,
    ],
    ["feature", { feature: "f" }, { market: "us", features: ["e", "f"] }, true],
    ["feature, absent", { feature: "f" }, { market: "us" }, false],
    ["tool", { tool: "t" }, { market: "us", tool: "t" }, true],
    [
      "effectClass",
      { effectClass: "read" },
      { market: "us", effectClass: "read" },
      true,
    ],
    [
      "every field together",
      { market: "us", channel: "telegram", tool: "t" },
      { market: "us", channel: "telegram", tool: "x", effectClass: "read" },
      false,
    ],
  ])("matches on %s", (_name, when, action, matches) => {
    const plane = testPlane((input) => {
      input.rules = [{ id: "r", when, effect: "deny" }];
    });
    expect(decideRules(plane, action).effect).toBe(matches ? "deny" : "allow");
  });
});

describe("step 4, data policy", () => {
  it("passes a declaration that satisfies the market", () => {
    expect(decideWithHandling({}).outcome).toBe("allow");
  });

  it.each([
    ["processing", "policy.processing_unknown"],
    ["atRest", "policy.at_rest_unknown"],
    ["metadata", "policy.metadata_unknown"],
  ] as const)(
    "denies an UNKNOWN %s even where GLOBAL is allowed",
    (claim, code) => {
      const decision = decideWithHandling({
        [claim]: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      });
      expect(decision.deniedAt).toBe("data-policy");
      expect(codes(decision)).toContain(code);
    }
  );

  it("denies a location outside the market's allow-list", () => {
    const decision = decideWithHandling({
      atRest: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    });
    expect(codes(decision)).toEqual(["policy.at_rest_geo_not_allowed"]);
  });

  it("makes direct global processing a choice the market states outright", () => {
    const global = {
      processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    } as const;
    expect(decideWithHandling(global).outcome).toBe("allow");
    expect(
      codes(decideWithHandling(global, { allowProcessingIn: ["US"] }))
    ).toEqual(["policy.processing_geo_not_allowed"]);
  });

  it.each([
    ["best-effort", "contract", true],
    ["none", "best-effort", true],
    ["config-flag", "contract", true],
    ["contract", "endpoint-bound", true],
    ["contract", "contract", false],
    ["endpoint-bound", "contract", false],
    ["none", "none", false],
  ] as const)(
    "with a %s claim against a %s minimum, denied is %s",
    (enforcement, minEnforcement, denied) => {
      const us = { geo: "US", scope: "country", enforcement } as const;
      const decision = decideWithHandling(
        { processing: us, atRest: us, metadata: us },
        { minEnforcement }
      );
      expect(decision.outcome).toBe(denied ? "deny" : "allow");
      expect(
        codes(decision).includes("policy.processing_enforcement_below_minimum")
      ).toBe(denied);
    }
  );

  describe("a claim of GLOBAL under a minimum enforcement", () => {
    const local = {
      geo: "US",
      scope: "country",
      enforcement: "endpoint-bound",
    } as const;
    const anywhere = {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
    } as const;

    // Every vendor's billing and usage data is like this. Without this no strict market
    // could be served at all, by a declaration that tells the truth about it.
    it("passes for metadata, where the market itself lists GLOBAL", () => {
      const decision = decideWithHandling(
        { processing: local, atRest: local, metadata: anywhere },
        { minEnforcement: "endpoint-bound", allowMetadataIn: ["US", "GLOBAL"] }
      );
      expect(decision.outcome).toBe("allow");
    });

    it("is denied for metadata where the market does not list GLOBAL", () => {
      const decision = decideWithHandling(
        { processing: local, atRest: local, metadata: anywhere },
        { minEnforcement: "endpoint-bound", allowMetadataIn: ["US"] }
      );
      expect(codes(decision)).toEqual(
        expect.arrayContaining([
          "policy.metadata_geo_not_allowed",
          "policy.metadata_enforcement_below_minimum",
        ])
      );
    });

    it("still needs enforcement on a metadata claim with a place in it", () => {
      const decision = decideWithHandling(
        {
          processing: local,
          atRest: local,
          metadata: { ...local, enforcement: "best-effort" },
        },
        { minEnforcement: "endpoint-bound", allowMetadataIn: ["US", "GLOBAL"] }
      );
      expect(codes(decision)).toEqual([
        "policy.metadata_enforcement_below_minimum",
      ]);
    });

    // Exploit: listing GLOBAL must not let a person's words skip the market's minimum.
    it.each(["processing", "atRest"] as const)(
      "stays denied for %s, even where the market lists GLOBAL",
      (claim) => {
        const decision = decideWithHandling(
          {
            processing: local,
            atRest: local,
            metadata: local,
            [claim]: anywhere,
          },
          {
            minEnforcement: "endpoint-bound",
            allowProcessingIn: ["US", "GLOBAL"],
            allowAtRestIn: ["US", "GLOBAL"],
          }
        );
        expect(decision.outcome).toBe("deny");
        expect(codes(decision)).toContain(
          claim === "processing"
            ? "policy.processing_enforcement_below_minimum"
            : "policy.at_rest_enforcement_below_minimum"
        );
      }
    );
  });

  it("treats training unknown as deny, and honours a market that does not ask", () => {
    const unknown = {
      training: {
        usesContentByDefault: "unknown",
        disabledBy: "not-applicable",
      },
    } as const;
    expect(codes(decideWithHandling(unknown))).toEqual([
      "policy.training_unknown",
    ]);
    expect(
      decideWithHandling(unknown, { requireNoTraining: false }).outcome
    ).toBe("allow");
  });

  it("denies a vendor that trains by default unless the opt-out is proven", () => {
    const trains = (
      disabledBy: DataHandlingInput["training"]["disabledBy"],
      extra: Partial<DataHandlingInput["training"]> = {}
    ) =>
      decideWithHandling({
        training: { usesContentByDefault: true, disabledBy, ...extra },
      });
    expect(codes(trains("impossible"))).toEqual([
      "policy.training_not_excluded",
    ]);
    expect(codes(trains("contract"))).toEqual(["policy.training_not_excluded"]);
    expect(codes(trains("request-param"))).toEqual([
      "policy.training_not_excluded",
    ]);
    expect(
      trains("request-param", { requiredParams: { mip_opt_out: true } }).outcome
    ).toBe("allow");
    expect(trains("contract", { contractRef: "MSA 4.2" }).outcome).toBe(
      "allow"
    );
  });

  it("makes activeForUs false a hard stop where a market requires ZDR", () => {
    const paperOnly: Partial<DataHandlingInput> = {
      retention: {
        defaultContentDays: 30,
        zdr: { available: true, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
    };
    expect(decideWithHandling(paperOnly).outcome).toBe("allow");
    expect(
      codes(decideWithHandling(paperOnly, { requireZdrFor: ["search"] }))
    ).toContain("policy.zdr_not_active");
    expect(
      decideWithHandling(paperOnly, { requireZdrFor: ["llm"] }).outcome
    ).toBe("allow");
  });

  it("denies a vendor with no ZDR at all where a market requires it", () => {
    expect(
      codes(
        decideWithHandling(
          {
            retention: {
              defaultContentDays: 30,
              zdr: { available: false, activeForUs: false, carveOuts: [] },
              metadataDays: "unknown",
            },
          },
          { requireZdrFor: ["search"] }
        )
      )
    ).toContain("policy.zdr_unavailable");
  });

  it("denies expired evidence, and keeps the last day valid", () => {
    const lastDay = Date.parse("2027-02-02T23:00:00Z");
    const dayAfter = Date.parse("2027-02-03T00:00:01Z");
    expect(decideWithHandling({}, undefined, lastDay).outcome).toBe("allow");
    expect(codes(decideWithHandling({}, undefined, dayAfter))).toEqual([
      "policy.review_expired",
    ]);
  });

  it("denies an adapter with no declaration or an invalid one", () => {
    expect(
      codes(decide(testWorld(), { ...searchAction, adapter: "ghost" }))
    ).toContain("policy.declaration_missing");

    const broken = testAdapter("search-a", "search");
    const handling = structuredClone(broken.handling);
    Reflect.deleteProperty(handling, "training");
    const catalog = buildAdapterCatalog([{ ...broken, handling }]);
    const decision = decide({ ...testWorld(), catalog }, searchAction);
    expect(codes(decision)).toContain("policy.declaration_invalid");
    expect(decision.outcome).toBe("deny");
  });

  describe("per feature", () => {
    const decideFeature = (
      feature: DataHandlingInput["features"][string],
      policyEdit?: Partial<DataPolicy>
    ) => {
      const plane = testPlane((input) => {
        const us = input.markets.us;
        if (us) {
          us.features = { web: true };
          if (policyEdit)
            us.dataPolicy = { ...permissivePolicy, ...policyEdit };
        }
      });
      return decide(
        testWorld(plane, [
          ...testAdapters.filter((a) => a.id !== "search-a"),
          withFeature(feature),
        ]),
        { ...searchAction, features: ["web"] }
      );
    };

    it("uses the feature's override, not the adapter's clean base", () => {
      const decision = decideFeature({
        processing: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      });
      expect(codes(decision)).toEqual(["policy.processing_unknown"]);
    });

    it("passes when the feature adds nothing", () => {
      expect(decideFeature({}).outcome).toBe("allow");
    });

    it("denies a feature the adapter never declared", () => {
      const plane = testPlane((input) => {
        const us = input.markets.us;
        if (us) us.features = { teleport: true };
      });
      expect(
        codes(
          decide(testWorld(plane), {
            ...searchAction,
            features: ["teleport"],
          })
        )
      ).toEqual(["policy.feature_undeclared"]);
    });

    it("denies a feature that breaks ZDR where ZDR is required", () => {
      expect(
        codes(decideFeature({ breaksZdr: true }, { requireZdrFor: ["search"] }))
      ).toEqual(["policy.feature_breaks_zdr"]);
      expect(decideFeature({ breaksZdr: true }).outcome).toBe("allow");
    });

    it("denies a feature forbidden in the market's geography", () => {
      expect(codes(decideFeature({ forbiddenIn: ["country:US"] }))).toEqual([
        "policy.feature_forbidden_in_market",
      ]);
      expect(codes(decideFeature({ forbiddenIn: ["GLOBAL"] }))).toEqual([
        "policy.feature_forbidden_in_market",
      ]);
      expect(decideFeature({ forbiddenIn: ["EU"] }).outcome).toBe("allow");
    });

    it("denies a feature any country forbids in a market of places alone, which names none (CBA1)", () => {
      const plane = testPlane((input) => {
        const us = input.markets.us;
        if (us) us.features = { web: true };
      });
      const us = plane.markets.us;
      if (!us) throw new Error("No us market.");
      // Unvalidated on purpose: the market reads as one of places alone, seating from anywhere.
      const placesOnly = {
        ...plane,
        markets: {
          ...plane.markets,
          us: { ...us, placesOnly: true, countries: [] },
        },
      };
      const decideIn = (feature: DataHandlingInput["features"][string]) =>
        decide(
          testWorld(placesOnly, [
            ...testAdapters.filter((a) => a.id !== "search-a"),
            withFeature(feature),
          ]),
          { ...searchAction, features: ["web"] }
        );
      expect(codes(decideIn({ forbiddenIn: ["country:GH"] }))).toEqual([
        "policy.feature_forbidden_in_market",
      ]);
      expect(decideIn({}).outcome).toBe("allow");
    });

    it("treats a vendor policy gate as separate from residency", () => {
      expect(
        codes(
          decideFeature({
            policyGated: { allowedCountries: ["DE"], source: "Vendor terms" },
          })
        )
      ).toEqual(["policy.policy_gated"]);
    });
  });

  it("applies a policy gate on the whole adapter", () => {
    expect(
      codes(
        decideWithHandling({
          policyGated: { allowedCountries: ["DE"], source: "Vendor terms" },
        })
      )
    ).toEqual(["policy.policy_gated"]);
  });

  describe("named exceptions", () => {
    const unknownEverywhere: Partial<DataHandlingInput> = {
      processing: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      atRest: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    };
    const publicWeb: DataHandlingInput["namedExceptions"][number] = {
      id: "public-web",
      covers: ["processing", "atRest", "metadata"],
      note: "Sanitized query",
    };

    it("waives what it covers when the market lists it, and reports the use", () => {
      const decision = decideWithHandling({
        ...unknownEverywhere,
        namedExceptions: [publicWeb],
      });
      expect(decision.outcome).toBe("allow");
      expect(decision.exceptions).toEqual([
        {
          id: "public-web",
          adapter: "search-a",
          covers: ["processing", "atRest", "metadata"],
        },
      ]);
    });

    it("denies when the market does not list it, even if nothing needs waiving", () => {
      const declared: Partial<DataHandlingInput> = {
        namedExceptions: [{ id: "public-web", covers: [], note: "Live pages" }],
      };
      expect(
        codes(decideWithHandling(declared, { namedExceptions: [] }))
      ).toEqual(["policy.named_exception_not_listed"]);
      expect(decideWithHandling(declared).outcome).toBe("allow");
    });

    it("waives only the claims it names", () => {
      const decision = decideWithHandling({
        ...unknownEverywhere,
        namedExceptions: [
          { id: "public-web", covers: ["processing"], note: "x" },
        ],
      });
      expect(codes(decision)).toEqual([
        "policy.at_rest_unknown",
        "policy.metadata_unknown",
      ]);
    });

    it("cannot stand in for not knowing, where a market demands enforcement", () => {
      const decision = decideWithHandling(
        {
          ...unknownEverywhere,
          namedExceptions: [publicWeb],
        },
        { minEnforcement: "endpoint-bound" }
      );
      expect(decision.outcome).toBe("deny");
      expect(codes(decision)).toContain("policy.processing_unknown");
    });

    it("still waives a known location outside the market's list", () => {
      const global = {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "endpoint-bound",
      } as const;
      const decision = decideWithHandling(
        {
          processing: global,
          atRest: global,
          metadata: global,
          namedExceptions: [publicWeb],
        },
        {
          minEnforcement: "endpoint-bound",
          allowProcessingIn: ["US"],
          allowAtRestIn: ["US"],
          allowMetadataIn: ["US"],
        }
      );
      expect(decision.outcome).toBe("allow");
    });
  });

  it("asks a strict market for the paperwork, and not a permissive one", () => {
    const noList = {
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-04",
      },
      dpa: { url: null, signed: false, transferMechanisms: [] },
    };
    expect(decideWithHandling(noList).outcome).toBe("allow");
    expect(
      codes(decideWithHandling(noList, { minEnforcement: "endpoint-bound" }))
    ).toEqual(["policy.sub_processors_unknown", "policy.dpa_unknown"]);
  });

  it("gates TLS and human access only where a market asks", () => {
    const unknownTls = {
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    } as const;
    expect(decideWithHandling(unknownTls).outcome).toBe("allow");
    expect(
      codes(
        decideWithHandling(unknownTls, {
          allowTlsTerminationIn: ["US"],
          allowHumanAccessIn: ["US"],
        })
      )
    ).toEqual([
      "policy.tls_termination_unknown",
      "policy.human_access_geo_not_allowed",
    ]);
  });

  it("resolves a first-party CELL claim to where this deployment stores data", () => {
    const firstParty: Partial<DataHandlingInput> = {
      vendor: {
        kind: "first-party",
        name: "Us",
        legalEntity: "Us",
        parentJurisdiction: "Cell",
      },
      processing: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
      },
      evidence: [],
    };
    expect(decideWithHandling(firstParty).outcome).toBe("allow");
    expect(
      codes(decideWithHandling(firstParty, { allowProcessingIn: ["EU"] }))
    ).toEqual(["policy.processing_geo_not_allowed"]);
  });

  it("accepts nothing retained for an at-rest claim, whatever the allow-list", () => {
    expect(
      decideWithHandling(
        { atRest: { geo: "NONE", scope: "global", enforcement: "none" } },
        { allowAtRestIn: ["US"] }
      ).outcome
    ).toBe("allow");
  });

  it("refuses a third party claiming CELL or NONE where it cannot", () => {
    expect(() =>
      testAdapter("x", "search", {
        processing: { geo: "CELL", scope: "country", enforcement: "none" },
      })
    ).toThrow(/first-party/u);
    expect(() =>
      testAdapter("x", "search", {
        processing: { geo: "NONE", scope: "global", enforcement: "none" },
      })
    ).toThrow(/at-rest/u);
  });
});

describe("attestations", () => {
  const requiresCheck = {
    requiredAttestations: [
      {
        id: "org-sharing",
        check: 'Vendor dashboard: "Share data"',
        expected: "Disabled",
      },
    ],
  };
  const decideAttested = (plane = testPlane(), now = testNow, market = "us") =>
    decide(
      testWorld(
        plane,
        [
          ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
          testAdapter("search-a", "search", {
            ...requiresCheck,
            reviewBy: "2027-12-31",
          }),
        ],
        { now, production: false }
      ),
      { ...searchAction, market }
    );

  it("denies when missing, and says exactly what to check", () => {
    const decision = decideAttested();
    expect(codes(decision)).toEqual(["policy.attestation_missing"]);
    expect(decision.reasons[0]?.detail).toContain(
      'Check Vendor dashboard: "Share data". It must read "Disabled".'
    );
  });

  it("denies when the recorded value is not the safe one", () => {
    expect(codes(decideAttested(attested("Enabled", "2026-11-04")))).toEqual([
      "policy.attestation_false",
    ]);
  });

  it("holds for 90 days and denies after that", () => {
    const plane = attested("Disabled", "2026-11-04");
    expect(
      decideAttested(plane, Date.parse("2027-02-02T23:00:00Z")).outcome
    ).toBe("allow");
    expect(
      codes(decideAttested(plane, Date.parse("2027-02-03T00:00:01Z")))
    ).toEqual(["policy.attestation_expired"]);
  });

  // Exploit: a date in the future would otherwise never expire.
  it("denies an attestation dated in the future", () => {
    expect(codes(decideAttested(attested("Disabled", "2099-01-01")))).toEqual([
      "policy.attestation_future_dated",
    ]);
  });

  it("does not apply where the market does not require no training", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) us.dataPolicy = { ...permissivePolicy, requireNoTraining: false };
    });
    expect(decideAttested(plane).outcome).toBe("allow");
  });

  it("exempts the dev market, which carries synthetic data only", () => {
    const decision = decide(
      testWorld(
        testPlane((input) => {
          const dev = input.markets.dev;
          if (dev) dev.overrides = { search: ["search-a"] };
        }),
        [
          ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
          testAdapter("search-a", "search", requiresCheck),
        ],
        { production: false }
      ),
      { ...searchAction, market: "dev" }
    );
    expect(decision.outcome).toBe("allow");
  });
});

describe("step 5, cell", () => {
  it("denies a market that does not allow where this cell stores data", () => {
    const plane = testPlane((input) => {
      const au = input.markets.au;
      if (au) {
        au.dataPolicy = {
          ...permissivePolicy,
          allowAtRestIn: ["AU"],
          allowMetadataIn: ["AU"],
        };
      }
    });
    const decision = decide(testWorld(plane), { market: "au" });
    expect(decision.deniedAt).toBe("cell");
    expect(codes(decision)).toEqual([
      "cell.at_rest_not_allowed",
      "cell.metadata_not_allowed",
    ]);
  });
});

describe("step 6, availability", () => {
  it("denies an adapter that is not registered", () => {
    expect(codes(decide(testWorld(undefined, []), searchAction))).toContain(
      "availability.not_registered"
    );
  });

  it("denies a declared adapter whose vendor code is not built", () => {
    const decision = decide(
      testWorld(undefined, [
        testAdapter("search-a", "search", {}, { status: "planned" }),
      ]),
      searchAction
    );
    expect(codes(decision)).toEqual(["availability.not_built"]);
    expect(decision.deniedAt).toBe("availability");
  });

  it("names missing variables without ever reading their values", () => {
    const secretValue = "super-secret-value";
    const adapter = testAdapter(
      "search-a",
      "search",
      {},
      { requiredEnv: ["KEY_ONE", "KEY_TWO"] }
    );
    const decision = decide(
      testWorld(undefined, [adapter], {
        envFor: () => ({ KEY_ONE: secretValue }),
      }),
      searchAction
    );
    expect(codes(decision)).toEqual(["availability.missing_env"]);
    expect(decision.reasons[0]?.missingEnv).toEqual(["KEY_TWO"]);
    expect(JSON.stringify(decision)).not.toContain(secretValue);
  });

  it("skips the env check only when no env is supplied, as in CI", () => {
    const adapter = testAdapter(
      "search-a",
      "search",
      {},
      { requiredEnv: ["KEY_ONE"] }
    );
    expect(decide(testWorld(undefined, [adapter]), searchAction).outcome).toBe(
      "allow"
    );
  });

  it("denies a dev-only adapter in production", () => {
    const adapter = testAdapter("search-a", "search", {}, { devOnly: true });
    expect(
      codes(decide(testWorld(undefined, [adapter]), searchAction))
    ).toEqual(["availability.dev_only"]);
    expect(
      decide(
        testWorld(undefined, [adapter], { production: false }),
        searchAction
      ).outcome
    ).toBe("allow");
  });

  it("denies an adapter listed under a port it does not serve", () => {
    const decision = decide(
      testWorld(undefined, [testAdapter("search-a", "voice")]),
      searchAction
    );
    expect(codes(decision)).toEqual(["availability.wrong_port"]);
  });
});

describe("every decision", () => {
  it("explains an allow too, naming the rule when one decided it", () => {
    expect(decide(testWorld(), searchAction).reasons).toEqual([
      {
        step: "rules",
        code: "allow.no_rule_needed",
        detail: "Every check passed.",
      },
    ]);
    const plane = testPlane((input) => {
      input.rules = [{ id: "open", when: { port: "search" }, effect: "allow" }];
    });
    expect(decide(testWorld(plane), searchAction).reasons[0]).toMatchObject({
      code: "allow.by_rule",
      rule: "open",
    });
  });

  it("carries the policy version and machine-readable reasons", () => {
    const decision = decide(testWorld(), { market: "eu", channel: "whatsapp" });
    expect(decision.reasons.length).toBeGreaterThan(0);
    expect(decision.policyVersion).toMatch(/^cp-[a-f0-9]{16}$/u);
    for (const item of decision.reasons) {
      expect(item.step).toMatch(
        /^(?:market|toggle|rules|data-policy|cell|availability)$/u
      );
      expect(item.code).toMatch(/^[a-z-]+\.[a-z_]+$/u);
      expect(item.detail.length).toBeGreaterThan(0);
    }
  });
});

// Finding 105 (cold audit, 2026-11-18): a sub-national key read its features from its own table
// alone, so a feature turned off for the country stayed on in its states, unlike its channels,
// adapters and rules (decision C7).
describe("a feature switched off for the country", () => {
  it("is off in a sub-national key inside it", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (!us) throw new Error("No market.");
      input.markets["us-ny"] = {
        ...us,
        features: { ...us.features, vision: true },
        subdivision: { of: "us", code: "US-NY", areaCodes: ["212"] },
      };
      us.features = { ...us.features, vision: false };
    });
    expect(
      codes(decide(testWorld(plane), { market: "us-ny", features: ["vision"] }))
    ).toContain("toggle.feature_off");
    expect(
      codes(decide(testWorld(plane), { market: "us", features: ["vision"] }))
    ).toContain("toggle.feature_off");
  });
});
