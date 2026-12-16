/**
 * The status ladder, on a small plane where every date is in view, then on the real config.
 * The gap the research found was that only `live` was blocked, so `beta` comes first here.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  ceilingOf,
  dayOf,
  ladderBreaches,
  marketBlockers,
  marketStanding,
} from "@core/compliance/ladder";
import type { Signoff } from "@core/compliance/ladder";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import { policyVersionOf } from "@core/control-plane/version";
import type {
  ControlPlane,
  ControlPlaneInput,
} from "@core/control-plane/types";
import { everySignoff } from "@tests/helpers/compliance";
import {
  testAdapter,
  testAdapters,
  testNow,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const healthy = { rejected: [], shadowedEnvPaths: [] };
const day = (date: string) => Date.parse(`${date}T12:00:00Z`);

type Status = ControlPlaneInput["markets"][string]["status"];

/** One market, `us`, under a regime with whatever obligations a test wants. */
function planeWith(
  status: Status,
  blocking: NonNullable<ControlPlaneInput["regimes"]>[string]["blocking"],
  edit?: (market: ControlPlaneInput["markets"][string]) => void
) {
  return testPlane((input) => {
    input.regimes = {
      ...input.regimes,
      law: { status: "in_force", blocking },
    };
    const us = input.markets.us;
    if (!us) throw new Error("No market.");
    us.status = status;
    us.regimes = ["law"];
    edit?.(us);
  });
}

const inForce = {
  id: "in-force",
  inForceFrom: null,
  reviewBy: "2030-01-01",
  how: "unmet",
} as const;

function signed(key: string, expiresOn = "2030-01-01"): Signoff {
  return { obligation: key, by: "Counsel", evidence: "A memo", expiresOn };
}

function worldOf(
  plane: ControlPlane,
  now = testNow,
  signoffs: readonly Signoff[] = []
) {
  return testWorld(plane, testAdapters, { now, signoffs });
}

function codesAt(
  plane: ControlPlane,
  options: { now?: number; signoffs?: readonly Signoff[] } = {}
) {
  return runDoctor(worldOf(plane, options.now, options.signoffs), healthy)
    .findings.filter(({ market }) => market === "us")
    .filter(({ code }) => code.startsWith("compliance."))
    .map(({ severity, code }) => [severity, code]);
}

function statusAt(
  plane: ControlPlane,
  options: { now?: number; signoffs?: readonly Signoff[] } = {}
) {
  return marketStanding(worldOf(plane, options.now, options.signoffs), "us")
    .status;
}

describe("an unmet obligation already in force", () => {
  // The hole the research found: this passed, because only `live` was blocked.
  it("keeps a market out of beta, not only out of live", () => {
    const plane = planeWith("beta", [inForce]);
    expect(statusAt(plane)).toBe("waitlist");
    expect(codesAt(plane)).toContainEqual([
      "error",
      "compliance.unmet_in_force",
    ]);
    expect(runDoctor(worldOf(plane), healthy).ok).toBe(false);
  });

  it("keeps a market out of live", () => {
    const plane = planeWith("live", [inForce]);
    expect(statusAt(plane)).toBe("waitlist");
    expect(codesAt(plane)).toContainEqual([
      "error",
      "compliance.unmet_in_force",
    ]);
  });

  it("names the obligation, and where to read the rest", () => {
    const finding = runDoctor(
      worldOf(planeWith("beta", [inForce])),
      healthy
    ).findings.find(({ code }) => code === "compliance.unmet_in_force");
    expect(finding?.detail).toContain("law/in-force");
    expect(finding?.detail).toContain("pnpm ctl compliance --market us");
  });

  it("stops a person the allowlist would have let in, before any adapter", () => {
    const plane = planeWith("beta", [inForce]);
    const decision = decide(worldOf(plane), {
      market: "us",
      port: "llm",
      adapter: "llm-a",
      betaAllowlisted: true,
    });
    expect(decision.outcome).toBe("deny");
    expect(decision.reasons[0]?.code).toBe("market.waitlist");
    expect(decision.reasons[0]?.detail).toContain("law/in-force");
    expect(decision.deniedAt).toBe("market");
  });

  it("does nothing at waitlist, where nobody is served", () => {
    const plane = planeWith("waitlist", [inForce]);
    expect(statusAt(plane)).toBe("waitlist");
    expect(codesAt(plane)).toEqual([]);
    expect(runDoctor(worldOf(plane), healthy).ok).toBe(true);
  });

  it("does not count a regime only proposed, which binds nobody", () => {
    const plane = testPlane((input) => {
      input.regimes = {
        law: { status: "proposed", blocking: [inForce] },
      };
      const us = input.markets.us;
      if (!us) throw new Error("No market.");
      us.status = "live";
      us.regimes = ["law"];
      for (const [id, market] of Object.entries(input.markets)) {
        if (id !== "us") market.regimes = ["law"];
      }
    });
    expect(statusAt(plane)).toBe("live");
  });
});

