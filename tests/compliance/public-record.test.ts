/**
 * What the public record says, on the real config and the real adapter declarations. A page that
 * cannot drift has to change when what runs changes, so each of these flips something and looks
 * at the statement. The periods and claims are readings, not legal advice, and what this holds is
 * that the page says what the config says and nothing stronger.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { localHelperOverrides } from "@config/stacks";
import {
  adapterRecords,
  adapterRecordsSchema,
  publicStatement,
  publicStatementSchema,
} from "@core/compliance/public-record";
import { buildAdapterCatalog, ownEntry } from "@core/control-plane/decide";
import type { PolicyAdapter, PolicyWorld } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { everySignoff } from "@tests/helpers/compliance";
import {
  testAdapter,
  testAdapters,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const declarations = adapterRegistry.map((definition) => definition.handling);
const catalog = buildAdapterCatalog(adapterRegistry);
const now = Date.parse("2026-11-05T12:00:00Z");

/** Every adapter has its keys, unless a test says otherwise. */
const allKeys = (adapter: {
  readonly requiredEnv: readonly string[];
}): Readonly<Record<string, string>> =>
  Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"]));

function worldWith(
  overrides: Readonly<Record<string, JsonValue>> = {},
  extra: Partial<PolicyWorld> = {}
): PolicyWorld {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "env",
        entries: Object.entries(overrides).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return {
    plane: effective.plane,
    policyVersion: effective.version,
    catalog,
    now,
    production: true,
    envFor: allKeys,
    ...extra,
  };
}

/** The real declarations, as if the model vendor had agreed to keep nothing. */
function catalogWithRetentionActive() {
  const openai = adapterRegistry.find(({ id }) => id === "openai");
  if (!openai) throw new Error("No declaration for the model vendor.");
  const { handling } = openai;
  return buildAdapterCatalog([
    ...adapterRegistry.filter(({ id }) => id !== "openai"),
    {
      ...openai,
      handling: {
        ...handling,
        retention: {
          ...handling.retention,
          zdr: { ...handling.retention.zdr, activeForUs: true },
        },
      },
    },
  ]);
}

/** TypeSafe's declaration as a deployment with a zero-retention agreement in writing sets it. */
function catalogWithAgreement() {
  const typesafe = adapterRegistry.find(({ id }) => id === "typesafe");
  if (!typesafe)
    throw new Error("No declaration for the quick-decision vendor.");
  const { handling } = typesafe;
  return buildAdapterCatalog([
    ...adapterRegistry.filter(({ id }) => id !== "typesafe"),
    {
      ...typesafe,
      handling: {
        ...handling,
        retention: {
          ...handling.retention,
          zdr: {
            ...handling.retention.zdr,
            activeForUs: true,
            contractRef: "The deployment's own agreement, by its reference",
          },
        },
        namedExceptions: [],
      },
    },
  ]);
}

const statementOf = (
  overrides?: Readonly<Record<string, JsonValue>>,
  extra?: Partial<PolicyWorld>
) => publicStatement(worldWith(overrides, extra));

/** Where a two-vendor chain can claim it, with the second vendor as given. */
const zeroRetention = (other: PolicyAdapter) =>
  publicStatement(
    testWorld(
      testPlane((input) => {
        const market = input.markets.us;
        if (!market) throw new Error("The test plane has no us market.");
        input.markets = {
          us: {
            ...market,
            retention: {
              mode: "zdr",
              messagesDays: 90,
              tracesDays: 35,
              infrastructureLogsDays: 180,
              auditMonths: [13, 24, 60],
            },
          },
        };
      }),
      [...testAdapters.filter(({ id }) => id !== other.id), other]
    )
  ).zeroRetentionMarkets;

/** Who a development server names, with this one on the chain of a market that is live. */
const namedOnADevelopmentServer = (other: PolicyAdapter) =>
  publicStatement(
    testWorld(
      testPlane(),
      [...testAdapters.filter(({ id }) => id !== other.id), other],
      { production: false }
    )
  ).vendors.map(({ adapter }) => adapter);

