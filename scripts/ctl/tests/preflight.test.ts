/**
 * `pnpm ctl doctor --production`: every key and sign-off still missing, named. What would stop a
 * server stops it, and what only keeps a market shut does not. On real SQL, with the real config.
 */
import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // What `pnpm exec bootstrap` makes, as far as the preflight looks.
  await client.exec(
    "CREATE SCHEMA workflow; CREATE TABLE workflow.workflow_runs (id text);"
  );
});

afterAll(async () => {
  await client.close();
});

/** Everything `scripts/deployment-keys.mjs` makes, and what compose sets. Only ever fixtures. */
function ledgerKeys() {
  const { stdout } = spawnSync(process.execPath, [
    "scripts/deployment-keys.mjs",
  ]);
  return Object.fromEntries(
    String(stdout)
      .trim()
      .split("\n")
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      })
  );
}

const made = ledgerKeys();
const everything = {
  ...made,
  DATABASE_URL: "postgresql://agent:fixture@postgres:5432/agent",
  DATABASE_URL_UNPOOLED: "postgresql://agent:fixture@postgres:5432/agent",
  BETTER_AUTH_URL: "https://agent.example",
  WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
  WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
  WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
  EVE_TELEMETRY_DISABLED: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};

async function preflight(
  env: Readonly<Record<string, string>>,
  options: { readonly withoutDatabase?: boolean; readonly args?: string[] } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(
    ["doctor", "--production", ...(options.args ?? [])],
    {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: (name) => env[name],
      // Judged as production whatever this shell is, which is what the flag is for.
      production: false,
      actor: "test-operator",
      database: options.withoutDatabase ? undefined : database,
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      now: () => now,
    }
  );
  return { code, out: `${out.join("\n")}\n${err.join("\n")}` };
}

describe("with nothing set", () => {
  it("stops, and names every key and the database", async () => {
    const { code, out } = await preflight({}, { withoutDatabase: true });
    expect(code).toBe(1);
    for (const name of [
      "DATABASE_URL",
      "DATABASE_URL_UNPOOLED",
      "BETTER_AUTH_URL",
      "BETTER_AUTH_SECRET",
      "SECRET_ENCRYPTION_KEY",
      "SUBJECT_HASH_KEY",
      "MESSAGING_SWEEP_SECRET",
      "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS",
      "WORKFLOW_POSTGRES_WORKER_CONCURRENCY",
      "WORKFLOW_POSTGRES_MAX_POOL_SIZE",
      "EVE_TELEMETRY_DISABLED",
      "AUDIT_MASTER_KEY",
      "AUDIT_SIGNING_KEY",
    ]) {
      expect(out).toContain(name);
    }
    expect(out).toContain("This deployment cannot start");
  });
});

describe("with what compose gives it", () => {
  it("can start, because what is left only keeps a market shut", async () => {
    const { code, out } = await preflight(everything);
    expect(out).toContain("This deployment can start");
    expect(code).toBe(0);
  });

  it("names every sign-off, key and attestation the next wave still needs, with --all (RLG1)", async () => {
    const { out } = await preflight(everything, { args: ["--all"] });
    expect(out).toContain("before us can open:");
    expect(out).toContain("before ca can open:");
    expect(out).toMatch(
      /missing sign-off: us-[\w-]+\/[\w-]+: pnpm ctl signoff --obligation/u
    );
    expect(out).toContain("missing key: OPENAI_API_KEY, for openai (llm).");
    expect(out).toContain("missing key: TELEGRAM_BOT_TOKEN");
    expect(out).toContain("missing attestation:");
    expect(out).toContain("research readings for counsel");
  });

  it("counts them without --all, in one line that says how to list them (RLG1)", async () => {
    const { out } = await preflight(everything);
    expect(out).not.toContain("before us can open:");
    expect(out).toMatch(
      /^[\d,]+ notes that stop nothing, before \d+ markets can open: [\d,]+ missing keys of adapters, [\d,]+ sign-offs/mu
    );
    expect(out).toContain("`pnpm ctl doctor --production --all` lists them");
  });

  it("stops naming a key once it is there", async () => {
    const { out } = await preflight(
      {
        ...everything,
        OPENAI_API_KEY: "a-fixture",
      },
      { args: ["--all"] }
    );
    expect(out).not.toContain("OPENAI_API_KEY");
  });

  it("can be asked about one market, and only says that one", async () => {
    const { out } = await preflight(everything, { args: ["--market", "in"] });
    expect(out).toContain("before in can open:");
    expect(out).not.toContain("before us can open:");
  });

  it("prints none of the keys it was given", async () => {
    const { out } = await preflight(everything);
    for (const value of Object.values(made)) {
      expect(out).not.toContain(value);
    }
  });

  it("gives a person or a script the same thing as data", async () => {
    const { code, out } = await preflight(everything, { args: ["--json"] });
    expect(code).toBe(0);
    expect(out).toContain('"kind": "signoff"');
    expect(out).toContain('"stops": false');
  });
});