describe("an obligation with a future date", () => {
  const starts = (inForceFrom: string) => [
    { ...inForce, id: "dated", inForceFrom },
  ];
  // 2026-11-10 is `testNow`, so 2026-12-10 is exactly 30 days off.
  const within = planeWith("live", starts("2026-12-10"));
  const beyond = planeWith("live", starts("2026-12-11"));

  it("keeps a market out of live once it is within 30 days", () => {
    expect(statusAt(within)).toBe("beta");
    expect(codesAt(within)).toEqual([["error", "compliance.unmet_due_soon"]]);
  });

  it("blocks nothing a day before that", () => {
    expect(statusAt(beyond)).toBe("live");
    expect(codesAt(beyond)).toEqual([]);
    expect(
      marketBlockers(worldOf(beyond), "us").later.map((entry) => entry.key)
    ).toEqual(["law/dated"]);
  });

  it("leaves beta alone until the day it starts, and warns", () => {
    const plane = planeWith("beta", starts("2026-12-10"));
    expect(statusAt(plane)).toBe("beta");
    expect(codesAt(plane)).toEqual([["warning", "compliance.unmet_due_soon"]]);
    expect(runDoctor(worldOf(plane), healthy).ok).toBe(true);
  });

  it("then keeps it out of beta as well, with no deploy and no restart", () => {
    const plane = planeWith("beta", starts("2026-12-10"));
    expect(statusAt(plane, { now: day("2026-12-09") })).toBe("beta");
    expect(statusAt(plane, { now: day("2026-12-10") })).toBe("waitlist");
  });

  it("serves an allowlisted person at beta, and nobody else, when it holds live down", () => {
    const world = worldOf(within);
    expect(
      decide(world, { market: "us", port: "llm", adapter: "llm-a" }).reasons[0]
        ?.code
    ).toBe("market.beta_not_allowlisted");
    expect(
      decide(world, {
        market: "us",
        port: "llm",
        adapter: "llm-a",
        betaAllowlisted: true,
      }).outcome
    ).toBe("allow");
  });
});