const vendorIds = (statement: ReturnType<typeof publicStatement>) =>
  statement.vendors.map((line) => line.adapter);

describe("who is named", () => {
  const statement = statementOf();

  it("names the vendors on the launch stack, from their declarations", () => {
    expect(vendorIds(statement)).toEqual(
      expect.arrayContaining([
        "openai",
        "telegram",
        "linq-imessage",
        "openai-transcribe",
        "brave",
        "openai-web-search",
      ])
    );
    const openai = statement.vendors.find((line) => line.adapter === "openai");
    expect(openai?.handling.vendor.legalEntity).toBe("OpenAI OpCo, LLC");
    expect(openai?.handling.subProcessors.lastReviewed).toBe("2026-11-04");
  });

  it("does not name an adapter that is not built", () => {
    for (const adapter of ["jina", "shop-pay", "ucp", "card-vault"]) {
      expect(vendorIds(statement)).not.toContain(adapter);
    }
  });

  it("does not name what only development uses", () => {
    for (const adapter of ["simulator", "local-fs", "console", "local-file"]) {
      expect(vendorIds(statement)).not.toContain(adapter);
      expect(statement.ownSystems.map((line) => line.adapter)).not.toContain(
        adapter
      );
    }
  });

  it("does not name what only an example stack lists", () => {
    for (const adapter of [
      "azure-openai-eu",
      "bedrock-anthropic-uk",
      // The eval stack lists it (ORA8), and the founders' `openrouter-fallback` at `internal`
      // (ORV11); the shipped file has no market at `internal`, so no running stack names it here.
      "openrouter",
    ]) {
      expect(vendorIds(statement)).not.toContain(adapter);
    }
  });

  it("keeps what this deployment runs itself apart from the sub-processors", () => {
    const own = statement.ownSystems.map((line) => line.adapter);
    expect(own).toContain("own-reader");
    expect(own).toContain("db");
    expect(vendorIds(statement)).not.toContain("own-reader");
    expect(
      statement.vendors.every(
        (line) =>
          line.handling.vendor.kind === "third-party" ||
          line.handling.vendor.hostedIn === "operator-account"
      )
    ).toBe(true);
  });

  it("lists what runs in an operator's account with a provider as a vendor, and says no vendor sees only the rest", () => {
    const hosted = ["otlp", "s3-object-lock", "s3-compatible"];
    const attestations = adapterRegistry
      .filter(({ id }) => hosted.includes(id))
      .flatMap(({ handling }) => handling.requiredAttestations)
      .map(({ id, check, expected }): [string, JsonValue] => [
        `attestations.${id}`,
        {
          checked: check,
          value: expected,
          by: "An operator",
          at: "2026-11-01",
        },
      ]);
    const attested = statementOf(Object.fromEntries(attestations));
    const named = new Set(vendorIds(attested));
    expect(hosted.filter((id) => !named.has(id))).toEqual([]);
    const own = new Set(attested.ownSystems.map((line) => line.adapter));
    expect(hosted.filter((id) => own.has(id))).toEqual([]);
    // An own system runs in this deployment or on its operator's own machines (`self`), never in
    // an account with a provider, which the record lists among vendors (LOC2).
    for (const line of attested.ownSystems) {
      expect(line.handling.vendor.kind).toBe("first-party");
      expect([undefined, "self"]).toContain(line.handling.vendor.hostedIn);
    }
    // Since `v0.27.0` the guard is OpenAI's, a vendor (LG1), and the local guard serves only behind
    // the one switch back (`LOCAL_HELPER_MODELS=1`, LL2), so the operator's own machine is shown
    // with that switch's chains (KR10).
    expect(named.has("openai-guard")).toBe(true);
    expect(own.has("qwen3guard-local")).toBe(false);
    const goneBack = statementOf({
      ...Object.fromEntries(attestations),
      ...Object.fromEntries(
        Object.entries(localHelperOverrides()).map(([path, chain]) => [
          path,
          [...chain],
        ])
      ),
    });
    const ownBack = new Set(goneBack.ownSystems.map((line) => line.adapter));
    expect(ownBack.has("qwen3guard-local")).toBe(true);
    expect(vendorIds(goneBack)).not.toContain("qwen3guard-local");
  });

  it("calls a market open only when what it cannot run without can serve", () => {
    const open = { "markets.us.status": "live" };
    const extra = { signoffs: everySignoff };
    expect(statementOf(open, extra).markets.live).toContain("us");
    expect(
      statementOf({ ...open, "adapters.openai.enabled": false }, extra).markets
        .live
    ).not.toContain("us");
    expect(
      statementOf(
        {
          ...open,
          "markets.us.channels.telegram.enabled": false,
          "markets.us.channels.imessage.enabled": false,
        },
        extra
      ).markets.live
    ).not.toContain("us");
  });

  // The Google section names a second vendor exactly where one reads mail and events (copy-public-3).
  // As shipped, TypeSafe has no zero-retention agreement on record, so a person's words reach it
  // only at `internal`, on the open-retention exception, and the page names it there alone. With an
  // agreement recorded on its declaration it reads at every status, and the page names it wherever
  // a market it serves stands open. It names nobody where the file alone opens nothing, where a
  // market's unsigned obligations hold it down, or where TypeSafe is off.
  it("names the quick-decision vendor that reads mail and events, wherever a market it serves stands open and policy lets it read (JE4)", () => {
    expect(statement.quickDecisionVendors).toEqual([]);
    const signed = { signoffs: everySignoff };
    const agreed = { ...signed, catalog: catalogWithAgreement() };
    expect(
      statementOf({ "markets.au.status": "internal" }, signed)
        .quickDecisionVendors
    ).toEqual(["TypeSafe"]);
    for (const status of ["beta", "live"] as const) {
      expect(
        statementOf({ "markets.au.status": status }, signed)
          .quickDecisionVendors,
        `au at ${status}, as shipped`
      ).toEqual([]);
    }
    for (const status of ["internal", "beta", "live"] as const) {
      const open = { "markets.au.status": status };
      expect(
        statementOf(open, agreed).quickDecisionVendors,
        `au at ${status}, with an agreement`
      ).toEqual(["TypeSafe"]);
      expect(
        statementOf({ ...open, "adapters.typesafe.enabled": false }, agreed)
          .quickDecisionVendors,
        `au at ${status}, TypeSafe off`
      ).toEqual([]);
    }
    // Set to beta with nothing signed, it stands at its waitlist and serves nobody there.
    expect(
      statementOf({ "markets.au.status": "beta" }, { catalog: agreed.catalog })
        .quickDecisionVendors
    ).toEqual([]);
  });

  it("does not name a vendor refused by a kill, a missing key or a lapsed attestation", () => {
    expect(
      vendorIds(statementOf({ "adapters.brave.enabled": false }))
    ).not.toContain("brave");
    const noKey = statementOf(
      {},
      {
        envFor: (adapter) => (adapter.id === "brave" ? {} : allKeys(adapter)),
      }
    );
    expect(vendorIds(noKey)).not.toContain("brave");
    const lapsed = statementOf({}, { now: Date.parse("2027-06-01T00:00:00Z") });
    expect(vendorIds(lapsed)).not.toContain("openai");
  });

  it("says who is ready and who is running, as a market really opens", () => {
    expect(statement.vendors.every((line) => line.state === "ready")).toBe(
      true
    );
    const open = statementOf({ "markets.us.status": "internal" });
    const openai = open.vendors.find((line) => line.adapter === "openai");
    expect(openai).toMatchObject({ state: "running", markets: ["us"] });
    expect(open.markets.internal).toBe(1);
    expect(open.markets.live).toEqual([]);
  });

  it("has an open market that refuses a vendor stop calling it running", () => {
    const open = statementOf({
      "markets.us.status": "internal",
      "markets.us.adapters.brave.enabled": false,
    });
    const brave = open.vendors.find((line) => line.adapter === "brave");
    expect(brave?.markets ?? []).not.toContain("us");
  });

  it("says which app a messaging vendor carries, and only for one", () => {
    const channelsOf = (adapter: string) =>
      statement.vendors.find((line) => line.adapter === adapter)?.channels;
    expect(channelsOf("linq-imessage")).toEqual(["iMessage"]);
    expect(channelsOf("telegram")).toEqual(["Telegram"]);
    expect(channelsOf("openai")).toEqual([]);
  });

  it("carries what a person checked, and when", () => {
    const openai = statement.vendors.find((line) => line.adapter === "openai");
    expect(openai?.checks).toEqual([
      expect.objectContaining({ expected: "Disabled", at: "2026-11-04" }),
    ]);
  });
});

