/**
 * `pnpm ctl beta`, end to end on real SQL: an invite only where a market stands at beta, its cap,
 * revoking, and `set` refusing to list someone in production. Made-up people. Decision LB2.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { complianceSignoffs } from "@db/schema/compliance";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { readAuditKeyring } from "@db/services/audit/keys";
import { acceptBetaInvite, holdBetaInvite } from "@db/services/beta";
import { signedSignoffRow } from "@db/services/compliance";
import { everySignoff } from "@tests/helpers/compliance";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const someone = "a".repeat(64);

const ledgerKeys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);
const atBeta = JSON.stringify({
  "markets.au.status": "beta",
  "markets.in.status": "beta",
});

beforeAll(async () => {
  // The migrations, then the tree's schema beyond them, as the round's one migration will be (WX1).
  await applyTreeSchema(client, database);
});

beforeEach(async () => {
  await database.delete(betaInvites);
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
  await database.delete(complianceSignoffs);
});

afterAll(async () => {
  await client.close();
});

async function signEverything() {
  const { keyring } = readAuditKeyring((name) => ledgerKeys.get(name), true);
  if (!keyring) throw new Error("No keyring from those keys.");
  await database.insert(complianceSignoffs).values(
    everySignoff.map((signoff) =>
      signedSignoffRow(keyring, {
        obligation: signoff.obligation,
        signedBy: signoff.by,
        evidence: signoff.evidence,
        expiresOn: signoff.expiresOn,
        recordedBy: "test-operator",
      })
    )
  );
}

async function runCommand(
  args: readonly string[],
  options: {
    readonly overrides?: string;
    readonly production?: boolean;
    readonly file?: typeof controlPlane;
  } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const env = new Map(ledgerKeys);
  if (options.overrides) env.set("CONTROL_PLANE_OVERRIDES", options.overrides);
  const code = await runCtl(args, {
    file: options.file ?? controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => env.get(name),
    production: options.production ?? true,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("pnpm ctl beta", () => {
  it("makes no invite today in Australia or India, because neither stands at beta", async () => {
    const results = await Promise.all(
      ["au", "in"].map((market) =>
        runCommand(["beta", "invite", "--market", market])
      )
    );
    for (const result of results) {
      expect(result.code).toBe(1);
      expect(result.err).toContain("does not stand at beta");
    }
    // Set to beta with nothing signed, the obligations still hold it down.
    const held = await runCommand(["beta", "invite", "--market", "au"], {
      overrides: atBeta,
    });
    expect(held.code).toBe(1);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  });

  it("makes one single-use invite once a market stands at beta, on the ledger", async () => {
    await signEverything();
    const before = (await database.select().from(auditEvents)).length;
    const result = await runCommand(
      ["beta", "invite", "--market", "au", "--hours", "24"],
      {
        overrides: atBeta,
      }
    );
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/code: inv-[a-z2-9]{12}/u);
    const rows = await database.select().from(auditEvents);
    expect(rows.slice(before).map((row) => row.type)).toContain(
      "beta.invite_issued"
    );
    const listed = await runCommand([
      "beta",
      "list",
      "--market",
      "au",
      "--json",
    ]);
    const parsed = z
      .array(z.object({ state: z.string(), id: z.string() }))
      .parse(JSON.parse(listed.out));
    expect(parsed.map((row) => row.state)).toEqual(["open"]);

    const revoked = await runCommand([
      "beta",
      "revoke",
      parsed[0]?.id ?? "",
      "--reason",
      "Test over",
    ]);
    expect(revoked.code).toBe(0);
    expect(revoked.out).toContain("Nobody can spend it now");
    const again = await runCommand([
      "beta",
      "revoke",
      parsed[0]?.id ?? "",
      "--reason",
      "Again",
    ]);
    expect(again.code).toBe(1);
  });

  it("refuses a market with no cap of its own, and stops at a market's cap", async () => {
    await signEverything();
    const us = await runCommand(["beta", "invite", "--market", "us"], {
      overrides: JSON.stringify({ "markets.us.status": "beta" }),
    });
    expect(us.code).toBe(1);
    expect(us.err).toContain("inviteCap is nought");
    const small = JSON.stringify({
      "markets.au.status": "beta",
      "markets.au.beta.inviteCap": 1,
    });
    expect(
      (
        await runCommand(["beta", "invite", "--market", "au"], {
          overrides: small,
        })
      ).code
    ).toBe(0);
    const full = await runCommand(["beta", "invite", "--market", "au"], {
      overrides: small,
    });
    expect(full.code).toBe(1);
    expect(full.err).toContain("cap");
  });

  it("refuses a too-long invite", async () => {
    await signEverything();
    const result = await runCommand(
      ["beta", "invite", "--market", "au", "--hours", "500"],
      {
        overrides: atBeta,
      }
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain("--hours");
  });
});

describe("pnpm ctl set on a beta allowlist", () => {
  const add = [
    "set",
    "markets.au.beta.allowlist",
    JSON.stringify([someone]),
    "--reason",
    "Direct",
  ];

  it("refuses to list someone in production, and points to the invite", async () => {
    const result = await runCommand(add);
    expect(result.code).toBe(1);
    expect(result.err).toContain("pnpm ctl beta invite");
    expect(await database.select().from(controlPlaneOverrides)).toHaveLength(0);
  });

  // Finding 94 (cold audit, 2026-11-18): only `markets.<id>.beta[.allowlist]` was checked, so a
  // whole market, or its beta block under another spelling, listed someone in production.
  it("refuses to list someone through the whole market, in production", async () => {
    const file = controlPlane.markets.au;
    if (!file) throw new Error("No au market in the file.");
    // The whole market as the file has it, someone added, and nothing that another check
    // refuses first.
    const au = {
      ...file,
      beta: { ...file.beta, allowlist: [someone] },
      features: {
        ...file.features,
        paymentRails: false,
        realSiteBrowsing: false,
      },
    };
    const result = await runCommand([
      "set",
      "markets.au",
      JSON.stringify(au),
      "--reason",
      "Direct",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("pnpm ctl beta invite");
    expect(await database.select().from(controlPlaneOverrides)).toHaveLength(0);
  });

  it("refuses a database row raising a market's invite cap", async () => {
    const result = await runCommand([
      "set",
      "markets.au.beta.inviteCap",
      "500",
      "--reason",
      "More",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("inviteCap");
  });

  it("still takes people off in production, and lets a local database list someone", async () => {
    expect((await runCommand(add, { production: false })).code).toBe(0);
    const off = await runCommand(
      ["set", "markets.au.beta.allowlist", "[]", "--reason", "Off the beta"],
      { production: true }
    );
    expect(off.code).toBe(0);
  });
});

describe("pnpm ctl set on a beta market's usage counts (beta gate F4, decision KB4)", () => {
  const turnOn = [
    "set",
    "markets.au.features.usageCounts",
    "true",
    "--reason",
    "Count the first cohort",
  ];

  it("refuses usage counts at beta with no notice, and allows them with it (OP-4)", async () => {
    await signEverything();
    const noNotice = {
      ...controlPlane,
      copy: {
        ...controlPlane.copy,
        beta: { ...controlPlane.copy.beta, usageNotice: undefined },
      },
    };
    const refused = await runCommand(turnOn, {
      overrides: atBeta,
      file: noNotice,
    });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("copy.beta.usageNotice");
    expect(await database.select().from(controlPlaneOverrides)).toHaveLength(0);
    const allowed = await runCommand(turnOn, { overrides: atBeta });
    expect(allowed.err).toBe("");
    expect(allowed.code).toBe(0);
    expect(await database.select().from(controlPlaneOverrides)).toHaveLength(1);
  }, 60_000);
});

describe("pnpm ctl beta for testers and investors (B6; decisions TV3 to TV7)", () => {
  const day = 24 * 60 * 60 * 1000;
  const tester = "b".repeat(64);
  const withGo = JSON.stringify({
    "markets.au.status": "beta",
    "markets.in.status": "beta",
    "markets.au.features.betaNotices": true,
  });

  /** An investor's invite with a window, spent by a made-up tester `daysAgo` days back. */
  async function spentWindow(daysAgo: number, days = 30) {
    await signEverything();
    const made = await runCommand(
      [
        "beta",
        "invite",
        "--market",
        "au",
        "--cohort",
        "investor",
        "--days",
        String(days),
      ],
      { overrides: atBeta }
    );
    expect(made.code).toBe(0);
    const code = /code: (inv-[a-z2-9]{12})/u.exec(made.out)?.[1] ?? "";
    await acceptBetaInvite(database, {
      ceiling: 50,
      subject: tester,
      market: "au",
      channel: "telegram",
      code,
      now: now - daysAgo * day,
      keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
      running: [],
      refusal: () => undefined,
    });
    const [row] = await database.select().from(betaInvites);
    return row?.id ?? "";
  }

  it("makes an invite with a cohort and a window, and says how the founder passes it on", async () => {
    await signEverything();
    const made = await runCommand(
      [
        "beta",
        "invite",
        "--market",
        "au",
        "--cohort",
        "investor",
        "--days",
        "30",
      ],
      { overrides: atBeta }
    );
    expect(made.err).toBe("");
    expect(made.out).toContain(
      "investor, 30 days of access from the day it is spent"
    );
    expect(made.out).toContain("Nothing is sent: pass it on yourself.");
    // No publishing date is set as shipped (CBT13), so the app is taken to be in Testing.
    expect(made.out).toContain("add their Google address as a test user");
    const [row] = await database.select().from(betaInvites);
    expect(row).toMatchObject({ cohort: "investor", windowDays: 30 });
    const listed = await runCommand([
      "beta",
      "list",
      "--market",
      "au",
      "--json",
    ]);
    expect(
      z
        .array(
          z.object({
            cohort: z.string(),
            windowDays: z.number(),
            openedNotSpent: z.boolean(),
          })
        )
        .parse(JSON.parse(listed.out))
    ).toEqual([{ cohort: "investor", windowDays: 30, openedNotSpent: false }]);
  }, 30_000);

  it("prints one tester's card: cohort, window, invites left and state, and nothing about who (ON-6, KB5)", async () => {
    const id = await spentWindow(10);
    const card = await runCommand(["beta", "card", id, "--json"], {
      overrides: atBeta,
    });
    expect(card.err).toBe("");
    expect(card.code).toBe(0);
    const shown = z
      .object({
        id: z.string(),
        market: z.string(),
        cohort: z.string(),
        state: z.string(),
        window: z.object({
          days: z.number(),
          joined: z.string(),
          ends: z.string(),
          daysLeft: z.number(),
        }),
        invitesLeft: z.number(),
      })
      .strict()
      .parse(JSON.parse(card.out));
    expect(shown).toMatchObject({
      id,
      market: "au",
      cohort: "investor",
      state: "accepted",
      window: { days: 30, daysLeft: 20 },
    });
    expect(shown.invitesLeft).toBeGreaterThanOrEqual(0);
    // Nothing that names them: no hash, no number.
    expect(card.out).not.toContain(tester.slice(0, 16));
    const words = await runCommand(["beta", "card", id], { overrides: atBeta });
    expect(words.out).toContain("cohort: investor");
    expect(words.out).toContain("window: 30 days");
    expect(words.out).toContain("(20 left)");
    expect(words.out).toContain("invites left:");
    const unknown = await runCommand(["beta", "card", "no-such-invite"]);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("No invite has the id");
  }, 60_000);

  it("notes for the founder an invite someone opened and could not spend (P4)", async () => {
    await signEverything();
    const made = await runCommand(["beta", "invite", "--market", "au"], {
      overrides: atBeta,
    });
    const code = /code: (inv-[a-z2-9]{12})/u.exec(made.out)?.[1] ?? "";
    await holdBetaInvite(database, { code, subject: tester, now });
    const listed = await runCommand(["beta", "list", "--market", "au"]);
    expect(listed.out).toContain("open (opened, not spent)");
  }, 30_000);

  it("refuses a name where a cohort goes, and a window past 90 days, before anything is written", async () => {
    await signEverything();
    const named = await runCommand(
      ["beta", "invite", "--market", "au", "--cohort", "Priya Rao"],
      { overrides: atBeta }
    );
    expect(named.code).toBe(2);
    expect(named.err).toContain("a label, never a name");
    const long = await runCommand(
      ["beta", "invite", "--market", "au", "--days", "365"],
      { overrides: atBeta }
    );
    expect(long.code).toBe(2);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  }, 30_000);

  it("says which market a number falls in and the room left, keeping nothing and never saying it back", async () => {
    await signEverything();
    const au = await runCommand(["beta", "check", "+61412345678"], {
      overrides: atBeta,
    });
    expect(au.code).toBe(0);
    expect(au.out).toContain(
      "au (AU), which stands at beta: 25 of 25 places left"
    );
    expect(au.out).not.toContain("412345678");
    const us = await runCommand(["beta", "check", "+12025550143"], {
      overrides: atBeta,
    });
    expect(us.out).toContain("which stands at");
    // A code needs beta, and a founders' place goes in us itself (CBA8): the two lines agree.
    expect(us.out).toContain("an invite by code needs it at beta");
    expect(us.out).toContain("A place from the waitlist goes in us itself");
    const junk = await runCommand(["beta", "check", "+1555"]);
    expect(junk.out).toContain("not a mobile number");
    expect((await runCommand(["beta", "check"])).code).toBe(2);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  }, 30_000);

  it("holds a window's lines until a founder says go, and says how to", async () => {
    await spentWindow(23);
    const held = await runCommand(["beta", "notices"], { overrides: atBeta });
    expect(held.out).toContain(
      "au: 1 a week before the end and 0 on the last day, held"
    );
    expect(held.out).toContain("markets.au.features.betaNotices true");
    const open = await runCommand(["beta", "notices"], { overrides: withGo });
    expect(open.out).toContain("sent by the agent within the hour");
  }, 30_000);

  it("lists the windows that have ended, and takes their testers off only when told to", async () => {
    const id = await spentWindow(31);
    const listed = await runCommand(["beta", "end"], { overrides: atBeta });
    expect(listed.out).toContain(`${id} au investor: 30-day window ended`);
    expect(
      (await database.select().from(betaInvites))[0]?.revokedAt
    ).toBeNull();
    const unexplained = await runCommand(["beta", "end", "--apply"], {
      overrides: atBeta,
    });
    expect(unexplained.code).toBe(2);
    const applied = await runCommand(
      ["beta", "end", "--apply", "--reason", "Beta ended"],
      { overrides: atBeta }
    );
    expect(applied.out).toContain("Ended 1 of 1");
    expect(
      (await database.select().from(betaInvites))[0]?.revokedAt
    ).not.toBeNull();
    expect((await runCommand(["beta", "end"])).out).toContain(
      "No window has ended"
    );
  }, 30_000);

  it("gives one tester more days, up to 90", async () => {
    const id = await spentWindow(25);
    const extended = await runCommand(["beta", "extend", id, "--days", "60"]);
    expect(extended.out).toContain("90 days now");
    expect((await database.select().from(betaInvites))[0]?.windowDays).toBe(90);
    expect((await runCommand(["beta", "extend", id, "--days", "0"])).code).toBe(
      2
    );
  }, 30_000);

  it("counts invites by market and cohort, with every count of testers floored as the console's", async () => {
    await spentWindow(3);
    const shown = await runCommand(["beta", "report"]);
    expect(shown.out).toContain(
      "au investor: 1 made, 0 open, testers <5, ending this week <5, ended <5, taken back <5"
    );
    const leaving = await runCommand(["beta", "report", "--json"]);
    expect(
      z
        .array(z.object({ testers: z.null(), issued: z.number() }))
        .parse(JSON.parse(leaving.out))
    ).toEqual([{ testers: null, issued: 1 }]);
  }, 30_000);

  it("says which sector hooks our own reader can back, and holds back the rest", async () => {
    const all = await runCommand(["beta", "packs"]);
    expect(all.code).toBe(0);
    expect(all.out).toContain('fintech-in (in): "Ask it to watch RBI and SEBI');
    expect(all.out).toContain("fintech-us (us): hold the hook back");
    expect(all.out).toContain("CFPB newsroom: turned our reader away");
    const india = await runCommand(["beta", "packs", "--market", "in"]);
    expect(india.out).not.toContain("fintech-au");
  }, 30_000);
});