describe("what meets an obligation", () => {
  const automated = { ...inForce, how: "automated" } as const;
  const documented = { ...inForce, how: "document" } as const;
  const counsel = { ...inForce, how: "counsel" } as const;

  it("is a control or a document, on the file's own say", () => {
    expect(statusAt(planeWith("live", [automated, documented]))).toBe("live");
  });

  it("is not counsel by itself: that waits for a recorded sign-off", () => {
    expect(statusAt(planeWith("live", [counsel]))).toBe("waitlist");
    expect(
      statusAt(planeWith("live", [counsel]), {
        signoffs: [signed("law/in-force")],
      })
    ).toBe("live");
  });

  it("can be a sign-off on something simply unmet, as decision 7 says", () => {
    expect(
      statusAt(planeWith("live", [inForce]), {
        signoffs: [signed("law/in-force")],
      })
    ).toBe("live");
  });

  it("holds through the last day of a sign-off, and stops the day after", () => {
    const plane = planeWith("live", [counsel]);
    const signoffs = [signed("law/in-force", "2026-12-01")];
    expect(statusAt(plane, { now: day("2026-12-01"), signoffs })).toBe("live");
    expect(statusAt(plane, { now: day("2026-12-02"), signoffs })).toBe(
      "waitlist"
    );
  });

  it("goes by the sign-off that lasts longest", () => {
    const plane = planeWith("live", [counsel]);
    const signoffs = [
      signed("law/in-force", "2026-12-01"),
      signed("law/in-force", "2027-01-01"),
      signed("law/in-force", "2026-11-01"),
    ];
    expect(statusAt(plane, { now: day("2026-12-20"), signoffs })).toBe("live");
  });

  it("does not take a sign-off on anything else", () => {
    expect(
      statusAt(planeWith("live", [counsel]), {
        signoffs: [signed("law/something-else")],
      })
    ).toBe("waitlist");
  });

  it("stops counting a control or a page past its review date, and a sign-off still counts", () => {
    const lapsing = { ...automated, reviewBy: "2026-12-01" };
    const plane = planeWith("live", [lapsing]);
    expect(statusAt(plane, { now: day("2026-12-01") })).toBe("live");
    expect(statusAt(plane, { now: day("2026-12-02") })).toBe("waitlist");
    expect(
      statusAt(plane, {
        now: day("2026-12-02"),
        signoffs: [signed("law/in-force")],
      })
    ).toBe("live");
  });
});

describe("a market's own review date", () => {
  const plane = planeWith("live", [], (market) => {
    market.reviewBy = "2026-12-01";
  });

  it("holds through the day, and falls back to waitlist the day after", () => {
    expect(statusAt(plane, { now: day("2026-12-01") })).toBe("live");
    expect(statusAt(plane, { now: day("2026-12-02") })).toBe("waitlist");
    expect(
      codesAt(plane, { now: day("2026-12-02") }).map(([, code]) => code)
    ).toContain("compliance.review_lapsed");
  });

  it("warns ahead of it", () => {
    const report = runDoctor(worldOf(plane, day("2026-11-25")), healthy);
    expect(report.findings.map(({ code }) => code)).toContain(
      "compliance.review_expiring"
    );
    expect(report.ok).toBe(true);
  });

  it("counts as lapsed when a market states none", () => {
    const none = planeWith("live", [], (market) => {
      market.reviewBy = undefined;
    });
    expect(statusAt(none)).toBe("waitlist");
  });

  it("cannot be signed around", () => {
    expect(
      statusAt(plane, {
        now: day("2026-12-02"),
        signoffs: [signed("anything/at-all")],
      })
    ).toBe("waitlist");
  });
});

describe("a market nobody has reviewed", () => {
  const unreviewed = testPlane((input) => {
    input.regimes = {
      "local-law-unreviewed": {
        status: "in_force",
        blocking: [
          {
            id: "local-counsel-review",
            inForceFrom: null,
            reviewBy: "2030-01-01",
            how: "counsel",
          },
        ],
      },
    };
    for (const market of Object.values(input.markets)) {
      market.regimes = ["local-law-unreviewed"];
    }
  });

  it("can never leave waitlist, whatever is signed", () => {
    const signoffs = [signed("local-law-unreviewed/local-counsel-review")];
    expect(statusAt(unreviewed, { signoffs })).toBe("waitlist");
    expect(
      ceilingOf(marketBlockers(worldOf(unreviewed, testNow, signoffs), "us"))
    ).toBe("waitlist");
    expect(codesAt(unreviewed, { signoffs }).map(([, code]) => code)).toContain(
      "compliance.local_law_unreviewed"
    );
  });
});