describe("what is never claimed", () => {
  const statement = statementOf();

  it("claims no zero retention where nothing supports it", () => {
    expect(statement.zeroRetentionMarkets).toEqual([]);
  });

  it("does not take a market's word for zero retention", () => {
    const asked = statementOf({ "markets.us.retention.mode": "zdr" });
    expect(asked.zeroRetentionMarkets).toEqual([]);
  });

  it("claims it only where the market asks, every model vendor has it active, and any sign-off holds", () => {
    const active = catalogWithRetentionActive();
    expect(
      statementOf({ "markets.us.retention.mode": "zdr" }, { catalog: active })
        .zeroRetentionMarkets
    ).toEqual(["us"]);
    // India's law needs a sign-off too, and with none there is no claim.
    expect(
      statementOf({ "markets.in.retention.mode": "zdr" }, { catalog: active })
        .zeroRetentionMarkets
    ).toEqual([]);
    expect(
      statementOf(
        { "markets.in.retention.mode": "zdr" },
        {
          catalog: active,
          signoffs: [
            {
              obligation: "in-dpdp/one-year-retention-floor",
              by: "Counsel",
              evidence: "https://example.com/memo",
              expiresOn: "2099-01-01",
            },
          ],
        }
      ).zeroRetentionMarkets
    ).toEqual(["in"]);
  });

  it("states each vendor's own location, and adds none of its own", () => {
    const telegram = statement.vendors.find(
      (line) => line.adapter === "telegram"
    );
    expect(telegram?.handling.processing.geo).toBe("UNKNOWN");
    expect(telegram?.handling.atRest.geo).toBe("UNKNOWN");
    const openai = statement.vendors.find((line) => line.adapter === "openai");
    expect(openai?.handling.processing).toMatchObject({
      geo: "GLOBAL",
      enforcement: "none",
    });
    expect(statement.cell).toEqual({
      id: "us-1",
      atRest: "US",
      metadata: "US",
    });
  });

  it("names where the sealed backups are also kept, from the cell's own line (RBB3)", () => {
    const backups = [{ id: "sftp", atRest: "country:AU" }];
    const withBackups = statementOf({
      cell: { id: "us-1", atRest: "US", metadata: "US", backups },
    });
    expect(withBackups.cell).toEqual({
      id: "us-1",
      atRest: "US",
      metadata: "US",
      backups,
    });
    expect(statement.cell.backups).toBeUndefined();
  });

  it("lists the companies under the cell by role, from the cell's own line (LND12)", () => {
    const stated = statementOf({
      cell: {
        id: "au-1",
        atRest: "AU",
        metadata: "AU",
        infrastructure: ["host", "edge"],
      },
    });
    expect(stated.cell.infrastructure).toEqual(["host", "edge"]);
    // A deployment that states none lists none, and is never said to have none.
    expect(statement.cell.infrastructure).toBeUndefined();
    // A role the record has no words for is refused, never listed.
    const refused = buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [
        {
          source: "env",
          entries: [
            {
              path: "cell",
              value: {
                id: "au-1",
                atRest: "AU",
                metadata: "AU",
                infrastructure: ["cdn"],
              },
            },
          ],
        },
      ],
    });
    expect(refused.rejected).toHaveLength(1);
  });

  it("states what is not known as not known", () => {
    const linq = statement.vendors.find(
      (line) => line.adapter === "linq-imessage"
    );
    expect(linq?.handling.training.usesContentByDefault).toBe("unknown");
    expect(linq?.handling.retention.defaultContentDays).toBe("unknown");
    expect(linq?.handling.dpa.signed).toBe(false);
  });
});

