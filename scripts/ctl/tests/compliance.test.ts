/**
 * `pnpm ctl compliance`, `signoff`, `incident` and `rollout`, on the real config and a real
 * schema. Nothing here sends anything, and a test below would fail if it tried to.
 */
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { regimeTable } from "@config/regimes";
import { auditEvents } from "@db/schema/audit";
import { complianceIncidents, complianceSignoffs } from "@db/schema/compliance";
import { openVendorAccountIncident } from "@db/services/compliance";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { readAuditKeyring } from "@db/services/audit/keys";
import { signedSignoffRow } from "@db/services/compliance";
import { listControlPlaneAudit } from "@db/services/control-plane";
import { trapReader } from "@core/control-plane/attack-evals";
import { everySignoff } from "@tests/helpers/compliance";
import { runCtl } from "../commands";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");

const nothingGoesOut = vi.fn<typeof fetch>(() =>
  Promise.reject(new Error("Nothing here sends anything."))
);

interface Options {
  readonly env?: Readonly<Record<string, string>>;
  readonly withoutDatabase?: boolean;
  readonly at?: number;
}

/** What a production operator's shell holds. A sign-off is refused, and counts for nothing, without. */
const ledgerKeys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);

/** As if counsel had signed every obligation there is, for a test about something else. */
async function signEverything() {
  const { keyring } = readAuditKeyring((name) => ledgerKeys.get(name), true);
  if (!keyring) throw new Error("No keyring from those keys.");
  await database.insert(complianceSignoffs).values(
    everySignoff.map((entry) =>
      signedSignoffRow(keyring, {
        obligation: entry.obligation,
        signedBy: entry.by,
        evidence: entry.evidence,
        expiresOn: entry.expiresOn,
        recordedBy: "test-operator",
      })
    )
  );
}

async function runCommand(args: readonly string[], options: Options = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => options.env?.[name] ?? ledgerKeys.get(name),
    production: true,
    actor: "test-operator",
    database: options.withoutDatabase ? undefined : database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => options.at ?? now,
    fetch: nothingGoesOut,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(complianceSignoffs);
  await database.delete(complianceIncidents);
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
  nothingGoesOut.mockClear();
});

afterAll(async () => {
  await client.close();
});

const reportSchema = z.looseObject({
  market: z.string(),
  status: z.string(),
  standing: z.string(),
  allows: z.object({ beta: z.boolean(), live: z.boolean() }),
  blocks: z.object({
    betaAndLive: z.array(z.string()),
    live: z.array(z.string()),
    later: z.array(z.string()),
  }),
  obligations: z.array(
    z.looseObject({
      key: z.string(),
      standing: z.string(),
      source: z.string(),
      evidence: z.string(),
      retrieved: z.string(),
      reviewBy: z.string(),
    })
  ),
  signoffs: z.array(z.looseObject({ obligation: z.string() })),
  attestations: z.array(
    z.looseObject({
      id: z.string(),
      due: z.string().nullable(),
      problem: z.string().nullable(),
    })
  ),
  note: z.string(),
});

async function reportFor(market: string, options: Options = {}) {
  const result = await runCommand(
    ["compliance", "--market", market, "--json"],
    options
  );
  return reportSchema.parse(JSON.parse(result.out));
}

const signoff = (obligation: string, expires = "2027-06-01") => [
  "signoff",
  "--obligation",
  obligation,
  "--by",
  "Jane Counsel, LLP",
  "--evidence",
  "https://example.com/opinion",
  "--expires",
  expires,
];

describe("a row nobody signed", () => {
  it("opens nothing, however many of them there are", async () => {
    // Exactly what someone did with a plain INSERT, which read as "can be live today: yes".
    await database.insert(complianceSignoffs).values(
      everySignoff.map((entry) => ({
        obligation: entry.obligation,
        signedBy: entry.by,
        evidence: "https://example.com/forged",
        expiresOn: entry.expiresOn,
        recordedBy: "someone-with-sql",
      }))
    );
    const report = await reportFor("us");
    expect(report.allows.live).toBe(false);
    expect(report.blocks.betaAndLive.length).toBeGreaterThan(0);
    const asked = await runCommand([
      "compliance",
      "--market",
      "us",
      "--for",
      "live",
    ]);
    expect(asked.code).toBe(1);
  });

  it("a real one counts, under the key that signed it, and only that key", async () => {
    await signEverything();
    expect((await reportFor("us")).allows.live).toBe(true);
    const otherKeys = {
      AUDIT_SIGNING_KEY: Buffer.alloc(32, 9).toString("base64"),
    };
    expect((await reportFor("us", { env: otherKeys })).allows.live).toBe(false);
  });
});