describe("the internal status", () => {
  const openToNobody = planeWith("internal", [inForce], (market) => {
    market.reviewBy = "2020-01-01";
  });

  it("is outside the ladder: the compliance gate does not apply to it", () => {
    expect(statusAt(openToNobody)).toBe("internal");
    expect(codesAt(openToNobody)).toEqual([]);
  });

  it("admits someone listed, on a market with everything against it", () => {
    expect(
      decide(worldOf(openToNobody), {
        market: "us",
        port: "llm",
        adapter: "llm-a",
        internalSubject: true,
      }).outcome
    ).toBe("allow");
  });

  it("admits nobody else, and a closed-beta tester on its allowlist beside the founders (FD2, CBT1)", () => {
    const world = worldOf(openToNobody);
    expect(
      decide(world, { market: "us", port: "llm", adapter: "llm-a" }).reasons[0]
        ?.code
    ).toBe("market.internal");
    expect(
      decide(world, {
        market: "us",
        port: "llm",
        adapter: "llm-a",
        betaAllowlisted: true,
      }).reasons.map((reason) => reason.code)
    ).not.toContain("market.internal");
  });

  it("opens nothing else for someone listed", () => {
    const beta = planeWith("beta", []);
    expect(
      decide(worldOf(beta), {
        market: "us",
        port: "llm",
        adapter: "llm-a",
        internalSubject: true,
      }).reasons[0]?.code
    ).toBe("market.beta_not_allowlisted");
  });
});

describe("a hold", () => {
  const held = planeWith("live", [], (market) => {
    market.holds = [
      { id: "storage", ceiling: "waitlist", reason: "Storage law." },
    ];
  });

  it("keeps a market on waitlist, and says why", () => {
    expect(statusAt(held)).toBe("waitlist");
    const finding = runDoctor(worldOf(held), healthy).findings.find(
      ({ code }) => code === "compliance.held"
    );
    expect(finding?.detail).toContain("Storage law.");
  });

  it("cannot be signed around", () => {
    expect(statusAt(held, { signoffs: [signed("law/in-force")] })).toBe(
      "waitlist"
    );
  });

  it("leaves internal alone, unless it is a denial, which no status passes", () => {
    const internal = planeWith("internal", [], (market) => {
      market.holds = [
        { id: "storage", ceiling: "waitlist", reason: "Storage law." },
      ];
    });
    expect(statusAt(internal)).toBe("internal");
    expect(() =>
      planeWith("internal", [], (market) => {
        market.holds = [{ id: "vendor", ceiling: "deny", reason: "No." }];
      })
    ).toThrow("nothing but `deny` applies");
  });
});

describe("an age block", () => {
  const blocked = (from?: string) =>
    planeWith("live", [], (market) => {
      market.age = {
        legal: 18,
        assurance: "estimate",
        effectiveFrom: from,
        unverifiedMode: "blocked",
      };
    });

  it("holds a market down from the day it binds, while no method is live", () => {
    const plane = blocked("2027-01-01");
    expect(statusAt(plane, { now: day("2026-12-31") })).toBe("live");
    expect(statusAt(plane, { now: day("2027-01-01") })).toBe("waitlist");
    expect(
      codesAt(plane, { now: day("2027-01-01") }).map(([, code]) => code)
    ).toContain("compliance.age_method_missing");
  });
});

function withParent(edit: (us: ControlPlaneInput["markets"][string]) => void) {
  return testPlane((input) => {
    const us = input.markets.us;
    if (!us) throw new Error("No market.");
    input.markets["us-ny"] = {
      ...us,
      status: "live",
      subdivision: { of: "us", code: "US-NY", areaCodes: ["212"] },
    };
    edit(us);
  });
}