describe("the schedule", () => {
  it("follows the config for a place that says nothing of its own", () => {
    const { schedule } = statementOf().retention;
    expect(schedule.find((row) => row.class === "messages")?.kept).toBe(
      "90 days"
    );
    // At least these, as a class can be added and nothing here has to know about it.
    expect(schedule.map((row) => row.class)).toEqual(
      expect.arrayContaining([
        "messages",
        "session_runs",
        "memory",
        "attachments",
        "traces",
        "infrastructure_logs",
        "audit",
        "consent",
        "cost",
        "rights_requests",
        "backups",
        "decline_records",
        "waitlist",
        "metrics",
      ])
    );
  });

  it("shows only what differs, and India's floor with its reason", () => {
    const { differences } = statementOf().retention;
    const india = differences.find(({ market }) => market === "in");
    const messages = india?.rows.find((row) => row.class === "messages");
    expect(messages?.floors[0]).toMatchObject({
      days: 365,
      from: "2027-05-13",
    });
    // Nothing is said about a place that has nothing of its own.
    expect(differences.find(({ market }) => market === "pe")).toBeUndefined();
  });

  it("moves when a market's period moves", () => {
    const changed = statementOf({
      "markets.us.retention.messagesDays": 30,
    }).retention.differences.find(({ market }) => market === "us");
    expect(changed?.rows.find((row) => row.class === "messages")?.kept).toBe(
      "30 days"
    );
  });

  it("does not say a job enforces what nothing in this application does", () => {
    const { schedule } = statementOf().retention;
    for (const name of ["infrastructure_logs", "backups"]) {
      expect(schedule.find((row) => row.class === name)?.enforcedBy).toBe(
        "host"
      );
    }
  });

  it("says a job enforces only what a job here really deletes", () => {
    const { schedule } = statementOf().retention;
    const sweep = readFileSync("agent/lib/messaging/sweep.ts", "utf8");
    const retention = readFileSync("db/services/audit/retention.ts", "utf8");
    // What this module adds to the schedule, each with the code that makes it true.
    expect(schedule.find((row) => row.class === "waitlist")?.enforcedBy).toBe(
      "purge_job"
    );
    expect(sweep).toContain("purgeWaitlist(");
    expect(
      schedule.find((row) => row.class === "decline_records")?.enforcedBy
    ).toBe("purge_job");
    expect(sweep).toContain("purgeExpiredDeclines(");
    expect(schedule.find((row) => row.class === "metrics")?.enforcedBy).toBe(
      "purge_job"
    );
    expect(retention).toContain("telemetryPoints");
  });
});

