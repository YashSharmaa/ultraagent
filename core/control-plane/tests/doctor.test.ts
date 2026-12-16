import { describe, expect, it } from "vitest";
import {
  controlPlaneReferenceIssues,
  runDoctor,
} from "@core/control-plane/doctor";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import type { PolicyAdapter } from "@core/control-plane/decide";
import type { DoctorFinding, DoctorReport } from "@core/control-plane/doctor";
import type { ControlPlaneInput } from "@core/control-plane/types";
import {
  testAdapter,
  testAdapters,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";

const healthy = { rejected: [], shadowedEnvPaths: [] };

function findingCodes(report: DoctorReport) {
  return report.findings.map((finding) => finding.code);
}

/** The finding that names a served market with no weather source (S2), if there is one. */
function weatherFor(report: DoctorReport, market: string) {
  return report.findings.find(
    (item) =>
      item.code === "market.weather_chain_empty" && item.market === market
  );
}

/** The doctor's findings on public holiday lists (ESW17). */
function holidayFindings(report: DoctorReport) {
  return report.findings.filter(({ code }) =>
    code.startsWith("config.holidays")
  );
}

describe("runDoctor", () => {
  it("passes when every live market resolves its required ports", () => {
    const report = runDoctor(testWorld(), healthy);
    expect(report.ok).toBe(true);
    expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("fails when a live market cannot resolve a required port", () => {
    const report = runDoctor(
      testWorld(
        undefined,
        testAdapters.filter((adapter) => adapter.port !== "llm")
      ),
      healthy
    );
    expect(report.ok).toBe(false);
    const finding = report.findings.find(
      (item) => item.code === "market.required_port_empty"
    );
    expect(finding).toMatchObject({
      severity: "error",
      market: "us",
      port: "llm",
    });
  });

  it("only warns for a beta market, and ignores off and waitlist", () => {
    const report = runDoctor(
      testWorld(
        testPlane((input) => {
          for (const id of ["us", "au"]) {
            const market = input.markets[id];
            if (market) market.status = "off";
          }
        }),
        [
          ...testAdapters.filter((adapter) => adapter.port !== "llm"),
          testAdapter("llm-a", "llm", {}, { status: "planned" }),
          testAdapter("llm-b", "llm", {}, { status: "planned" }),
        ]
      ),
      healthy
    );
    expect(report.ok).toBe(true);
    const missing = report.findings.filter(
      (item) => item.code === "market.required_port_empty"
    );
    expect(missing.map((item) => [item.market, item.severity])).toEqual([
      ["ca", "warning"],
    ]);
    expect(report.markets.find((m) => m.market === "eu")?.served).toBe(false);
    expect(report.markets.find((m) => m.market === "nz")?.served).toBe(false);
  });

  it("fails a live market that promises a channel nothing can carry", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) us.channels.imessage = { enabled: true };
    });
    const report = runDoctor(testWorld(plane), healthy);
    expect(report.ok).toBe(false);
    expect(
      report.findings.find(
        (item) => item.code === "market.enabled_channel_empty"
      )
    ).toMatchObject({ market: "us", channel: "imessage", severity: "error" });
  });

  it("fails a live market when a declared adapter's vendor code is not built", () => {
    const report = runDoctor(
      testWorld(undefined, [
        ...testAdapters.filter((adapter) => adapter.port !== "llm"),
        testAdapter("llm-a", "llm", {}, { status: "planned" }),
        testAdapter("llm-b", "llm", {}, { status: "planned" }),
      ]),
      healthy
    );
    expect(report.ok).toBe(false);
    expect(findingCodes(report)).toContain("market.required_port_empty");
  });

  // Step S2 (acceptance scenario 53): with no forecast source, "right now" came from a
  // web page in another country's units. The doctor names every served market with no weather.
  it("names a served market whose weather chain is empty, and why", () => {
    const listed = testPlane((input) => {
      const main = input.stacks.main;
      if (main) main.weather = ["weather-a"];
    });
    const unbuilt = runDoctor(
      testWorld(listed, [
        ...testAdapters,
        testAdapter("weather-a", "weather", {}, { status: "planned" }),
      ]),
      healthy
    );
    expect(weatherFor(unbuilt, "us")).toMatchObject({
      severity: "warning",
      port: "weather",
    });
    expect(weatherFor(unbuilt, "us")?.detail).toContain("weather-a:");
    // A warning, so it never stops a server, and nothing else is said about the same port.
    expect(unbuilt.ok).toBe(true);
    expect(
      unbuilt.findings.filter(
        (item) =>
          item.code === "market.optional_port_empty" && item.port === "weather"
      )
    ).toEqual([]);
    // With none listed it says so; a market that serves nobody is not named.
    const none = runDoctor(testWorld(), healthy);
    expect(weatherFor(none, "us")?.detail).toContain("No source is listed");
    expect(weatherFor(none, "nz")).toBeUndefined();
    // A source that can serve leaves nothing to name.
    const served = runDoctor(
      testWorld(listed, [...testAdapters, testAdapter("weather-a", "weather")]),
      healthy
    );
    expect(weatherFor(served, "us")).toBeUndefined();
  });

  it("checks a dev market outside production and not inside", () => {
    expect(
      runDoctor(testWorld(), healthy).markets.find((m) => m.market === "dev")
        ?.served
    ).toBe(false);
    const outside = runDoctor(
      testWorld(undefined, undefined, { production: false }),
      healthy
    );
    expect(outside.markets.find((m) => m.market === "dev")?.served).toBe(true);
  });

  it("fails on a rejected override layer", () => {
    const report = runDoctor(testWorld(), {
      rejected: [
        {
          source: "db",
          issues: ["bad row"],
          paths: ["a.b"],
          unreadable: false,
        },
      ],
      shadowedEnvPaths: [],
    });
    expect(report.ok).toBe(false);
    expect(findingCodes(report)).toContain("overrides.rejected");
  });

  it("fails when overrides could not be read", () => {
    const report = runDoctor(testWorld(), {
      ...healthy,
      sourceIssues: ["Could not read database overrides."],
    });
    expect(report.ok).toBe(false);
    expect(findingCodes(report)).toContain("overrides.unavailable");
  });

  it("warns when a database row shadows an env value", () => {
    const report = runDoctor(testWorld(), {
      rejected: [],
      shadowedEnvPaths: ["markets.us.status"],
    });
    expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(report.ok).toBe(true);
    expect(findingCodes(report)).toContain("overrides.env_shadowed");
  });

  it("fails on an invalid declaration", () => {
    const broken = testAdapter("search-a", "search");
    const handling = structuredClone(broken.handling);
    Reflect.deleteProperty(handling, "training");
    const report = runDoctor(
      {
        ...testWorld(),
        catalog: buildAdapterCatalog([
          ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
          { ...broken, handling },
        ]),
      },
      healthy
    );
    expect(report.ok).toBe(false);
    expect(findingCodes(report)).toContain("declaration.invalid");
  });

  it("warns ahead of a declaration lapsing, and when it has lapsed", () => {
    const soon = runDoctor(
      testWorld(undefined, undefined, {
        now: Date.parse("2027-01-25T00:00:00Z"),
      }),
      healthy
    );
    expect(findingCodes(soon)).toContain("declaration.expiring");
    const lapsed = runDoctor(
      testWorld(undefined, undefined, {
        now: Date.parse("2027-03-01T00:00:00Z"),
      }),
      healthy
    );
    expect(findingCodes(lapsed)).toContain("declaration.expired");
    // Every adapter lapsed, so the live markets fail too.
    expect(lapsed.ok).toBe(false);
  });

  // The cold check of esc-windows (ESW17): a market's public holiday lists run out on a date, and a
  // working-day window that would end past them is never offered, so the doctor says so first.
  it("warns from 120 days before a market's public holidays run out, and fails once they have", () => {
    const lists = {
      ...healthy,
      holidayLists: [{ market: "au", through: "2027-12-31" }],
    };
    const at = (iso: string) =>
      runDoctor(
        testWorld(undefined, undefined, { now: Date.parse(iso) }),
        lists
      );
    expect(holidayFindings(at("2027-09-01T00:00:00Z"))).toEqual([]);
    const [soon] = holidayFindings(at("2027-09-03T00:00:00Z"));
    expect(soon).toMatchObject({
      severity: "warning",
      code: "config.holidays_ending",
      market: "au",
    });
    expect(soon?.detail).toContain("2027-12-31");
    expect(soon?.detail).toContain("config/trips.ts");
    expect(holidayFindings(at("2027-12-31T12:00:00Z"))).toMatchObject([
      { severity: "warning", code: "config.holidays_ending" },
    ]);
    expect(holidayFindings(at("2028-01-01T00:00:00Z"))).toMatchObject([
      { severity: "error", code: "config.holidays_lapsed", market: "au" },
    ]);
    // Lists that never run out, or none, say nothing.
    expect(holidayFindings(runDoctor(testWorld(), healthy))).toEqual([]);
  });

  it("names exactly what to check for an attestation", () => {
    const report = runDoctor(
      testWorld(undefined, [
        ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
        testAdapter("search-a", "search", {
          requiredAttestations: [
            {
              id: "org-sharing",
              check: 'Vendor dashboard: "Share data"',
              expected: "Disabled",
            },
          ],
        }),
      ]),
      healthy
    );
    const finding = report.findings.find(
      (item) => item.code === "attestation_missing"
    );
    expect(finding?.detail).toContain('Vendor dashboard: "Share data"');
    expect(finding?.detail).toContain('"Disabled"');
  });

  it("reports what each adapter is missing, by name and never by value", () => {
    const report = runDoctor(
      testWorld(
        undefined,
        [
          ...testAdapters.filter((adapter) => adapter.id !== "search-a"),
          testAdapter(
            "search-a",
            "search",
            {},
            { requiredEnv: ["KEY_SET", "KEY_UNSET"] }
          ),
        ],
        { envFor: () => ({ KEY_SET: "the-secret-value" }) }
      ),
      healthy
    );
    expect(
      report.adapters.find((adapter) => adapter.adapter === "search-a")
    ).toMatchObject({ status: "built", missingEnv: ["KEY_UNSET"] });
    expect(JSON.stringify(report)).not.toContain("the-secret-value");
  });

  describe("a set value an adapter refuses (SNC1)", () => {
    /** A voice adapter like ElevenLabs': its default must be on its own stock list. */
    const flaggedVoice: PolicyAdapter = {
      ...testAdapter(
        "voice-a",
        "voice",
        {},
        { requiredEnv: ["VOICE", "LIST"] }
      ),
      refusedEnvIsError: ["VOICE", "LIST"],
      availability(env) {
        const list = (env.LIST ?? "").split(",").filter((one) => one !== "");
        const missingEnv = [
          ...(env.VOICE && list.includes(env.VOICE) ? [] : ["VOICE"]),
          ...(list.length > 0 ? [] : ["LIST"]),
        ];
        return missingEnv.length === 0
          ? { available: true }
          : { available: false, reason: "missing_env", missingEnv };
      },
    };
    /** The next adapter on the port, which would quietly answer instead. */
    const fallbackVoice = testAdapter("voice-b", "voice");
    /** One whose region check refuses a shared variable, with no flag on it. */
    const regionLlm: PolicyAdapter = {
      ...testAdapter("llm-region", "llm", {}, { requiredEnv: ["REGION"] }),
      availability(env) {
        return env.REGION === "here"
          ? { available: true }
          : { available: false, reason: "missing_env", missingEnv: ["REGION"] };
      },
    };
    const worldWith = (env: Readonly<Record<string, string>>) =>
      testWorld(
        undefined,
        [...testAdapters, flaggedVoice, fallbackVoice, regionLlm],
        { envFor: () => env }
      );

    it("fails on a default off the list, naming the variable and never its value", () => {
      const report = runDoctor(
        worldWith({
          VOICE: "ClonedVoiceValue99",
          LIST: "aaaaaaaa1,bbbbbbbb2",
          REGION: "elsewhere",
        }),
        healthy
      );
      expect(report.ok).toBe(false);
      const refused = report.findings.filter(
        (finding) => finding.code === "adapter.env_refused"
      );
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({ severity: "error", port: "voice" });
      expect(refused[0]?.detail).toContain("VOICE");
      expect(refused[0]?.detail).toContain('"voice-a"');
      expect(JSON.stringify(report)).not.toContain("ClonedVoiceValue99");
    });

    it("names the list too when it is set and refused, and neither when the default is on it", () => {
      const both = runDoctor(
        worldWith({ VOICE: "aaaaaaaa1", LIST: ",", REGION: "here" }),
        healthy
      );
      expect(
        both.findings
          .filter((finding) => finding.code === "adapter.env_refused")
          .map(
            (finding) => /refuses the value (\w+) /u.exec(finding.detail)?.[1]
          )
      ).toEqual(["VOICE", "LIST"]);
      const good = runDoctor(
        worldWith({ VOICE: "aaaaaaaa1", LIST: "aaaaaaaa1", REGION: "here" }),
        healthy
      );
      expect(findingCodes(good)).not.toContain("adapter.env_refused");
      expect(good.ok).toBe(true);
    });

    it("says nothing of a variable nobody set, or one refused by an adapter that flags none", () => {
      const report = runDoctor(worldWith({ REGION: "elsewhere" }), healthy);
      expect(findingCodes(report)).not.toContain("adapter.env_refused");
      expect(report.ok).toBe(true);
    });
  });

  it("leaves env unreported when it was not checked", () => {
    const report = runDoctor(testWorld(), healthy);
    expect(report.adapters[0]?.missingEnv).toBeUndefined();
  });
});