describe("a sub-national key", () => {
  const family = testPlane((input) => {
    const us = input.markets.us;
    if (!us) throw new Error("No market.");
    input.markets["us-ny"] = {
      ...us,
      status: "live",
      subdivision: { of: "us", code: "US-NY", areaCodes: ["212"] },
    };
  });
  it("is served on its own status", () => {
    expect(marketStanding(worldOf(family), "us-ny").status).toBe("live");
  });

  it.each(["off", "hold"] as const)(
    "is reached by its country being %s",
    (status) => {
      const plane = withParent((us) => {
        us.status = status;
      });
      expect(marketStanding(worldOf(plane), "us-ny").status).toBe(status);
    }
  );

  it("is not closed by its country sitting on waitlist", () => {
    const plane = withParent((us) => {
      us.status = "waitlist";
    });
    expect(marketStanding(worldOf(plane), "us-ny").status).toBe("live");
  });

  it("is reached by a channel, an adapter or a rule on its country", () => {
    const decideIn = (plane: ControlPlane) =>
      decide(worldOf(plane), {
        market: "us-ny",
        port: "channel",
        channel: "telegram",
        adapter: "chat-a",
      }).reasons.map((reason) => reason.code);
    expect(
      decideIn(
        withParent((us) => {
          us.channels.telegram = { enabled: false };
        })
      )
    ).toContain("toggle.channel_off");
    expect(
      decideIn(
        withParent((us) => {
          us.adapters = { "chat-a": { enabled: false } };
        })
      )
    ).toContain("toggle.adapter_off");
    const ruled = testPlane((input) => {
      const us = input.markets.us;
      if (!us) throw new Error("No market.");
      input.markets["us-ny"] = {
        ...us,
        subdivision: { of: "us", code: "US-NY", areaCodes: ["212"] },
      };
      input.rules = [
        {
          id: "no-telegram-in-us",
          when: { market: "us", channel: "telegram" },
          effect: "deny",
        },
      ];
    });
    expect(decideIn(ruled)).toContain("rules.denied");
  });

  it("is left out of a rule its country is excluded from", () => {
    const ruled = testPlane((input) => {
      const us = input.markets.us;
      if (!us) throw new Error("No market.");
      input.markets["us-ny"] = {
        ...us,
        subdivision: { of: "us", code: "US-NY", areaCodes: ["212"] },
      };
      input.rules = [
        {
          id: "everywhere-but-us",
          when: { notMarket: "us", channel: "telegram" },
          effect: "deny",
        },
      ];
    });
    expect(
      decide(worldOf(ruled), {
        market: "us-ny",
        port: "channel",
        channel: "telegram",
        adapter: "chat-a",
      }).reasons.map((reason) => reason.code)
    ).not.toContain("rules.denied");
  });

  it("names a country that exists", () => {
    expect(() =>
      testPlane((input) => {
        const us = input.markets.us;
        if (!us) throw new Error("No market.");
        input.markets["us-ny"] = {
          ...us,
          subdivision: { of: "nowhere", code: "US-NY", areaCodes: ["212"] },
        };
      })
    ).toThrow('Unknown market "nowhere"');
  });
});

