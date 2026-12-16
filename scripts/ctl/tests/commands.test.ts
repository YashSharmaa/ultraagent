import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  controlPlaneDecisions,
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { complianceSignoffs } from "@db/schema/compliance";
import { readAuditKeyring } from "@db/services/audit/keys";
import { signedSignoffRow } from "@db/services/compliance";
import { listControlPlaneAudit } from "@db/services/control-plane";
import { z } from "zod";
import { botProfile } from "@core/turn/entry";
import { subjectHash } from "@shared/identity/subject-hash";
import { everySignoff } from "@tests/helpers/compliance";
import { floodReply, startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { runCtl } from "../commands";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
  await database.delete(controlPlaneDecisions);
  await database.delete(complianceSignoffs);
});

afterAll(async () => {
  await client.close();
});

/** What a production operator's shell holds. A sign-off counts only under these. */
const ledgerKeys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);

/** As if counsel had signed every obligation there is, for a test about something else. */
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

interface Options {
  readonly env?: Readonly<Record<string, string>>;
  readonly withoutDatabase?: boolean;
  readonly production?: boolean;
}

async function runCommand(args: readonly string[], options: Options = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => options.env?.[name] ?? ledgerKeys.get(name),
    production: options.production ?? true,
    actor: "test-operator",
    database: options.withoutDatabase ? undefined : database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const setImessageOff = [
  "set",
  "markets.au.channels.imessage.enabled",
  "false",
  "--reason",
  "Linq incident",
];

describe("pnpm ctl set and unset", () => {
  it("stores a validated toggle, audits it, and it takes effect", async () => {
    const result = await runCommand(setImessageOff);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "markets.au.channels.imessage.enabled: null -> false"
    );

    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      actor: "test-operator",
      action: "set",
      path: "markets.au.channels.imessage.enabled",
      oldValue: null,
      newValue: false,
      reason: "Linq incident",
    });

    const explained = await runCommand([
      "explain",
      "--market",
      "au",
      "--port",
      "channel",
      "--channel",
      "imessage",
    ]);
    expect(explained.out).toContain("toggle.channel_off");
  });

  it("removes an override with a reason, and the value returns", async () => {
    await runCommand(setImessageOff);
    const result = await runCommand([
      "unset",
      "markets.au.channels.imessage.enabled",
      "--reason",
      "Recovered",
    ]);
    expect(result.code).toBe(0);
    const got = await runCommand([
      "get",
      "markets.au.channels.imessage.enabled",
    ]);
    expect(got.out).toContain("true");
    expect(got.out).toContain("source: file");
  });

  it("parses JSON values and treats anything else as a string", async () => {
    await runCommand([
      "set",
      "markets.us.overrides.search",
      '["openai-web-search"]',
      "--reason",
      "Brave outage",
    ]);
    await runCommand([
      "set",
      // A route no eval holds: since MFA1 the memory route's own move needs a pass, as reply's does.
      "markets.us.overrides.llm.routes.openai.compaction.model",
      "gpt-6.1-terra",
      "--reason",
      "Test speed option",
    ]);
    const search = await runCommand(["get", "markets.us.overrides.search"]);
    expect(search.out).toContain("openai-web-search");
    expect(search.out).toContain("source: db");
    const model = await runCommand([
      "get",
      "markets.us.overrides.llm.routes.openai.compaction.model",
    ]);
    expect(model.out).toContain('"gpt-6.1-terra"');
  });

  it.each<[string, readonly string[], RegExp]>([
    [
      "a model that has not passed its route eval",
      [
        "set",
        "markets.us.overrides.llm.routes.openai.reply.model",
        "gpt-6-luna",
        "--reason",
        "x",
      ],
      /no route eval passed/u,
    ],
    [
      "a memory route model that has not passed its route eval (MFA1)",
      [
        "set",
        "markets.us.overrides.llm.routes.openai.memory.model",
        "gpt-6.1-terra",
        "--reason",
        "x",
      ],
      /no route eval passed/u,
    ],
    [
      "a bad value",
      ["set", "markets.au.status", "maybe", "--reason", "x"],
      /markets\.au\.status/u,
    ],
    [
      "a typo in a key",
      ["set", "markets.au.channels.imessage.enabld", "false", "--reason", "x"],
      /Unrecognized key/u,
    ],
    [
      "a kill switch naming an adapter that does not exist",
      ["set", "adapters.kernal.enabled", "false", "--reason", "x"],
      /unknown adapter "kernal"/u,
    ],
    [
      "a chain naming an adapter that does not exist",
      ["set", "markets.us.overrides.search", '["ghost"]', "--reason", "x"],
      /unknown adapter "ghost"/u,
    ],
    [
      "an adapter on the wrong port",
      ["set", "markets.us.overrides.search", '["kernel"]', "--reason", "x"],
      /serves "browser"/u,
    ],
    [
      "restating where this cell stores data",
      ["set", "cell.atRest", "EU", "--reason", "x"],
      /describes the deployment/u,
    ],
  ])("rejects %s and writes nothing at all", async (_name, args, expected) => {
    const result = await runCommand(args);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(expected);
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
    expect(await listControlPlaneAudit(database)).toEqual([]);
  });

  it("refuses a change with no reason", async () => {
    const result = await runCommand(["set", "markets.au.status", "off"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("--reason is required");
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });

  it("refuses a path that could pollute a prototype", async () => {
    const result = await runCommand([
      "set",
      "__proto__.polluted",
      "true",
      "--reason",
      "x",
    ]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("forbidden segment");
  });

  it("says what to do when there is no database", async () => {
    const result = await runCommand(setImessageOff, { withoutDatabase: true });
    expect(result.code).toBe(1);
    expect(result.err).toContain("CONTROL_PLANE_OVERRIDES");
  });

  it("reports an unreachable database instead of crashing", async () => {
    const unreachable = new PGlite();
    const closed = drizzle(unreachable);
    await unreachable.close();
    const lines: string[] = [];
    const code = await runCtl(setImessageOff, {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: true,
      actor: "test-operator",
      database: closed,
      print: () => undefined,
      printError: (line) => lines.push(line),
      now: () => now,
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("nothing was written");
  });

  it("says when there is nothing to unset", async () => {
    const result = await runCommand([
      "unset",
      "markets.au.status",
      "--reason",
      "x",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("No override is stored");
  });

  // A kill switch has to work even when it breaks a market. It warns instead.
  it("allows a kill that empties a live market, and says what it broke", async () => {
    await signEverything();
    const result = await runCommand([
      "set",
      "markets.us.status",
      "live",
      "--reason",
      "Going live",
    ]);
    expect(result.code).toBe(0);
    expect(result.err).toContain("market.required_port_empty");
    expect((await runCommand(["doctor"])).code).toBe(1);
  });
});

describe("a stored row that cannot apply", () => {
  it("does not stop a kill from being stored beside it", async () => {
    await database.insert(controlPlaneOverrides).values({
      path: "rules.renamed-by-a-deploy.enabled",
      value: false,
      updatedBy: "someone",
      reason: "before the rename",
    });
    const set = await runCommand([
      "set",
      "markets.au.channels.imessage.enabled",
      "false",
      "--reason",
      "Vendor incident",
    ]);
    expect(set.code).toBe(0);
    const get = await runCommand([
      "get",
      "markets.au.channels.imessage.enabled",
    ]);
    expect(get.code).toBe(0);
    expect(get.out).toContain("false");
    // And it is loud about the one that did not apply.
    const doctor = await runCommand(["doctor"]);
    expect(doctor.code).toBe(1);
    expect(doctor.err).toContain("rules.renamed-by-a-deploy.enabled");
  });

  it("does not let a kill beside it read as unset", async () => {
    await database.insert(controlPlaneOverrides).values([
      {
        path: "adapters.openai.enabled",
        value: false,
        updatedBy: "someone",
        reason: "incident",
      },
      {
        path: "rules.renamed-by-a-deploy.enabled",
        value: false,
        updatedBy: "someone",
        reason: "before the rename",
      },
    ]);
    const explain = await runCommand([
      "explain",
      "--market",
      "us",
      "--port",
      "llm",
    ]);
    expect(explain.out).toContain("toggle.adapter_off");
    expect(explain.out).not.toContain("openai: allowed");
  });
});

describe("what a database row may not change", () => {
  it.each([
    [
      "where data may rest",
      "markets.eu.dataPolicy.allowAtRestIn",
      '["US","GLOBAL"]',
    ],
    [
      "the no-training promise",
      "markets.us.dataPolicy.requireNoTraining",
      "false",
    ],
    ["all the rules", "rules", "[]"],
    ["what a deny rule does", "rules.wa-general-purpose.effect", "allow"],
    ["a dev market going public", "markets.dev.devOnly", "false"],
    [
      "a person's attestation",
      "attestations.openai-org-data-sharing.at",
      "2026-11-05",
    ],
  ])("refuses %s, and writes nothing", async (_name, path, value) => {
    const result = await runCommand([
      "set",
      path,
      value,
      "--reason",
      "Testing",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/reviewed deploy|at least one country/u);
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
    expect(await listControlPlaneAudit(database)).toEqual([]);
  });

  // Four `set`s, each validating the whole control plane in a transaction: 1.2 s alone and 3.6 s
  // under a load of 17, against the 5 s default (known-issues, the load rows; decision DTS6).
  it("still takes a tightening, and a kill", { timeout: 15_000 }, async () => {
    for (const [path, value] of [
      ["markets.us.dataPolicy.requireZdrFor", '["llm"]'],
      ["adapters.openai.enabled", "false"],
      ["markets.au.status", "off"],
      ["rules.approve-irreversible.enabled", "true"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One command at a time, like an operator.
      const result = await runCommand([
        "set",
        path,
        value,
        "--reason",
        "Testing",
      ]);
      expect(result.code).toBe(0);
    }
  });
});

describe("reading with no database", () => {
  it("still answers, and says it could not read the database", async () => {
    const unreachable = new PGlite();
    const closed = drizzle(unreachable);
    await unreachable.close();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCtl(["explain", "--market", "au", "--port", "llm"], {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: true,
      actor: "test-operator",
      database: closed,
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      now: () => now,
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("market au: waitlist");
    expect(err.join("\n")).toContain("Could not read database overrides");
  });
});

describe("pnpm ctl get", () => {
  it("shows the effective value and its source", async () => {
    const fromFile = await runCommand(["get", "product.name"]);
    expect(fromFile.out).toBe(
      `${JSON.stringify(controlPlane.product.name)}\nsource: file`
    );

    const fromEnv = await runCommand(["get", "markets.us.status"], {
      env: { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"off"}' },
    });
    expect(fromEnv.out).toBe('"off"\nsource: env');

    await runCommand(setImessageOff);
    const fromDb = await runCommand([
      "get",
      "markets.au.channels.imessage.enabled",
    ]);
    expect(fromDb.out).toBe("false\nsource: db");
  });

  it("fails on a path that is not set", async () => {
    expect((await runCommand(["get", "markets.us.nope"])).code).toBe(1);
  });
});

describe("pnpm ctl explain", () => {
  it("prints each adapter and the exact reasons", async () => {
    const result = await runCommand(
      ["explain", "--market", "au", "--port", "llm"],
      { env: { CONTROL_PLANE_OVERRIDES: '{"markets.au.status":"internal"}' } }
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain("market au: internal");
    expect(result.out).toContain("port llm: required");
    expect(result.out).toContain("openai: denied at availability");
    expect(result.out).toContain("availability.missing_env");
    expect(result.out).toContain("OPENAI_API_KEY");
    expect(result.out).toContain("result: chain.empty");
  });

  it("shows why a policy-denied adapter is denied", async () => {
    const result = await runCommand([
      "explain",
      "--market",
      "us",
      "--port",
      "browser",
    ]);
    expect(result.out).toContain("policy.training_unknown");
  });

  it("shows a rule by id when a rule decides", async () => {
    const result = await runCommand([
      "explain",
      "--market",
      "us",
      "--port",
      "channel",
      "--channel",
      "whatsapp",
    ]);
    expect(result.out).toContain("rules.denied [rule wa-general-purpose]");
  });

  it("explains a market that is held", async () => {
    const result = await runCommand([
      "explain",
      "--market",
      "eu",
      "--port",
      "llm",
    ]);
    expect(result.out).toContain("market.hold");
  });

  it("gives machine-readable output", async () => {
    const result = await runCommand([
      "explain",
      "--market",
      "au",
      "--port",
      "llm",
      "--json",
    ]);
    const parsed = z
      .object({
        denied: z.array(z.object({ adapter: z.string() })),
        error: z.object({ code: z.string() }),
      })
      .parse(JSON.parse(result.out));
    expect(parsed.denied[0]?.adapter).toBe("openai");
    expect(parsed.error.code).toBe("chain.empty");
  });

  it.each<[readonly string[], RegExp]>([
    [["explain", "--market", "au"], /needs --market and --port/u],
    [["explain", "--market", "au", "--port", "nope"], /Unknown port/u],
    [["explain", "--market", "atlantis", "--port", "llm"], /Unknown market/u],
    [
      ["explain", "--market", "au", "--port", "channel", "--channel", "fax"],
      /Unknown channel/u,
    ],
  ])("refuses bad usage %j", async (args, expected) => {
    const result = await runCommand(args);
    expect(result.code).toBe(2);
    expect(result.err).toMatch(expected);
  });
});

describe("pnpm ctl doctor", () => {
  it("passes the file config, listing what each adapter still needs", async () => {
    const result = await runCommand(["doctor"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "adapter telegram (channel): built, missing TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET_TOKEN"
    );
    expect(result.out).toContain("missing OPENAI_API_KEY");
    expect(result.out).toContain("markets that serve nobody today:");
    expect(result.out).toMatch(/ok$/u);
  });

  it("fails when an override makes a market live with an empty required port", async () => {
    await signEverything();
    const result = await runCommand(["doctor"], {
      env: { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}' },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      'Market "us" (live) cannot resolve required port "llm"'
    );
    expect(result.out).toMatch(/failed$/u);
  });

  it("uses the file config alone with --file-only", async () => {
    const result = await runCommand(["doctor", "--file-only"], {
      env: { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}' },
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain("file config only, env not checked");
    expect(result.out).toContain("env not checked");
  });

  it("fails on a malformed emergency override", async () => {
    const result = await runCommand(["doctor"], {
      env: { CONTROL_PLANE_OVERRIDES: "{not json" },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain("overrides.rejected");
  });

  it("fails on a stored row that no longer validates", async () => {
    await client.query(
      `INSERT INTO control_plane_overrides (path, value, updated_by, reason)
       VALUES ('markets.au.status', '"maybe"', 'someone', 'by hand')`
    );
    const result = await runCommand(["doctor"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("overrides.rejected");
    // The bad row changed nothing.
    expect((await runCommand(["get", "markets.au.status"])).out).toContain(
      '"waitlist"'
    );
  });

  it("checks the dev market only outside production", async () => {
    expect((await runCommand(["doctor"])).out).not.toContain(
      "market dev (live):"
    );
    const outside = await runCommand(["doctor"], { production: false });
    expect(outside.out).toContain("market dev (live):\n  llm:");
    expect(outside.out).toContain('Market "dev" (live) cannot resolve');
    // A broken dev market serves nobody, so it must not stop `next dev`.
    expect(outside.code).toBe(0);
  });

  it("warns when a stored row overrides an emergency env value", async () => {
    await runCommand(["set", "markets.us.status", "off", "--reason", "x"]);
    const result = await runCommand(["doctor"], {
      env: { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"waitlist"}' },
    });
    expect(result.out).toContain("overrides.env_shadowed");
  });

  // Secrets are named, and their values never reach output.
  it("never prints a secret value", async () => {
    const secret = "sk-very-secret-value-1234567890";
    const env = {
      OPENAI_API_KEY: secret,
      KERNEL_API_KEY: secret,
      TELEGRAM_BOT_TOKEN: secret,
    };
    const results = await Promise.all(
      [
        ["doctor"],
        ["doctor", "--json"],
        ["explain", "--market", "us", "--port", "llm"],
        ["explain", "--market", "us", "--port", "browser", "--json"],
        ["list-markets"],
      ].map((args) => runCommand(args, { env }))
    );
    expect(results).toHaveLength(5);
    for (const result of results) {
      expect(`${result.out}${result.err}`).not.toContain(secret);
    }
  });

  it("gives machine-readable output", async () => {
    const result = await runCommand(["doctor", "--json"]);
    const parsed = z.object({ ok: z.boolean() }).parse(JSON.parse(result.out));
    expect(parsed.ok).toBe(true);
  });
});

describe("pnpm ctl subject-hash", () => {
  it("prints the entry a beta allowlist accepts, and the same one every time", async () => {
    const first = await runCommand(["subject-hash", "telegram", "12345"]);
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^[a-f0-9]{32}$/u);
    expect((await runCommand(["subject-hash", "telegram", "12345"])).out).toBe(
      first.out
    );
    // The same id on another channel is another person.
    expect(
      (await runCommand(["subject-hash", "imessage", "12345"])).out
    ).not.toBe(first.out);
  });

  it("does not echo the id, which can be a phone number", async () => {
    const result = await runCommand([
      "subject-hash",
      "imessage",
      "+15551234567",
    ]);
    expect(result.out).not.toContain("555");
    expect(result.err).toBe("");
  });

  it("refuses a channel that does not exist", async () => {
    const result = await runCommand(["subject-hash", "fax", "12345"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("subject-hash needs a known channel");
  });
});

describe("pnpm ctl list-markets", () => {
  it("lists every market with status and channels", async () => {
    const result = await runCommand(["list-markets"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("us   waitlist");
    expect(result.out).toContain("channels telegram,imessage");
    expect(result.out).toContain("eu   hold");
    expect(result.out).toContain("32 countries");
    expect(result.out).toContain("dev-only");
  });

  it("reflects an override", async () => {
    await runCommand(["set", "markets.au.status", "off", "--reason", "Pause"]);
    expect((await runCommand(["list-markets"])).out).toContain("au   off");
  });

  it("gives machine-readable output", async () => {
    const parsed = z
      .array(z.object({ market: z.string() }))
      .parse(JSON.parse((await runCommand(["list-markets", "--json"])).out));
    expect(parsed.map((row) => row.market)).toContain("in");
  });
});

describe("bad usage", () => {
  it.each([[[]], [["nope"]], [["doctor", "--bad-flag"]]])(
    "prints usage for %j",
    async (args) => {
      const result = await runCommand(args);
      expect(result.code).toBe(2);
      expect(result.err).toContain("Usage: pnpm ctl");
    }
  );
});

// Run the actual command, with no application secrets, as CI does.
function run(
  args: readonly string[],
  env: Readonly<Record<string, string>> = {}
) {
  return spawnSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "scripts/ctl.ts", ...args],
    { encoding: "utf8", env: { NODE_ENV: "production", ...env } }
  );
}

describe("the real process", () => {
  it(
    "passes doctor --file-only with no environment at all",
    { timeout: 30_000 },
    () => {
      const result = run(["doctor", "--file-only"]);
      expect(result.stdout).toContain("file config only");
      expect(result.status).toBe(0);
    }
  );

  it(
    "exits non-zero when a live market cannot resolve a required port",
    { timeout: 30_000 },
    () => {
      const result = run(["doctor"], {
        CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}',
      });
      expect(result.stderr).toContain("compliance.unmet_in_force");
      expect(result.status).toBe(1);
    }
  );

  it(
    "explains a market from the file and env alone",
    { timeout: 30_000 },
    () => {
      const result = run(["explain", "--market", "au", "--port", "llm"]);
      expect(result.stdout).toContain("openai: denied at market");
      expect(result.stdout).toContain("availability.missing_env");
      expect(result.status).toBe(0);
    }
  );
});

describe("internal list", () => {
  const env = { INTERNAL_SUBJECTS: "telegram:123456789" };

  it("shows who is listed, by hash, and what to set", async () => {
    const { code, out } = await runCommand(["internal", "list"], {
      env,
      production: false,
    });
    expect(code).toBe(0);
    expect(out).toContain("internal subjects: 1, 1 in effect");
    expect(out).toContain(`hash ${subjectHash("telegram", "123456789")}`);
    expect(out).not.toContain("123456789");
    expect(out).toContain("INTERNAL_SUBJECTS=<channel>:<id>");
    expect(out).toContain("pnpm telegram:poll --print-sender-ids");
    expect(out).toContain("markets.<id>.status internal");
    expect(out).toContain(
      "markets at status internal: none, so nobody is served this way yet"
    );
  });

  it("names the markets that serve them", async () => {
    const { out } = await runCommand(["internal", "list"], {
      env: {
        ...env,
        CONTROL_PLANE_OVERRIDES: '{"markets.in.status":"internal"}',
      },
      production: false,
    });
    expect(out).toContain("markets at status internal: in");
  });

  it("says so when it only judged this as production because nothing said otherwise", async () => {
    const unset = await runCommand(["internal", "list"], {
      env: { ...env, SUBJECT_HASH_KEY: "a-test-key" },
      production: true,
    });
    expect(unset.out).toContain("NODE_ENV=development");
    const stated = await runCommand(["internal", "list"], {
      env: { ...env, SUBJECT_HASH_KEY: "a-test-key", NODE_ENV: "production" },
      production: true,
    });
    expect(stated.out).not.toContain("NODE_ENV=development");
  });

  it("says when nobody is listed", async () => {
    const { code, out } = await runCommand(["internal", "list"], {
      production: false,
    });
    expect(code).toBe(0);
    expect(out).toContain("internal subjects: 0");
  });

  it("fails on a list that does not read, and repeats none of it", async () => {
    const { code, err } = await runCommand(["internal", "list"], {
      env: { INTERNAL_SUBJECTS: "telegram:1,+15551234567" },
      production: false,
    });
    expect(code).toBe(1);
    expect(err).toContain("entry 2");
    expect(err).not.toContain("5551234567");
  });

  it("in production, shows nobody in effect and the acknowledgement to set", async () => {
    const { code, out, err } = await runCommand(["internal", "list"], { env });
    expect(code).toBe(1);
    expect(out).toContain("1, 0 in effect");
    const line = /INTERNAL_SUBJECTS_ACK=(?<value>[a-f0-9]+)/u.exec(out);
    expect(line?.groups?.value).toBeDefined();
    expect(err).toContain("no acknowledgement");

    const acknowledged = await runCommand(["internal", "list"], {
      env: { ...env, INTERNAL_SUBJECTS_ACK: line?.groups?.value ?? "" },
    });
    expect(acknowledged.code).toBe(0);
    expect(acknowledged.out).toContain("1, 1 in effect");
  });

  it("refuses anything else", async () => {
    expect((await runCommand(["internal", "add"])).code).toBe(2);
  });
});

describe("doctor on internal subjects", () => {
  const list = { INTERNAL_SUBJECTS: "telegram:123456789" };

  it("refuses a list set in production with no acknowledgement", async () => {
    const { code, err } = await runCommand(["doctor"], { env: list });
    expect(code).toBe(1);
    expect(err).toContain("deployment.misconfigured");
    expect(err).toContain("INTERNAL_SUBJECTS");
    expect(err).not.toContain("123456789");
  });

  it("accepts it once this exact list is acknowledged", async () => {
    const { out } = await runCommand(["internal", "list"], { env: list });
    const ack = /INTERNAL_SUBJECTS_ACK=(?<value>[a-f0-9]+)/u.exec(out)?.groups
      ?.value;
    const { err } = await runCommand(["doctor"], {
      env: { ...list, INTERNAL_SUBJECTS_ACK: ack ?? "" },
    });
    expect(err).not.toContain("INTERNAL_SUBJECTS");
  });

  it("refuses a list that does not read, anywhere", async () => {
    const { code, err } = await runCommand(["doctor"], {
      env: { INTERNAL_SUBJECTS: "nonsense" },
      production: false,
    });
    expect(code).toBe(1);
    expect(err).toContain("INTERNAL_SUBJECTS");
  });

  it("does not look at the environment on --file-only", async () => {
    const { err } = await runCommand(["doctor", "--file-only"], { env: list });
    expect(err).not.toContain("INTERNAL_SUBJECTS");
  });
});

describe("telegram setup", () => {
  const token = "555666:ctl-test-token";
  const secret = "ctl-test-secret";
  const env = {
    TELEGRAM_BOT_TOKEN: token,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: secret,
  };
  let bot: FakeTelegram;

  beforeAll(async () => {
    bot = await startFakeTelegram(token);
  });

  beforeEach(() => {
    bot.reset();
  });

  afterAll(async () => {
    await bot.close();
  });

  async function setup(
    args: readonly string[] = [],
    over: Readonly<Record<string, string | undefined>> = env
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCtl(["telegram", "setup", ...args], {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: (name) => over[name],
      production: false,
      actor: "test-operator",
      database: undefined,
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      now: () => now,
      fetch: bot.fetch,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  const setCalls = () =>
    bot.calls.filter((call) => call.method.startsWith("set"));

  it("sets the name with (AI), and the description, about and commands from config", async () => {
    const { code, out } = await setup();
    expect(code).toBe(0);
    expect(out).toContain('name: "Old name" -> "UltraAgent (AI)"');
    expect(bot.profile.name).toBe("UltraAgent (AI)");
    expect(bot.profile.description).toBe(botProfile(controlPlane).description);
    expect(bot.profile.description).toContain("an AI agent, not a person");
    expect(bot.profile.short_description).toContain("an AI agent");
    expect(bot.profile.short_description.length).toBeLessThanOrEqual(120);
    expect(bot.profile.commands).toEqual(botProfile(controlPlane).commands);
  });

  it("changes nothing the second time, and says so", async () => {
    await setup();
    bot.calls.length = 0;
    const { code, out } = await setup();
    expect(code).toBe(0);
    expect(setCalls()).toEqual([]);
    expect(out).toContain("name: already set");
    expect(out).toContain("description: already set");
    expect(out).toContain("about: already set");
    expect(out).toContain("commands: already set");
    expect(out).toContain("Nothing to change.");
  });

  it("changes only what differs", async () => {
    await setup();
    bot.calls.length = 0;
    bot.profile.description = "something else";
    await setup();
    expect(setCalls().map((call) => call.method)).toEqual(["setMyDescription"]);
  });

  it("shows what it would change on a dry run, and changes nothing", async () => {
    const { code, out } = await setup(["--dry-run"]);
    expect(code).toBe(0);
    expect(out).toContain('name: "Old name" -> "UltraAgent (AI)"');
    expect(out).toContain("dry run: 4 to change, and nothing was changed.");
    expect(setCalls()).toEqual([]);
  });

  it("leaves the webhook alone unless told, and says how to work without one", async () => {
    const { out } = await setup();
    expect(bot.callsTo("setWebhook")).toEqual([]);
    expect(out).toContain("pnpm telegram:poll");
  });

  it("points Telegram at production with the secret and the updates it reads", async () => {
    const { code } = await setup([
      "--webhook",
      "https://agent.example.com/webhooks/telegram",
    ]);
    expect(code).toBe(0);
    expect(bot.profile.webhookUrl).toBe(
      "https://agent.example.com/webhooks/telegram"
    );
    expect(bot.profile.webhookSecret).toBe(secret);
    expect(bot.profile.allowedUpdates).toEqual([
      "message",
      "edited_message",
      "message_reaction",
      "callback_query",
      "my_chat_member",
      "business_connection",
      "business_message",
      "edited_business_message",
      "deleted_business_messages",
      // The stop under "Thinking…" (decision BD6).
      "stopped_message_generation",
      // How the bot's own polls stand, counts only (decision GR8).
      "poll",
    ]);
  });

  it.each([
    ["plain http", "http://agent.example.com/webhooks/telegram"],
    ["the wrong path", "https://agent.example.com/hook"],
    ["not an address", "not a url"],
  ])(
    "refuses %s as a webhook, before touching anything",
    async (_name, url) => {
      const { code } = await setup(["--webhook", url]);
      expect(code).toBe(2);
      expect(bot.calls).toEqual([]);
    }
  );

  it("will not set a webhook with no secret to protect it", async () => {
    const { code, err } = await setup(
      ["--webhook", "https://agent.example.com/webhooks/telegram"],
      { TELEGRAM_BOT_TOKEN: token }
    );
    expect(code).toBe(1);
    expect(err).toContain("TELEGRAM_WEBHOOK_SECRET_TOKEN");
    expect(bot.calls).toEqual([]);
  });

  it("asks for a token before anything else", async () => {
    const { code, err } = await setup([], {});
    expect(code).toBe(1);
    expect(err).toContain("TELEGRAM_BOT_TOKEN");
  });

  it("says plainly when Telegram refuses the token, and prints neither secret", async () => {
    const { code, out, err } = await setup([], {
      ...env,
      TELEGRAM_BOT_TOKEN: "555666:a-different-token",
    });
    expect(code).toBe(1);
    expect(err).toContain("refused the bot token");
    expect(`${out}${err}`).not.toContain("a-different-token");
    expect(`${out}${err}`).not.toContain(secret);
  });

  it("stops at a flood limit with how long to wait, and what came before it stands", async () => {
    bot.script("setMyDescription", floodReply(3600));
    const { code, err } = await setup();
    expect(code).toBe(1);
    expect(err).toContain("3600 seconds");
    expect(bot.profile.name).toBe("UltraAgent (AI)");
    expect(bot.profile.description).toBe("");
    expect(bot.callsTo("setMyCommands")).toEqual([]);
  });

  it("prints nothing secret on a success", async () => {
    const { out, err } = await setup([
      "--webhook",
      "https://agent.example.com/webhooks/telegram",
    ]);
    for (const secretValue of [token, secret, token.split(":")[1] ?? ""]) {
      expect(`${out}${err}`).not.toContain(secretValue);
    }
  });

  it("refuses anything else", async () => {
    const out: string[] = [];
    const code = await runCtl(["telegram", "launch"], {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: false,
      actor: "test-operator",
      database: undefined,
      print: (line) => out.push(line),
      printError: (line) => out.push(line),
      now: () => now,
    });
    expect(code).toBe(2);
  });
});

/**
 * A deployment from outside, as its ingress answers: our own routes with a page, and an empty 404
 * for what nobody outside may reach. `status` is what the workflow queue route answers. Every
 * answer says no-transform, as both Caddyfiles add it since LND11.
 */
function deploymentAnswering(status: number) {
  return (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.startsWith("/.well-known/workflow/")) {
      return Promise.resolve(new Response(null, { status }));
    }
    const closed =
      pathname.startsWith("/internal/") ||
      pathname === "/eve/v1/info" ||
      pathname.startsWith("/ops");
    const headers = { "cache-control": "no-store, no-transform" };
    return Promise.resolve(
      closed
        ? new Response(null, { status: 404, headers })
        : new Response("<p>ours</p>", { status: 200, headers })
    );
  };
}

describe("doctor --public-url", () => {
  async function doctorAgainst(status: number | "down") {
    const out: string[] = [];
    const errors: string[] = [];
    const code = await runCtl(
      ["doctor", "--file-only", "--public-url", "https://agent.example"],
      {
        file: controlPlane,
        registry: adapterRegistry,
        readEnv: () => undefined,
        production: false,
        actor: "test",
        database: undefined,
        print: (line) => out.push(line),
        printError: (line) => errors.push(line),
        now: () => now,
        fetch:
          status === "down"
            ? () => Promise.reject(new TypeError("fetch failed"))
            : deploymentAnswering(status),
      }
    );
    return { code, out: out.join("\n"), errors: errors.join("\n") };
  }

  it("is satisfied when the queue route is shut", async () => {
    const { code, out } = await doctorAgainst(404);
    expect(code).toBe(0);
    expect(out).toContain("queue route is shut");
    // And every kind of route answered as a phone, a vendor and a preview would meet it (RH8).
    expect(out).toContain(
      "reach.ok: Google's return, with its query opens from outside"
    );
    expect(out).toContain("reach.refused: the sweep is refused from outside");
  });

  it("fails when the queue route answers", async () => {
    const { code, errors } = await doctorAgainst(200);
    expect(code).toBe(1);
    expect(errors).toContain("deployment.flow_route_open");
  });

  it("does not take an unreachable deployment for a safe one", async () => {
    const { code, errors } = await doctorAgainst("down");
    expect(code).toBe(1);
    expect(errors).toContain("deployment.flow_route_unknown");
  });
});