describe("controlPlaneReferenceIssues", () => {
  const catalog = buildAdapterCatalog(testAdapters);

  it("passes when every id is registered on the right port", () => {
    expect(controlPlaneReferenceIssues(testPlane(), catalog)).toEqual([]);
  });

  // A typo in a kill switch would otherwise silently do nothing.
  it("flags a typo in a global kill switch", () => {
    const plane = testPlane((input) => {
      input.adapters = { "searh-a": { enabled: false } };
    });
    expect(controlPlaneReferenceIssues(plane, catalog)).toEqual([
      'adapters names unknown adapter "searh-a".',
    ]);
  });

  it("flags a typo in a market toggle, a rule, or a chain", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) {
        us.adapters = { nope: { enabled: false } };
        us.overrides = { search: ["ghost"] };
      }
      input.rules = [{ id: "r", when: { adapter: "phantom" }, effect: "deny" }];
    });
    const issues = controlPlaneReferenceIssues(plane, catalog).join("\n");
    expect(issues).toContain('"nope"');
    expect(issues).toContain('"ghost"');
    expect(issues).toContain('"phantom"');
  });

  it("flags an adapter listed under a port it does not serve", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) us.overrides = { search: ["chat-a"] };
    });
    expect(controlPlaneReferenceIssues(plane, catalog).join()).toContain(
      'lists "chat-a" under "search"'
    );
  });
});