describe("stored cards", () => {
  const key = "pci-dss/no-stored-pan-in-hosted-product";
  const qsa = [signed(key)];

  function claiming(
    status: Status,
    edit: (market: ControlPlaneInput["markets"][string]) => void
  ) {
    return planeWith(status, [], edit);
  }

  it.each(["live", "beta", "internal", "waitlist", "off"] as const)(
    "fails stored cards with no QSA sign-off, whatever the status: %s",
    (status) => {
      const plane = claiming(status, (market) => {
        market.features = { ...market.features, storedCards: true };
      });
      const report = runDoctor(worldOf(plane), healthy);
      expect(report.ok).toBe(false);
      expect(report.findings.map(({ code }) => code)).toContain(
        "compliance.stored_cards_no_qsa"
      );
    }
  );

  it("passes once a QSA's written scoping is on record", () => {
    const plane = claiming("waitlist", (market) => {
      market.features = { ...market.features, storedCards: true };
    });
    expect(runDoctor(worldOf(plane, testNow, qsa), healthy).ok).toBe(true);
  });

  it("fails again once that sign-off has run out", () => {
    const plane = claiming("waitlist", (market) => {
      market.features = { ...market.features, storedCards: true };
    });
    expect(
      runDoctor(worldOf(plane, testNow, [signed(key, "2026-11-01")]), healthy)
        .ok
    ).toBe(false);
  });

  it("treats carrying a card through Link the same way", () => {
    const plane = claiming("waitlist", (market) => {
      market.payments = { modes: ["handoff", "link_card"] };
    });
    expect(runDoctor(worldOf(plane), healthy).ok).toBe(false);
  });

  it("refuses the tool that fills a card until the mode is listed and scoped", () => {
    const tools = {
      fill_from_link: {
        effectClass: "irreversible" as const,
        reads: "own" as const,
        paymentMode: "link_card" as const,
      },
    };
    const rules: ControlPlaneInput["rules"] = [
      {
        id: "approve",
        when: { effectClass: "irreversible" },
        effect: "require_approval",
      },
    ];
    const asked = {
      market: "us",
      tool: "fill_from_link",
      effectClass: "irreversible",
    } as const;
    const unlisted = testPlane((input) => {
      input.tools = tools;
      input.rules = rules;
    });
    expect(
      decide(worldOf(unlisted), asked).reasons.map((reason) => reason.code)
    ).toContain("toggle.payment_mode_off");
    const listed = testPlane((input) => {
      input.tools = tools;
      input.rules = rules;
      const us = input.markets.us;
      if (us) us.payments = { modes: ["link_card"] };
    });
    expect(
      decide(worldOf(listed), asked).reasons.map((reason) => reason.code)
    ).toContain("toggle.payment_needs_qsa");
    // Scoped, it is still a payment rail, so it stays off until the founder turns rails on
    // for that market and status (decision BK13).
    expect(
      decide(worldOf(listed, testNow, qsa), asked).reasons.map(
        (reason) => reason.code
      )
    ).toContain("toggle.payment_rails_off");
    const railsOn = testPlane((input) => {
      input.tools = tools;
      input.rules = rules;
      const us = input.markets.us;
      if (us) {
        us.payments = { modes: ["link_card"], railsAt: [us.status] };
        us.features = { ...us.features, paymentRails: true };
      }
    });
    expect(decide(worldOf(railsOn, testNow, qsa), asked).outcome).toBe(
      "require_approval"
    );
  });
});

describe("a claim of zero retention", () => {
  const key = "in-dpdp/one-year-retention-floor";

  it("fails a zero-retention claim while a vendor on the chain does not have it active", () => {
    const plane = planeWith("waitlist", [], (market) => {
      market.retention = {
        mode: "zdr",
        messagesDays: 90,
        tracesDays: 35,
        infrastructureLogsDays: 180,
        // The ledger's own tiers: the schema refuses others (PT10).
        auditMonths: [13, 24, 60],
      };
    });
    const adapters = testAdapters.map((adapter) =>
      adapter.id === "llm-a"
        ? testAdapter("llm-a", "llm", {
            retention: {
              defaultContentDays: 30,
              zdr: { available: true, activeForUs: false, carveOuts: [] },
              metadataDays: 30,
            },
          })
        : adapter
    );
    const report = runDoctor(testWorld(plane, adapters), healthy);
    expect(report.ok).toBe(false);
    expect(
      report.findings.find(
        ({ code }) => code === "compliance.retention_claim_false"
      )?.detail
    ).toContain('"llm-a"');
  });

  it("passes when every vendor on the chain has it active", () => {
    const plane = planeWith("waitlist", [], (market) => {
      market.retention = {
        mode: "zdr",
        messagesDays: 90,
        tracesDays: 35,
        infrastructureLogsDays: 180,
        // The ledger's own tiers: the schema refuses others (PT10).
        auditMonths: [13, 24, 60],
      };
    });
    expect(runDoctor(worldOf(plane), healthy).ok).toBe(true);
  });

  it("needs counsel where a law sets a floor it would contradict", () => {
    const plane = planeWith("waitlist", [], (market) => {
      market.retention = {
        mode: "zdr",
        messagesDays: 365,
        tracesDays: 35,
        infrastructureLogsDays: 180,
        // The ledger's own tiers: the schema refuses others (PT10).
        auditMonths: [13, 24, 60],
        zeroClaimNeeds: key,
      };
    });
    expect(
      runDoctor(worldOf(plane), healthy).findings.map(({ code }) => code)
    ).toContain("compliance.retention_claim_unsigned");
    expect(runDoctor(worldOf(plane, testNow, [signed(key)]), healthy).ok).toBe(
      true
    );
  });
});