describe("the words", () => {
  it("come from the config, with the product's name", () => {
    const { disclosure, productName } = statementOf();
    expect(productName).toBe(controlPlane.product.name);
    expect(disclosure.first).toContain(controlPlane.product.name);
    expect(disclosure.first).not.toContain("{{name}}");
    expect(disclosure.reminderAfterHours).toBe(3);
  });

  it("move when the config's words move", () => {
    expect(
      statementOf({ "copy.notice.daily": "Still an AI." }).disclosure.daily
    ).toBe("Still an AI.");
  });

  it("publish the crisis protocol, and each market's own line", () => {
    const { crisis } = statementOf();
    expect(crisis.heading).toContain(controlPlane.product.name);
    expect(crisis.body.length).toBeGreaterThan(0);
    const line988 = crisis.lines.find((line) => line.resource === "988");
    expect(line988?.markets).toContain("us");
    expect(line988?.markets).toContain("ca");
    expect(crisis.marketsWithNoLine).toBeGreaterThan(0);
    const moved = statementOf({
      "markets.pe.safety.crisisResource": "A line for a test",
    });
    expect(moved.crisis.lines).toContainEqual({
      resource: "A line for a test",
      markets: ["pe"],
    });
  });

  it("say where a market words its notices its own way", () => {
    expect(statementOf().disclosure.ownWording).not.toContain("us");
    expect(
      statementOf({ "markets.us.notices.daily": "Hello, an AI here." })
        .disclosure.ownWording
    ).toContain("us");
  });

  it("require no training only while every place that can open does", () => {
    expect(statementOf().noTrainingRequiredEverywhere).toBe(true);
    expect(
      statementOf({ "markets.pe.dataPolicy.requireNoTraining": false })
        .noTrainingRequiredEverywhere
    ).toBe(false);
  });

  // The EQ round's gate 3: the page says where each message is read for how to reply and where a
  // follow-up may go, only where a market serving people has it on (decision EQ73).
  it("say where the read and follow-ups run, and nowhere a market is not serving", () => {
    const open = { "markets.us.status": "live" };
    const extra = { signoffs: everySignoff };
    expect(statementOf(open, extra).replies).toEqual({
      readFor: [],
      followUps: [],
    });
    expect(
      statementOf(
        {
          ...open,
          "markets.us.features.eqModes": true,
          "markets.us.features.momentFollowUps": true,
        },
        extra
      ).replies
    ).toEqual({ readFor: ["us"], followUps: ["us"] });
    // Switched on where the market does not serve the public yet, it is not said to run.
    expect(
      statementOf({ "markets.us.features.eqModes": true }).replies.readFor
    ).toEqual([]);
  });
});