function live(edit?: (input: ControlPlaneInput) => void) {
  return testPlane((input) => {
    const us = input.markets.us;
    if (us) us.status = "live";
    edit?.(input);
  });
}

function codes(plane: ReturnType<typeof testPlane>, adapters = testAdapters) {
  return runDoctor(testWorld(plane, adapters), {
    rejected: [],
    shadowedEnvPaths: [],
  }).findings;
}

function on(code: string, market = "us") {
  return (finding: DoctorFinding) =>
    finding.code === code && finding.market === market;
}

describe("the routes a market runs on", () => {
  it("passes a live market whose routes all have a recent pass on record", () => {
    expect(codes(live()).filter(on("market.route_not_evaluated"))).toEqual([]);
  });

  it("fails a live market on a model nobody has evaluated, and names it", () => {
    const found = codes(
      live((input) => {
        const us = input.markets.us;
        if (us) {
          us.overrides = {
            llm: { routes: { "llm-a": { reply: { model: "new-model" } } } },
          };
        }
      })
    ).find(on("market.route_not_evaluated"));
    expect(found?.severity).toBe("error");
    expect(found?.detail).toContain('"new-model"');
    expect(found?.detail).toContain('route "reply"');
    expect(found?.detail).toContain("pnpm eval:route");
  });

  it("only warns on a beta market, which already opted into a rough edge", () => {
    const found = codes(
      testPlane((input) => {
        input.routeEvals = [];
      })
    ).find(on("market.route_not_evaluated", "ca"));
    expect(found?.severity).toBe("warning");
  });

  it("does not accept a failed run as a pass", () => {
    const found = codes(
      live((input) => {
        for (const record of input.routeEvals ?? []) {
          if (record.route === "reply") record.passed = 0;
        }
      })
    ).find(on("market.route_not_evaluated"));
    expect(found?.severity).toBe("error");
    expect(found?.detail).toContain("failed its last route eval");
  });

  it("goes by the newest run, so an old pass cannot cover a fresh failure", () => {
    const found = codes(
      live((input) => {
        input.routeEvals = [
          ...(input.routeEvals ?? []),
          {
            adapter: "llm-a",
            route: "reply",
            model: "test-model",
            at: "2026-11-05",
            passed: 1,
            total: 3,
          },
        ];
      })
    ).find(on("market.route_not_evaluated"));
    expect(found?.detail).toContain(
      "failed its last route eval, on 2026-11-05"
    );
  });

  it("takes a newer pass over an older failure", () => {
    const found = codes(
      live((input) => {
        input.routeEvals = [
          {
            adapter: "llm-a",
            route: "reply",
            model: "test-model",
            at: "2026-10-01",
            passed: 0,
            total: 3,
          },
          ...(input.routeEvals ?? []),
        ];
      })
    ).filter(on("market.route_not_evaluated"));
    expect(found).toEqual([]);
  });

  it("asks for a fresh run after 90 days, and never stops a server over the date", () => {
    const report = runDoctor(
      testWorld(
        live((input) => {
          for (const record of input.routeEvals ?? []) {
            record.at = "2026-08-01";
          }
        })
      ),
      healthy
    );
    const found = report.findings.find(on("market.route_eval_stale"));
    expect(found?.severity).toBe("warning");
    expect(found?.detail).toContain("last passed its route eval on 2026-08-01");
    expect(report.findings.filter(on("market.route_not_evaluated"))).toEqual(
      []
    );
    expect(report.ok).toBe(true);
  });

  it("does not ask for a route the eval has no cases for", () => {
    const found = codes(
      live((input) => {
        const us = input.markets.us;
        if (us) {
          us.overrides = {
            llm: {
              routes: { "llm-a": { compaction: { model: "new-model" } } },
            },
          };
        }
      })
    ).filter(on("market.route_not_evaluated"));
    expect(found).toEqual([]);
  });

  // The judge asks through its own family alone, so its route chain is asked nothing (MFV1):
  // tests/control-plane/memory-behind-openai.test.ts holds its family to the judge's eval.
  it.each(["memory"] as const)(
    "asks for the %s route, which a person relies on unseen (MFA1)",
    (route) => {
      const found = codes(
        live((input) => {
          const us = input.markets.us;
          if (us) {
            us.overrides = {
              llm: { routes: { "llm-a": { [route]: { model: "new-model" } } } },
            };
          }
        })
      ).find(on("market.route_not_evaluated"));
      expect(found?.severity).toBe("error");
      expect(found?.detail).toContain(`route "${route}"`);
    }
  );

  it("asks the judge's model of the judge's family, which every judge call goes out on (MFV1)", () => {
    const found = codes(
      live((input) => {
        const us = input.markets.us;
        if (us) {
          us.overrides = {
            llm: { routes: { "llm-a": { judge: { model: "new-model" } } } },
          };
        }
      })
    ).filter(on("market.route_not_evaluated"));
    expect(found.map((finding) => finding.detail)).toEqual([
      expect.stringContaining(
        `the judge's questions on "llm-a": model "new-model" has no route eval`
      ),
    ]);
  });

  describe("what an adapter says about a route", () => {
    const declared: PolicyAdapter = {
      ...testAdapter("llm-a", "llm"),
      checkRoute: (spec) => [
        {
          kind: "degraded",
          modelId: spec.model,
          setting: "verbosity",
          asked: "low",
          sent: "not sent",
        },
        { kind: "refused", modelId: spec.model, why: "It is outside." },
      ],
    };
    const adapters = testAdapters.map((adapter) =>
      adapter.id === "llm-a" ? declared : adapter
    );

    it("fails a live market on a route the adapter would refuse", () => {
      const found = codes(live(), adapters).find(on("market.route_refused"));
      expect(found?.severity).toBe("error");
      expect(found?.detail).toContain("It is outside.");
      expect(found?.detail).toContain("Every call on this route would fail.");
    });

    it("warns about a tier the vendor cannot honour, saying what goes out instead", () => {
      const found = codes(live(), adapters).find(on("market.route_degraded"));
      expect(found?.severity).toBe("warning");
      expect(found?.detail).toContain("verbosity low goes out as not sent");
      expect(found?.detail).toContain('"test-model"');
    });

    it("keeps out of the way of an adapter the market cannot use", () => {
      const off = codes(
        live((input) => {
          const us = input.markets.us;
          if (us) {
            us.adapters = { "llm-a": { enabled: false } };
          }
        }),
        adapters
      );
      expect(off.filter(on("market.route_refused"))).toEqual([]);
    });
  });
});