function automationPlane(
  mode: ControlPlaneInput["markets"][string]["accountAutomation"]
) {
  return testPlane((input) => {
    input.tools = {
      fill_from_vault: {
        effectClass: "irreversible",
        reads: "own",
        accountAutomation: true,
      },
    };
    input.rules = [
      {
        id: "approve",
        when: { effectClass: "irreversible" },
        effect: "require_approval",
      },
    ];
    const us = input.markets.us;
    if (us) {
      us.accountAutomation = mode;
      us.accountAutomationSignoff =
        mode === "allowed_with_signoff" ? "law/hosted-login" : undefined;
    }
  });
}

describe("logged-in automation", () => {
  const asked = {
    market: "us",
    tool: "fill_from_vault",
    effectClass: "irreversible",
  } as const;

  const codes = (plane: ControlPlane, signoffs: readonly Signoff[] = []) =>
    decide(worldOf(plane, testNow, signoffs), asked).reasons.map(
      (reason) => reason.code
    );

  it("keeps logged-in automation off until its sign-off is recorded", () => {
    const plane = automationPlane("allowed_with_signoff");
    expect(codes(plane)).toContain("toggle.account_automation_unsigned");
    expect(
      decide(worldOf(plane, testNow, [signed("law/hosted-login")]), asked)
        .outcome
    ).toBe("require_approval");
  });

  it.each(["off", "official_rails_only"] as const)(
    "refuses it where a market says %s",
    (mode) => {
      expect(codes(automationPlane(mode))).toContain(
        "toggle.account_automation_off"
      );
    }
  );

  it("refuses per-site approval until one can be recorded", () => {
    expect(codes(automationPlane("user_approved_per_site"))).toContain(
      "toggle.account_automation_needs_site_approval"
    );
  });

  it("leaves other tools alone", () => {
    expect(
      decide(worldOf(automationPlane("off")), {
        market: "us",
        tool: "web_search",
        effectClass: "read",
      }).outcome
    ).toBe("allow");
  });
});

function setTo(id: string, status: "beta" | "live" | "internal") {
  return (plane: ControlPlane): ControlPlane => {
    const market = plane.markets[id];
    if (!market) throw new Error(`No market "${id}".`);
    return {
      ...plane,
      markets: { ...plane.markets, [id]: { ...market, status } },
    };
  };
}