describe("what the report says it knows", () => {
  it("says automated means a test passed in CI, and not a live check", async () => {
    const printed = await runCommand(["compliance", "--market", "us"]);
    expect(printed.out).toContain("not a live check");
    const report = await runCommand(["compliance", "--market", "us", "--json"]);
    expect(report.out).toContain("not a live check");
  });
});

describe("pnpm ctl compliance", () => {
  it("prints every obligation of the market, with its status, evidence and source", async () => {
    const result = await runCommand(["compliance", "--market", "in"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("market in: set to waitlist");
    expect(result.out).toContain("not legal advice");
    expect(result.out).toContain(
      "in-cert-in/point-of-contact [representative]"
    );
    expect(result.out).toContain("BLOCKS beta and live");
    expect(result.out).toContain("cert-in.org.in");
    expect(result.out).toContain("read 2026-11-04");
    expect(result.out).toContain("review by 2027-02-02");
    const market = controlPlane.markets.in;
    const expected = regimeTable
      .filter((regime) => market?.regimes.includes(regime.id))
      .flatMap((regime) => regime.obligations);
    expect((await reportFor("in")).obligations).toHaveLength(expected.length);
  });

  it("says what blocks which status", async () => {
    const report = await reportFor("in");
    expect(report.allows).toEqual({ beta: false, live: false });
    expect(report.blocks.betaAndLive).toEqual(
      expect.arrayContaining([
        "in-cert-in/point-of-contact",
        "in-cert-in/incident-report-6-hours",
        "in-cert-in/ntp-time-sync",
        "in-cert-in/ict-logs-180-days",
      ])
    );
    // DPDP's main duties start on 2027-05-13, past the 30 days.
    expect(report.blocks.later).toEqual(
      expect.arrayContaining(["in-dpdp/consent-and-withdrawal"])
    );
    expect(report.blocks.betaAndLive).not.toContain(
      "in-dpdp/consent-and-withdrawal"
    );
  });

  it("moves an obligation into what blocks live once its date is within 30 days", async () => {
    const report = await reportFor("in", {
      at: Date.parse("2027-04-20T12:00:00Z"),
    });
    expect(report.blocks.live).toContain("in-dpdp/consent-and-withdrawal");
    expect(report.blocks.betaAndLive).not.toContain(
      "in-dpdp/consent-and-withdrawal"
    );
  });

  it("shows a proposed text, and says it binds nobody", async () => {
    const report = await reportFor("sa");
    expect(
      report.obligations.find(
        (line) => line.key === "sa-pdpl-draft-2026/breach-no-threshold"
      )
    ).toMatchObject({ standing: "proposed" });
  });

  it("says what a named control does, and where a control stops short", async () => {
    const report = await reportFor("uk");
    expect(
      report.obligations.find((line) => line.key === "uk-gdpr-dpa/art33-breach")
    ).toMatchObject({ standing: "met", evidence: "Control incident.clocks." });
    const us = await reportFor("us");
    expect(
      us.obligations.find(
        (line) => line.key === "us-tcpa/revocation-any-reasonable-means"
      )?.evidence
    ).toContain("whole messages only");
  });

  it("says plainly that a sign-off cannot open a place nobody has reviewed", async () => {
    const result = await runCommand(["compliance", "--market", "pe"]);
    expect(result.out).toContain("cannot leave waitlist");
    expect(result.out).toContain("A sign-off cannot do it");
  });

  it("names the holds, and the status they stop", async () => {
    const result = await runCommand(["compliance", "--market", "uz"]);
    expect(result.out).toContain("stays off a US deployment");
    const report = await reportFor("sa");
    expect(report.allows).toEqual({ beta: false, live: false });
  });

  it("takes a country code for the market it belongs to", async () => {
    expect((await reportFor("de")).market).toBe("eu");
    expect((await reportFor("JP")).market).toBe("jp");
    expect((await reportFor("us-ny")).market).toBe("us-ny");
    expect((await reportFor("XK")).market).toBe("xk");
  });

  it("refuses a market that is not one", async () => {
    const result = await runCommand(["compliance", "--market", "atlantis"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('Unknown market "atlantis"');
    expect((await runCommand(["compliance"])).code).toBe(2);
  });

  it("exits non-zero when asked about a status that is blocked", async () => {
    expect(
      (await runCommand(["compliance", "--market", "us", "--for", "beta"])).code
    ).toBe(1);
    expect(
      (await runCommand(["compliance", "--market", "us", "--for", "gamma"]))
        .code
    ).toBe(2);
  });

  it("exits non-zero when a market is set above what it is allowed", async () => {
    const result = await runCommand(["compliance", "--market", "us"], {
      env: { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"beta"}' },
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain("set to beta, standing at waitlist");
  });

  it("shows the attestation the market rests on, and when it is due", async () => {
    const report = await reportFor("us");
    expect(
      report.attestations.find(
        (attestation) => attestation.id === "openai-org-data-sharing"
      )
    ).toMatchObject({ due: "2027-02-02", problem: null });
    const lapsed = await reportFor("us", {
      at: Date.parse("2027-02-03T12:00:00Z"),
    });
    expect(
      lapsed.attestations.find(
        (attestation) => attestation.id === "openai-org-data-sharing"
      )?.problem
    ).toBe("policy.attestation_expired");
  });

  it("works with no database, and says nothing is signed", async () => {
    const result = await runCommand(["compliance", "--market", "in"], {
      withoutDatabase: true,
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain("sign-offs: none");
  });
});

describe("pnpm ctl signoff", () => {
  const key = "in-cert-in/point-of-contact";

  it.each(["not a url at all", "memo.pdf", "ftp://example.com/memo"])(
    "refuses evidence that is not a link: %s",
    async (evidence) => {
      const result = await runCommand([
        "signoff",
        "--obligation",
        key,
        "--by",
        "A",
        "--evidence",
        evidence,
        "--expires",
        "2027-06-01",
      ]);
      expect(result.code).not.toBe(0);
      expect(result.err).toContain("--evidence");
      expect(await database.select().from(complianceSignoffs)).toEqual([]);
    }
  );

  it("is refused with no key to sign it, and nothing is recorded", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCtl(signoff(key), {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: true,
      actor: "test-operator",
      database,
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      now: () => now,
      fetch: nothingGoesOut,
    });
    expect(code).not.toBe(0);
    expect(err.join("\n")).toContain("AUDIT_SIGNING_KEY");
    expect(await database.select().from(complianceSignoffs)).toEqual([]);
  });

  it("records who, the evidence and when it ends, with an audit row", async () => {
    const result = await runCommand([...signoff(key), "--reason", "Filed"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "signed off by Jane Counsel, LLP until 2027-06-01"
    );
    const [row] = await database.select().from(complianceSignoffs);
    expect(row).toMatchObject({
      obligation: key,
      signedBy: "Jane Counsel, LLP",
      evidence: "https://example.com/opinion",
      expiresOn: "2027-06-01",
      recordedBy: "test-operator",
      revokedAt: null,
    });
    const [audit] = await listControlPlaneAudit(database);
    expect(audit).toMatchObject({
      actor: "test-operator",
      action: "signoff",
      path: `signoffs.${key}`,
      reason: "Filed",
      newValue: {
        by: "Jane Counsel, LLP",
        evidence: "https://example.com/opinion",
        expiresOn: "2027-06-01",
      },
    });
  });

  it("moves the obligation, and shows the sign-off", async () => {
    await runCommand(signoff(key));
    const report = await reportFor("in");
    expect(report.blocks.betaAndLive).not.toContain(key);
    const line = report.obligations.find((entry) => entry.key === key);
    expect(line?.standing).toBe("met");
    expect(line?.evidence).toContain("Jane Counsel, LLP");
    expect(report.signoffs).toMatchObject([{ obligation: key, inForce: true }]);
  });

  it("stops counting the day after it ends, and says so", async () => {
    await runCommand(signoff(key, "2026-12-01"));
    const later = { at: Date.parse("2026-12-02T12:00:00Z") };
    const report = await reportFor("in", later);
    expect(report.blocks.betaAndLive).toContain(key);
    expect(report.signoffs).toMatchObject([{ inForce: false }]);
    const printed = await runCommand(["compliance", "--market", "in"], later);
    expect(printed.out).toContain("EXPIRED on 2026-12-01");
  });

  it.each([
    [
      "no obligation",
      ["signoff", "--by", "A", "--evidence", "B", "--expires", "2027-01-01"],
    ],
    [
      "no signer",
      [
        "signoff",
        "--obligation",
        key,
        "--evidence",
        "B",
        "--expires",
        "2027-01-01",
      ],
    ],
    [
      "no evidence",
      ["signoff", "--obligation", key, "--by", "A", "--expires", "2027-01-01"],
    ],
    [
      "no end",
      ["signoff", "--obligation", key, "--by", "A", "--evidence", "B"],
    ],
    [
      "a date that is no date",
      [
        "signoff",
        "--obligation",
        key,
        "--by",
        "A",
        "--evidence",
        "B",
        "--expires",
        "soon",
      ],
    ],
    [
      "a date that does not exist",
      [
        "signoff",
        "--obligation",
        key,
        "--by",
        "A",
        "--evidence",
        "B",
        "--expires",
        "2027-02-31",
      ],
    ],
    [
      "an obligation that is not one",
      [
        "signoff",
        "--obligation",
        "in-cert-in/made-up",
        "--by",
        "A",
        "--evidence",
        "B",
        "--expires",
        "2027-01-01",
      ],
    ],
  ])("refuses %s", async (_what, args) => {
    const result = await runCommand(args);
    expect(result.code).toBe(2);
    expect(await database.select().from(complianceSignoffs)).toEqual([]);
    expect(await listControlPlaneAudit(database)).toEqual([]);
  });

  it("refuses one that has already ended, or runs for more than a year", async () => {
    expect((await runCommand(signoff(key, "2026-11-10"))).code).toBe(1);
    expect((await runCommand(signoff(key, "2027-11-30"))).code).toBe(1);
    expect(await database.select().from(complianceSignoffs)).toEqual([]);
  });

  it("cannot stand in for reviewing a market's law", async () => {
    const result = await runCommand(
      signoff("local-law-unreviewed/local-counsel-review")
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain("cannot be signed off");
    expect(await database.select().from(complianceSignoffs)).toEqual([]);
  });

  it("says what to do with no database", async () => {
    const result = await runCommand(signoff(key), { withoutDatabase: true });
    expect(result.code).toBe(1);
    expect(result.err).toContain("Set DATABASE_URL");
  });

  it("can be withdrawn, with a reason, and stays on record", async () => {
    await runCommand(signoff(key));
    expect(
      (await runCommand(["signoff", "--obligation", key, "--revoke"])).code
    ).toBe(2);
    const result = await runCommand([
      "signoff",
      "--obligation",
      key,
      "--revoke",
      "--reason",
      "Sent in error",
    ]);
    expect(result.code).toBe(0);
    expect((await reportFor("in")).blocks.betaAndLive).toContain(key);
    const [row] = await database.select().from(complianceSignoffs);
    expect(row).toMatchObject({
      revokedBy: "test-operator",
      revokedReason: "Sent in error",
    });
    expect(await listControlPlaneAudit(database)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "signoff_revoked",
          path: `signoffs.${key}`,
        }),
      ])
    );
    const again = await runCommand([
      "signoff",
      "--obligation",
      key,
      "--revoke",
      "--reason",
      "Twice",
    ]);
    expect(again.code).toBe(1);
  });
});

describe("the ledger", () => {
  const key = "in-cert-in/point-of-contact";
  const everyRow = () =>
    database
      .select({
        type: auditEvents.type,
        rule: auditEvents.rule,
        decision: auditEvents.decision,
        market: auditEvents.market,
        reasonCode: auditEvents.reasonCode,
        itemCount: auditEvents.itemCount,
      })
      .from(auditEvents)
      .orderBy(asc(auditEvents.chainId), asc(auditEvents.seq));

  /** It is append-only, so a test can only read what came after it started. */
  async function rowsFromNow() {
    const before = (await everyRow()).length;
    return async () => (await everyRow()).slice(before);
  }

  it("has each sign-off, and each one withdrawn", async () => {
    const rows = await rowsFromNow();
    await runCommand(signoff(key));
    expect(await rows()).toMatchObject([
      {
        type: "signoff.recorded",
        rule: "in-cert-in:point-of-contact",
        decision: "until:2027-06-01",
      },
    ]);
    await runCommand([
      "signoff",
      "--obligation",
      key,
      "--revoke",
      "--reason",
      "In error",
    ]);
    expect((await rows()).map((row) => row.type)).toEqual([
      "signoff.recorded",
      "signoff.expired",
    ]);
    expect((await rows())[1]).toMatchObject({
      rule: "in-cert-in:point-of-contact",
      reasonCode: "withdrawn",
    });
  });

  it("has nothing for a sign-off that was refused", async () => {
    const rows = await rowsFromNow();
    await runCommand(signoff(key, "2020-01-01"));
    await runCommand(signoff("local-law-unreviewed/local-counsel-review"));
    expect(await rows()).toEqual([]);
  });

  it("a vendor's account failing runs no regime's clock, and the doctor says so until it is closed", async () => {
    const id = await openVendorAccountIncident(database, {
      adapter: "openai",
      market: "us",
      noticedAt: new Date(now),
    });
    expect(id).toBeDefined();
    // One open per adapter, however many calls say the same.
    expect(
      await openVendorAccountIncident(database, {
        adapter: "openai",
        market: "us",
        noticedAt: new Date(now),
      })
    ).toBeUndefined();
    const listed = await runCommand(["incident", "list", "--json"]);
    expect(listed.out).toContain('"clocks": []');
    const doctor = await runCommand(["doctor"]);
    expect(doctor.code).toBe(1);
    expect(`${doctor.out} ${doctor.err}`).toContain(
      "openai has refused this account"
    );
    await runCommand([
      "incident",
      "close",
      id ?? "",
      "--reason",
      "Credit added.",
    ]);
    const after = await runCommand(["doctor"]);
    expect(`${after.out} ${after.err}`).not.toContain(
      "openai has refused this account"
    );
  });

  it("has an incident's opening, each clock and its closing, with no words in them", async () => {
    const rows = await rowsFromNow();
    const opened = incidentSchema.parse(
      JSON.parse((await runCommand([...openArgs, "--json"])).out)
    );
    const onOpen = await rows();
    expect(
      onOpen.filter((row) => row.type === "incident.opened")
    ).toMatchObject([{ itemCount: 2 }]);
    const clocks = onOpen.filter((row) => row.type === "incident.clock_set");
    expect(clocks).toHaveLength(opened.clocks.length);
    expect(clocks.map((row) => row.decision)).toContain(
      "2026-11-10T15:00:00.000Z"
    );
    expect(JSON.stringify(onOpen)).not.toContain("bucket");
    await runCommand([
      "incident",
      "close",
      opened.id,
      "--reason",
      "Notices sent",
    ]);
    expect((await rows()).at(-1)?.type).toBe("incident.closed");
  });

  it("leaves a chain that still verifies", async () => {
    const pair = generateKeyPairSync("ed25519");
    const env = {
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: pair.privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    };
    await runCommand(signoff(key), { env });
    await runCommand(openArgs, { env });
    // No anchor is set up here, and that says nothing about the rows themselves.
    const verified = z
      .looseObject({
        rows: z.number(),
        findings: z.array(
          z.looseObject({ code: z.string(), chainId: z.string().nullish() })
        ),
      })
      .parse(
        JSON.parse(
          (await runCommand(["audit", "verify", "--json"], { env })).out.slice(
            (
              await runCommand(["audit", "verify", "--json"], { env })
            ).out.indexOf("{")
          )
        )
      );
    expect(verified.rows).toBeGreaterThan(0);
    expect(verified.findings.filter((finding) => finding.chainId)).toEqual([]);
  });
});

describe("pnpm ctl set, on a market's status", () => {
  it.each(["beta", "live"])(
    "refuses %s while obligations in force are unmet, and stores nothing",
    async (status) => {
      const result = await runCommand([
        "set",
        "markets.us.status",
        status,
        "--reason",
        "Going",
      ]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("cannot be " + status);
      expect(result.err).toContain("pnpm ctl compliance --market us");
      expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
    }
  );

  it("refuses a place nobody has reviewed, with every obligation signed", async () => {
    await signEverything();
    const result = await runCommand([
      "set",
      "markets.pe.status",
      "beta",
      "--reason",
      "Going",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("nobody has reviewed its local law");
  });

  // Above `internal` a person's words reach Jev only once a zero-retention agreement is recorded on
  // its declaration, which none is as shipped, so the first reading on Australia's message chain
  // there is Decisions', whatever keys are set, and `set` takes the market. Where a deployment lets
  // a one-judgment reading answer first, `set` refuses a raise onto it until that reading has a
  // pass on record, judging as the boot does (RT4, JE9; the doctor's refusal is held by
  // core/control-plane/tests/attack-evals.test.ts).
  const withJevsKey = { TYPESAFE_API_KEY: "a-key" };

  it.each(["beta", "live"])(
    "takes %s with Jev's key, as Jev reads nothing above internal without an agreement, so Decisions reads the turn",
    async (status) => {
      await signEverything();
      const result = await runCommand(
        ["set", "markets.au.status", status, "--reason", "Going"],
        { env: withJevsKey }
      );
      expect(result.code).toBe(0);
      expect(result.out).toContain(`markets.au.status: null -> "${status}"`);
      expect(trapReader(controlPlane, "au")?.adapter).toBe("typesafe");
    }
  );

  it("takes beta where Jev has no key, so Decisions reads the turn, as at boot", async () => {
    await signEverything();
    const result = await runCommand([
      "set",
      "markets.au.status",
      "beta",
      "--reason",
      "Going",
    ]);
    expect(result.code).toBe(0);
  });

  it("takes internal, which the compliance gate does not apply to", async () => {
    const result = await runCommand([
      "set",
      "markets.pe.status",
      "internal",
      "--reason",
      "Testing",
    ]);
    expect(result.code).toBe(0);
  });

  it("refuses to move a denied place at all", async () => {
    const result = await runCommand([
      "set",
      "markets.ru.status",
      "internal",
      "--reason",
      "Testing",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("nothing but `deny` applies");
  });

  it("always takes a kill, even of a market already above its ladder", async () => {
    const env = { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}' };
    const result = await runCommand(
      ["set", "markets.us.status", "off", "--reason", "Stop"],
      { env }
    );
    expect(result.code).toBe(0);
  });

  it("refuses a whole market put in at once, the same way", async () => {
    const market = controlPlane.markets.us;
    const result = await runCommand([
      "set",
      "markets.us",
      JSON.stringify({ ...market, status: "live" }),
      "--reason",
      "All at once",
    ]);
    expect(result.code).toBe(1);
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });
});

describe("pnpm ctl doctor, on what a market claims", () => {
  it("fails stored cards with no QSA sign-off, and passes once one is recorded", async () => {
    const env = {
      CONTROL_PLANE_OVERRIDES: '{"markets.jp.features.storedCards":true}',
    };
    const before = await runCommand(["doctor"], { env });
    expect(before.code).toBe(1);
    expect(before.err).toContain("compliance.stored_cards_no_qsa");
    await runCommand(signoff("pci-dss/no-stored-pan-in-hosted-product"));
    const after = await runCommand(["doctor"], { env });
    expect(after.err).not.toContain("compliance.stored_cards_no_qsa");
    expect(after.code).toBe(0);
  });

  it("will not let the file alone pass it, with no database to read a sign-off from", async () => {
    await runCommand(signoff("pci-dss/no-stored-pan-in-hosted-product"));
    const result = await runCommand(["doctor", "--file-only"]);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
  });

  it("warns ahead of a sign-off running out", async () => {
    await runCommand(signoff("in-cert-in/point-of-contact", "2026-11-20"));
    const result = await runCommand(["doctor"]);
    expect(result.out).toContain("compliance.signoff_expiring");
  });
});

const incidentSchema = z.looseObject({
  id: z.string(),
  markets: z.array(z.string()),
  clocks: z.array(
    z.looseObject({
      obligation: z.string(),
      to: z.string(),
      deadlineAt: z.number().nullable(),
      markets: z.array(z.string()),
    })
  ),
  whoMustBeTold: z.array(z.string()),
});

const openArgs = [
  "incident",
  "open",
  "--markets",
  "in,us",
  "--summary",
  "A bucket was public for an hour",
  "--noticed",
  "2026-11-10T09:00:00Z",
];

describe("pnpm ctl incident", () => {
  const nineAm = Date.parse("2026-11-10T09:00:00Z");

  it("opens an incident, computes the clocks and sends nothing", async () => {
    const result = await runCommand([...openArgs, "--json"]);
    expect(result.code).toBe(0);
    const incident = incidentSchema.parse(JSON.parse(result.out));
    expect(incident.markets).toEqual(["in", "us"]);
    expect(
      incident.clocks.find((clock) => clock.to === "CERT-In")?.deadlineAt
    ).toBe(nineAm + 6 * 60 * 60 * 1000);
    expect(
      incident.clocks.find((clock) => clock.to === "Vermont attorney general")
    ).toMatchObject({ markets: ["us"] });
    expect(incident.whoMustBeTold[0]).toBeDefined();
    expect(incident.whoMustBeTold).toContain("CERT-In");
    expect(nothingGoesOut).not.toHaveBeenCalled();
    const [row] = await database.select().from(complianceIncidents);
    expect(row).toMatchObject({
      markets: ["in", "us"],
      summary: "A bucket was public for an hour",
      openedBy: "test-operator",
      closedAt: null,
    });
    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      action: "incident_opened",
      actor: "test-operator",
    });
  });

  it("notes who was told, on the ledger, only for someone on the list, and sends nothing", async () => {
    const opened = await runCommand([...openArgs, "--json"]);
    const { id } = z
      .looseObject({ id: z.string() })
      .parse(JSON.parse(opened.out));
    const stranger = await runCommand([
      "incident",
      "notified",
      id,
      "--to",
      "Somebody Else",
      "--reason",
      "Told them",
    ]);
    expect(stranger.code).not.toBe(0);
    expect(stranger.err).toContain("CERT-In");
    const told = await runCommand([
      "incident",
      "notified",
      id,
      "--to",
      "CERT-In",
      "--reason",
      "Emailed the form",
    ]);
    expect(told.code).toBe(0);
    expect(told.out).toContain("nothing was sent from here");
    expect(nothingGoesOut).not.toHaveBeenCalled();
    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      action: "incident_notified",
      actor: "test-operator",
      newValue: { to: "CERT-In" },
      reason: "Emailed the form",
    });
    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "incident.notified"));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("Emailed the form");
  });

  it("says when each is due, soonest first, and that nothing goes from here", async () => {
    const result = await runCommand(openArgs);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Nothing is sent from here");
    expect(result.out).toContain("not legal advice");
    expect(result.out).toContain("2026-11-10T15:00:00.000Z");
    expect(result.out).toContain("CERT-In");
    expect(result.out).toContain("cert-in.org.in");
    const clocks = result.out.indexOf("2026-11-10T15:00:00.000Z");
    const vermont = result.out.indexOf("Vermont attorney general");
    expect(clocks).toBeLessThan(vermont);
  });

  it("says a deadline has passed", async () => {
    await runCommand(openArgs);
    const later = await runCommand(["incident", "list"], {
      at: nineAm + 7 * 60 * 60 * 1000,
    });
    expect(later.out).toContain("OVERDUE");
    expect(later.out).toContain("A bucket was public for an hour");
  });

  it("names no clock of a regime only proposed", async () => {
    const result = await runCommand([
      "incident",
      "open",
      "--markets",
      "sa",
      "--summary",
      "Something happened",
      "--json",
    ]);
    const incident = incidentSchema.parse(JSON.parse(result.out));
    expect(incident.clocks.map((clock) => clock.obligation)).toEqual(
      expect.arrayContaining(["sa-pdpl/art24-breach-72h"])
    );
    expect(incident.clocks.map((clock) => clock.obligation)).not.toContain(
      "sa-pdpl-draft-2026/breach-no-threshold"
    );
  });

  it("takes a country for its market, and asks for the markets it needs", async () => {
    const result = await runCommand([
      "incident",
      "open",
      "--markets",
      "de",
      "--summary",
      "Something happened",
      "--json",
    ]);
    expect(incidentSchema.parse(JSON.parse(result.out)).markets).toEqual([
      "eu",
    ]);
    expect(
      (await runCommand(["incident", "open", "--summary", "x"])).code
    ).toBe(2);
    expect(
      (
        await runCommand([
          "incident",
          "open",
          "--markets",
          "atlantis",
          "--summary",
          "x",
        ])
      ).code
    ).toBe(2);
    expect(
      (await runCommand(["incident", "open", "--markets", "us"])).code
    ).toBe(2);
  });

  it.each([
    ["a phone number", "Someone at +1 202 555 0123 complained"],
    ["an email address", "Reported by jane@example.com"],
    ["a card number", "It held 4242 4242 4242 4242"],
  ])("refuses a summary holding %s", async (_what, summary) => {
    const result = await runCommand([
      "incident",
      "open",
      "--markets",
      "us",
      "--summary",
      summary,
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("names no person");
    expect(await database.select().from(complianceIncidents)).toEqual([]);
  });

  it("refuses a time that is no time, or one still to come", async () => {
    const at = (noticed: string) =>
      runCommand([
        "incident",
        "open",
        "--markets",
        "us",
        "--summary",
        "x",
        "--noticed",
        noticed,
      ]);
    expect((await at("yesterday-ish")).code).toBe(2);
    expect((await at("2027-01-01T00:00:00Z")).code).toBe(1);
  });

  it("lists them, and closes one with a reason and an audit row", async () => {
    const opened = incidentSchema.parse(
      JSON.parse((await runCommand([...openArgs, "--json"])).out)
    );
    const listed = z
      .array(incidentSchema)
      .parse(
        JSON.parse((await runCommand(["incident", "list", "--json"])).out)
      );
    expect(listed.map((incident) => incident.id)).toEqual([opened.id]);
    expect(listed[0]?.clocks.length).toBeGreaterThan(0);

    expect((await runCommand(["incident", "close", opened.id])).code).toBe(2);
    const closed = await runCommand([
      "incident",
      "close",
      opened.id,
      "--reason",
      "Notices sent, by hand",
    ]);
    expect(closed.code).toBe(0);
    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      action: "incident_closed",
      reason: "Notices sent, by hand",
    });
    const after = await runCommand(["incident", "list"]);
    expect(after.out).toContain("closed");
    expect(after.out).not.toContain("who must be told");
    expect(
      (await runCommand(["incident", "close", opened.id, "--reason", "Again"]))
        .code
    ).toBe(1);
    expect(nothingGoesOut).not.toHaveBeenCalled();
  });

  it("refuses an id that is not one, an action that is not one, and no database", async () => {
    expect(
      (await runCommand(["incident", "close", "nope", "--reason", "x"])).code
    ).toBe(2);
    expect((await runCommand(["incident", "explode"])).code).toBe(2);
    expect(
      (await runCommand(["incident", "list"], { withoutDatabase: true })).code
    ).toBe(1);
  });
});

const rolloutSchema = z.array(
  z.looseObject({
    market: z.string(),
    status: z.string(),
    standing: z.string(),
    wave: z.number().nullable(),
    countries: z.array(z.string()),
    next: z.string().nullable(),
    standingBetween: z.array(z.string()),
  })
);

describe("pnpm ctl rollout", () => {
  async function lines(options: Options = {}) {
    const result = await runCommand(["rollout", "--json"], options);
    expect(result.code).toBe(0);
    return rolloutSchema.parse(JSON.parse(result.out));
  }

  it("lists every market, by wave and then by name, with what comes next", async () => {
    const all = await lines();
    expect(all.map((line) => line.market).toSorted()).toEqual(
      Object.keys(controlPlane.markets).toSorted()
    );
    const waves = all.map((line) => line.wave ?? Number.POSITIVE_INFINITY);
    expect(waves).toEqual(waves.toSorted((left, right) => left - right));
    expect(all.find((line) => line.market === "us")).toMatchObject({
      wave: 1,
      status: "waitlist",
      next: "beta",
    });
    expect(all.find((line) => line.market === "ru")).toMatchObject({
      wave: null,
      status: "deny",
      next: null,
      standingBetween: [],
    });
  });

  it("says what stands in the way of each", async () => {
    const all = await lines();
    const of = (market: string) =>
      all.find((line) => line.market === market)?.standingBetween.join("; ");
    expect(of("us")).toContain("blocking obligation(s) in force are unmet");
    expect(of("pe")).toContain("local-law-unreviewed");
    expect(of("eu")).toContain("held until counsel clears it");
    expect(of("uz")).toContain("stays off a US deployment");
    expect(of("ca-qc")).toContain("French");
    expect(of("pr")).toContain("not named on OpenAI's list");
  });

  it("prints a line a person can read, and counts what a group holds", async () => {
    const result = await runCommand(["rollout"]);
    expect(result.out).toContain("not legal advice");
    expect(result.out).toContain("wave 1:");
    expect(result.out).toContain("no wave planned:");
    expect(result.out).toContain("eu (32 countries): hold");
    expect(result.out).toContain("ru: deny. nothing is planned past this");
  });

  it("says why a market stands below what it is set to", async () => {
    const result = await runCommand(["rollout"], {
      env: { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}' },
    });
    expect(result.out).toMatch(/ us: live, held at waitlist because .*unmet/u);
  });

  it("says nothing stands in the way once nothing does, and what is left for live", async () => {
    await signEverything();
    const all = await lines();
    expect(all.find((line) => line.market === "us")?.standingBetween).toEqual(
      []
    );
    const printed = await runCommand(["rollout"]);
    expect(printed.out).toContain(
      "us: waitlist. nothing stands between it and beta"
    );
  });
});

function ctlProcess(args: readonly string[]) {
  return spawnSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "scripts/ctl.ts", ...args],
    { encoding: "utf8", env: { NODE_ENV: "production" } }
  );
}

describe("the real process", () => {
  it(
    "prints compliance with no environment at all",
    { timeout: 30_000 },
    () => {
      const result = ctlProcess([
        "compliance",
        "--market",
        "in",
        "--json",
        "--file-only",
      ]);
      expect(result.status).toBe(0);
      expect(reportSchema.parse(JSON.parse(result.stdout)).market).toBe("in");
    }
  );

  it(
    "prints the rollout with no environment at all",
    { timeout: 30_000 },
    () => {
      const result = ctlProcess(["rollout", "--file-only"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("wave 1:");
    }
  );

  it(
    "refuses to record a sign-off with nowhere to put it",
    { timeout: 30_000 },
    () => {
      const result = ctlProcess([
        ...signoff("in-cert-in/point-of-contact", "2099-01-01"),
        "--file-only",
      ]);
      expect(result.status).toBe(1);
    }
  );
});