describe("where it stands", () => {
  it("counts by what the gate goes by, and a market held down is not open", () => {
    const statement = statementOf({ "markets.us.status": "live" });
    // The ladder holds it down, and the page says what really happens.
    expect(statement.markets.live).toEqual([]);
    expect(statement.markets.waitlist).toBeGreaterThan(100);
    // The EU is one market of 39 codes, so this counts markets and not countries.
    expect(statement.markets.closed).toBeGreaterThan(10);
  });

  it("counts real markets, and no table a country only inherits from", () => {
    const real = Object.entries(controlPlane.markets).filter(
      ([id, market]) => !id.startsWith("__") && !market.devOnly
    );
    const withStatus = (...statuses: readonly string[]) =>
      real.filter(([, market]) => statuses.includes(market.status)).length;
    const { markets } = statementOf();
    expect(markets.waitlist).toBe(withStatus("waitlist"));
    expect(markets.closed).toBe(withStatus("off", "hold", "deny"));
    expect(markets.waitlist + markets.closed).toBe(real.length);
  });

  it("leaves out the dev market and the tables a country inherits from", () => {
    const statement = statementOf();
    const everything = JSON.stringify(statement.markets);
    expect(everything).not.toContain("dev");
    expect(everything).not.toContain("__");
  });
});