describe("the ladder on the real config", () => {
  const declarations = adapterRegistry.map((entry) => entry.handling);
  const catalog = buildAdapterCatalog(adapterRegistry);

  function realWorld(
    edit: (plane: ControlPlane) => ControlPlane = (plane) => plane,
    now = Date.parse("2026-11-10T12:00:00Z"),
    signoffs: readonly Signoff[] = []
  ): PolicyWorld {
    const plane = edit(controlPlane);
    return {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog,
      now,
      production: true,
      signoffs,
    };
  }

  it("passes as it ships, because nothing is set above what it is allowed", () => {
    const report = runDoctor(realWorld(), healthy);
    expect(
      report.findings.filter(({ code }) => code.startsWith("compliance."))
    ).toEqual([]);
    expect(ladderBreaches(realWorld())).toEqual([]);
  });

  it.each(["us", "ca", "au", "nz", "sg", "in"])(
    "refuses %s at beta today, because obligations in force are unmet",
    (id) => {
      const world = realWorld(setTo(id, "beta"));
      expect(marketStanding(world, id).status).toBe("waitlist");
      expect(marketBlockers(world, id).inForce.length).toBeGreaterThan(0);
      expect(runDoctor(world, healthy).ok).toBe(false);
    }
  );

  it("names CERT-In's contact, clock and logs as what stands before India's first user", () => {
    const { inForce: unmet } = marketBlockers(realWorld(), "in");
    expect(unmet.map(({ key }) => key)).toEqual(
      expect.arrayContaining([
        "in-cert-in/point-of-contact",
        "in-cert-in/incident-report-6-hours",
        "in-cert-in/ntp-time-sync",
        "in-cert-in/ict-logs-180-days",
      ])
    );
  });

  // It stood here while the vault could hold a card. Its control is the proof it no longer does.
  it("has cards in the vault off the list of what stands before a real market", () => {
    const standing = marketBlockers(realWorld(), "us").inForce.map(
      ({ key }) => key
    );
    expect(standing).not.toContain("pci-dss/no-sad-storage");
    expect(standing).toContain("pci-dss/no-stored-pan-in-hosted-product");
  });

  it("opens a market once everything is signed, and holds live for what starts soon", () => {
    const signedInForce = marketBlockers(realWorld(), "us").inForce.map(
      ({ key }) => signed(key, "2099-01-01")
    );
    const atBeta = realWorld(setTo("us", "beta"), undefined, signedInForce);
    expect(marketStanding(atBeta, "us").status).toBe("beta");
    // 2027-01-01 is California's, Colorado's and others', so by December it holds live down.
    const december = Date.parse("2026-12-20T12:00:00Z");
    const atLive = realWorld(setTo("us", "live"), december, signedInForce);
    expect(marketStanding(atLive, "us").status).toBe("beta");
    expect(marketBlockers(atLive, "us").dueSoon.map(({ key }) => key)).toEqual(
      expect.arrayContaining(["us-ca-sb1119/age-determination"])
    );
    const everything = realWorld(setTo("us", "live"), december, everySignoff);
    expect(marketStanding(everything, "us").status).toBe("live");
  });

  it("falls every market back when its review lapses, whatever is signed", () => {
    const lapsed = Date.parse("2027-02-03T12:00:00Z");
    const world = realWorld(setTo("us", "live"), lapsed, everySignoff);
    expect(marketStanding(world, "us").status).toBe("waitlist");
    expect(marketStanding(world, "us").heldBecause).toContain("2027-02-02");
  });

  it("keeps each day's verdict to that day", () => {
    expect(dayOf(Date.parse("2026-12-31T23:59:59Z"))).toBe("2026-12-31");
    expect(dayOf(Date.parse("2027-01-01T00:00:00Z"))).toBe("2027-01-01");
  });

  it("keeps a place nobody has reviewed down, with every obligation signed", () => {
    const world = realWorld(setTo("pe", "live"), undefined, everySignoff);
    expect(marketStanding(world, "pe").status).toBe("waitlist");
    expect(marketStanding(world, "pe").heldBecause).toContain(
      "nobody has reviewed its local law"
    );
  });

  it.each(["pr", "gu", "vi"])(
    "keeps %s down until OpenAI's list names it, with every obligation signed",
    (id) => {
      const world = realWorld(setTo(id, "beta"), undefined, everySignoff);
      expect(marketStanding(world, id).status).toBe("waitlist");
      expect(marketBlockers(world, id).holds[0]?.id).toBe(
        "vendor-list-unknown"
      );
    }
  );

  it("still enforces the OpenAI data-sharing attestation, through 2027-02-02 and not after", () => {
    const codes = (now: number) =>
      decide(realWorld(setTo("us", "internal"), now), {
        market: "us",
        port: "llm",
        adapter: "openai",
        internalSubject: true,
      }).reasons.map((reason) => reason.code);
    expect(codes(Date.parse("2027-02-02T12:00:00Z"))).not.toContain(
      "policy.attestation_expired"
    );
    expect(codes(Date.parse("2027-02-03T12:00:00Z"))).toContain(
      "policy.attestation_expired"
    );
  });
});