describe("what it asks of a database", () => {
  it("says when the workflow world is not there, and stops", async () => {
    await client.exec(
      "ALTER TABLE workflow.workflow_runs RENAME TO other_runs"
    );
    try {
      const { code, out } = await preflight(everything);
      expect(code).toBe(1);
      expect(out).toContain("pnpm exec bootstrap");
    } finally {
      await client.exec(
        "ALTER TABLE workflow.other_runs RENAME TO workflow_runs"
      );
    }
  });

  it("only notes a database ahead of this image, a rollback, and stops one behind (cold audit 150)", async () => {
    // One more migration than this image has on disk: what a database reads like after a release
    // is rolled back. Migrations stay compatible, so the older image can run.
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('from-a-later-release', 0)"
    );
    try {
      const ahead = await preflight(everything);
      expect(ahead.out).toMatch(
        /The database is 1 migration ahead of this image \(a rollback\)/u
      );
      expect(ahead.out).not.toContain("pnpm db:migrate");
      expect(ahead.code).toBe(0);
    } finally {
      await client.query(
        "DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'from-a-later-release'"
      );
    }
    const [last] = (
      await client.query<{ id: number; hash: string; created_at: string }>(
        "DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations) RETURNING id, hash, created_at"
      )
    ).rows;
    try {
      const behind = await preflight(everything);
      expect(behind.code).toBe(1);
      expect(behind.out).toContain("pnpm db:migrate");
    } finally {
      if (last)
        await client.query(
          "INSERT INTO drizzle.__drizzle_migrations (id, hash, created_at) VALUES ($1, $2, $3)",
          [last.id, last.hash, last.created_at]
        );
    }
  });

  it("says when migrations have not run, and stops", async () => {
    const empty = new PGlite();
    const out: string[] = [];
    const code = await runCtl(["doctor", "--production"], {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: (name) => new Map(Object.entries(everything)).get(name),
      production: false,
      actor: "test-operator",
      database: drizzle(empty),
      print: (line) => out.push(line),
      printError: (line) => out.push(line),
      now: () => now,
    });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("pnpm db:migrate");
    await empty.close();
  });
});

/** A moment this long before now, as the doctor reads it. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("what runs every deletion's second pass (cold audit 29)", () => {
  it("stops a deployment whose sweep runs while the deletions' second pass has stopped", async () => {
    const minute = 60_000;
    await client.query(
      "INSERT INTO schedule_runs (name, last_run_at) VALUES ('messaging-sweep', $1), ('erasure-late-rows', $2)",
      [ago(minute), ago(3 * 60 * minute)]
    );
    try {
      const stale = await preflight(everything);
      expect(
        stale.out,
        "a host routing the sweep and not the second pass passed the doctor"
      ).toContain("erasure-late-rows");
      expect(stale.code).toBe(1);
      await client.query(
        "UPDATE schedule_runs SET last_run_at = $1 WHERE name = 'erasure-late-rows'",
        [ago(minute)]
      );
      expect((await preflight(everything)).out).not.toContain(
        "erasure-late-rows"
      );
    } finally {
      await client.exec("DELETE FROM schedule_runs");
    }
  });

  it("only notes a second pass that has not run yet, as for the sweep", async () => {
    await client.query(
      "INSERT INTO schedule_runs (name, last_run_at) VALUES ('messaging-sweep', $1)",
      [new Date(Date.now() - 60_000).toISOString()]
    );
    try {
      const fresh = await preflight(everything);
      expect(fresh.out).toContain("erasure-late-rows");
      expect(fresh.code).toBe(0);
    } finally {
      await client.exec("DELETE FROM schedule_runs");
    }
  });
});