describe("on a small plane, where each thing can be told apart", () => {
  const vendor = testAdapter("search-a", "search");
  const worldOf = (status: "waitlist" | "hold" | "deny" | "off" | "internal") =>
    testWorld(
      testPlane((input) => {
        const market = input.markets.us;
        if (!market) throw new Error("The test plane has no us market.");
        input.markets = {
          us: { ...market, status, holds: [] },
        };
      }),
      [...testAdapters.filter(({ id }) => id !== vendor.id), vendor]
    );
  const named = (status: Parameters<typeof worldOf>[0]) =>
    publicStatement(worldOf(status))
      .vendors.map((line) => `${line.adapter} ${line.state}`)
      .filter((line) => line.startsWith("search-a"));

  it("does not name one that is only for development, or not built, though a live market lists it", () => {
    expect(namedOnADevelopmentServer(vendor)).toContain(vendor.id);
    expect(
      namedOnADevelopmentServer(
        testAdapter(vendor.id, "search", {}, { devOnly: true })
      )
    ).not.toContain(vendor.id);
    expect(
      namedOnADevelopmentServer(
        testAdapter(vendor.id, "search", {}, { status: "planned" })
      )
    ).not.toContain(vendor.id);
  });

  it("does not name a vendor only a closed market lists", () => {
    expect(named("hold")).toEqual([]);
    expect(named("deny")).toEqual([]);
    expect(named("off")).toEqual([]);
  });

  it("calls a vendor ready while its market is not open, and running once it is", () => {
    expect(named("waitlist")).toEqual(["search-a ready"]);
    expect(named("internal")).toEqual(["search-a running"]);
  });

  it("claims no zero retention while one vendor on the chain does not have it", () => {
    expect(zeroRetention(testAdapter("llm-b", "llm"))).toEqual(["us"]);
    expect(
      zeroRetention(
        testAdapter("llm-b", "llm", {
          retention: {
            defaultContentDays: 30,
            zdr: { available: true, activeForUs: false, carveOuts: [] },
            metadataDays: 0,
          },
        })
      )
    ).toEqual([]);
  });

  it("counts markets by what they stand at, and no table as a market", () => {
    expect(publicStatement(worldOf("waitlist")).markets).toMatchObject({
      waitlist: 1,
      closed: 0,
      internal: 0,
    });
    expect(publicStatement(worldOf("hold")).markets).toMatchObject({
      waitlist: 0,
      closed: 1,
    });
  });
});

describe("crossing to the web app", () => {
  // The server's own cell carries a setting for the server's own use (`placesAtInternal`, CBA9,
  // which deploy/au-host/derive.ts states). The web app reads the statement strictly, so while
  // the whole cell was copied into it, /trust answered an error on the server and nowhere else
  // (from v0.33.34 until the live fault of 2026-12-11).
  it("says the cell's public facts alone, whatever else the deployment's cell carries", () => {
    const { cell } = statementOf();
    const onTheServer = statementOf({ "cell.placesAtInternal": true });
    expect(onTheServer.cell).toEqual(cell);
    expect(
      publicStatementSchema.parse(JSON.parse(JSON.stringify(onTheServer))).cell
    ).toEqual(cell);
  });

  it("survives being sent as JSON, whole", () => {
    const statement = statementOf();
    expect(
      publicStatementSchema.parse(JSON.parse(JSON.stringify(statement)))
    ).toEqual(publicStatementSchema.parse(statement));
    const records = adapterRecords(worldWith());
    expect(
      adapterRecordsSchema.parse(JSON.parse(JSON.stringify(records)))
    ).toEqual(adapterRecordsSchema.parse(records));
  });

  it("gives an operator each adapter's state, with names and never values", () => {
    const { adapters } = adapterRecords(
      worldWith(
        { "adapters.brave.enabled": false },
        {
          envFor: (adapter) =>
            adapter.id === "telegram"
              ? { TELEGRAM_BOT_TOKEN: "a-secret-value" }
              : allKeys(adapter),
        }
      )
    );
    expect(adapters.find(({ id }) => id === "brave")?.killed).toBe(true);
    const telegram = adapters.find(({ id }) => id === "telegram");
    expect(telegram).toMatchObject({
      available: false,
      missingEnv: ["TELEGRAM_WEBHOOK_SECRET_TOKEN"],
    });
    expect(JSON.stringify(adapters)).not.toContain("a-secret-value");
    const shopPay = adapters.find(({ id }) => id === "shop-pay");
    expect(shopPay).toMatchObject({ status: "planned", available: false });
    expect(adapters).toHaveLength(adapterRegistry.length);
  });
});

describe("what our audio vendor keeps (the sound round, SNA5)", () => {
  /** The place that says nothing of its own, by its key in the file. */
  const defaultMarket = "__default__";
  /** The real file, with the place that says nothing of its own making audio as given. */
  function scheduleWith(features: Readonly<Record<string, boolean>>) {
    const base = ownEntry(controlPlane.markets, defaultMarket);
    if (!base) throw new Error("No default market.");
    const plane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        [defaultMarket]: {
          ...base,
          features: { ...base.features, ...features },
        },
      },
    };
    const statement = statementOf(undefined, { plane });
    // It still validates, row and all, as the page reads it.
    expect(publicStatementSchema.safeParse(statement).success).toBe(true);
    return statement.retention.schedule;
  }

  it("says sound effects and music are cleared by hand, where sound is made", () => {
    const row = scheduleWith({ soundMaking: true }).find(
      ({ class: name }) => name === "made_audio_at_vendor"
    );
    expect(row).toMatchObject({
      enforcedBy: "by_hand",
      onErasure: "kept_to_its_end",
    });
    expect(row?.kept).toContain("until we clear them by hand");
    expect(row?.kept).toContain("names no one");
  });

  it("is there for narration or cleaning alone too, and absent with all three off", () => {
    for (const feature of ["narration", "audioCleanup"]) {
      expect(
        scheduleWith({ [feature]: true }).map(({ class: name }) => name)
      ).toContain("made_audio_at_vendor");
    }
    expect(
      scheduleWith({
        narration: false,
        soundMaking: false,
        audioCleanup: false,
      }).map(({ class: name }) => name)
    ).not.toContain("made_audio_at_vendor");
  });
});

// OLK7: our Outlook adapters through the connection service's relay add no line of their own:
// what they carry is the connection service's, said on its apps line, in its approved words.
describe("Outlook through the connection service", () => {
  it("is the apps line's, at internal, with no vendor line for either relay adapter", () => {
    const statement = statementOf({ "markets.us.status": "internal" });
    const adapters = statement.vendors.map((line) => line.adapter);
    expect(adapters).not.toContain("outlook-mail-relay");
    expect(adapters).not.toContain("outlook-calendar-relay");
    expect(adapters).toContain("composio");
  });
});

/** Every market a vendor line names. */
const namedMarkets = (statement: ReturnType<typeof publicStatement>) =>
  new Set(statement.vendors.flatMap((line) => line.markets));

describe("the closed beta's market of places alone on /trust (CBA1)", () => {
  it("moves one count from waitlist to internal, and names its own id and no country or person", () => {
    const before = statementOf();
    const after = statementOf({ "markets.closed-beta.status": "internal" });
    expect(after.markets.internal).toBe(before.markets.internal + 1);
    expect(after.markets.waitlist).toBe(before.markets.waitlist - 1);
    expect(after.markets.live).toEqual(before.markets.live);
    expect(after.markets.beta).toEqual(before.markets.beta);
    // It names no crisis line, and was counted among those with none already.
    expect(after.crisis.marketsWithNoLine).toBe(
      before.crisis.marketsWithNoLine
    );
    // A vendor line names the markets it runs in, as it names au or et at internal: the one new
    // name is the market's own, which is no country, and no country it seats from is named.
    const added = [...namedMarkets(after)].filter(
      (id) => !namedMarkets(before).has(id)
    );
    expect(added).toEqual(["closed-beta"]);
    expect(JSON.stringify(after)).not.toContain('"gh"');
  });
});
