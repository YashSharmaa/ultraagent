/**
 * Who a ctl command names on the record (cold audit 347). In production a command that records
 * who ran it (a set, a sign-off, an audited read) is refused until CTL_ACTOR names the operator,
 * since the login there is the container's own user ("node"); a command that records nobody still
 * runs, and so does every command on a development machine, where the login is the operator's.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { listControlPlaneAudit } from "@db/services/control-plane";
import { processEnvironment } from "@shared/environment/process";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});
beforeEach(async () => {
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
});
afterAll(async () => {
  await client.close();
});

async function run(
  args: readonly string[],
  options: {
    readonly production: boolean;
    readonly named: boolean;
    /** NODE_ENV as the process has it: a deployment's image sets "production". */
    readonly nodeEnv?: string;
  }
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => (name === "NODE_ENV" ? options.nodeEnv : undefined),
    production: options.production,
    actor: options.named ? "asha" : "node",
    actorFromLogin: !options.named,
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => Date.parse("2026-11-19T12:00:00Z"),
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

describe("the operator a ctl command names (cold audit 347)", () => {
  it("refuses a production write with no CTL_ACTOR, and changes nothing", async () => {
    const result = await run(setImessageOff, {
      production: true,
      named: false,
      nodeEnv: "production",
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain("CTL_ACTOR");
    expect(await listControlPlaneAudit(database)).toEqual([]);
  });

  it("still runs a production read that records nobody", async () => {
    const result = await run(["get", "markets.au.status"], {
      production: true,
      named: false,
      nodeEnv: "production",
    });
    expect(result.code).toBe(0);
    expect(result.err).not.toContain("CTL_ACTOR");
  });

  it("is named by the production doctor, which still runs", async () => {
    const unnamed = await run(["doctor", "--production"], {
      production: true,
      named: false,
      nodeEnv: "production",
    });
    expect(unnamed.out).toContain("CTL_ACTOR is not set");
    expect(unnamed.err).not.toContain("Set CTL_ACTOR");
    const named = await run(["doctor", "--production"], {
      production: true,
      named: true,
      nodeEnv: "production",
    });
    expect(named.out).not.toContain("CTL_ACTOR");
  });

  it("names the operator CTL_ACTOR gives in production", async () => {
    const result = await run(setImessageOff, {
      production: true,
      named: true,
      nodeEnv: "production",
    });
    expect(result.code).toBe(0);
    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      actor: "asha",
    });
  });

  it("keeps working on a development machine, under the login's own name", async () => {
    const result = await run(setImessageOff, {
      production: false,
      named: false,
    });
    expect(result.code).toBe(0);
    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      actor: "node",
    });
  });

  // A developer's machine: `pnpm ctl` there has no NODE_ENV, which the plane reads as production
  // (fail closed), but the login is the operator's own, so it runs as it did before 347.
  it("keeps working on a developer's own machine, where NODE_ENV is unset", async () => {
    const write = await run(setImessageOff, {
      production: true,
      named: false,
    });
    expect(write.err).not.toContain("CTL_ACTOR");
    expect(write.code).toBe(0);
    expect((await listControlPlaneAudit(database))[0]).toMatchObject({
      actor: "node",
    });
    const doctor = await run(["doctor", "--production"], {
      production: true,
      named: false,
    });
    expect(doctor.out).not.toContain("CTL_ACTOR is not set");
  });
});

/**
 * The real command line, as `pnpm ctl` runs it in a container: NODE_ENV=production, and CTL_ACTOR
 * set or not (B2V11). Only PATH and a home of its own are passed, so no env file or key is read;
 * `--file-only` keeps it off any database.
 */
function realCtl(actor: string | undefined) {
  const home = mkdtempSync(join(tmpdir(), "ctl-actor-"));
  const base = {
    PATH: processEnvironment().PATH ?? "",
    HOME: home,
    NODE_ENV: "production",
  } satisfies NodeJS.ProcessEnv;
  const env = actor === undefined ? base : { ...base, CTL_ACTOR: actor };
  const ran = spawnSync(
    "node_modules/.bin/tsx",
    ["scripts/ctl.ts", ...setImessageOff, "--file-only"],
    { env, encoding: "utf8" }
  );
  return { failed: ran.status !== 0, err: ran.stderr };
}

describe("the real command line's operator (cold audit 347, B2V11)", () => {
  // A process of its own, started cold by tsx: measured at 2 to 4 s here, so 30 s is stated.
  it(
    "is refused in production with no CTL_ACTOR, and not refused for that once it is set",
    { timeout: 30_000 },
    () => {
      const unnamed = realCtl(undefined);
      expect(
        unnamed.err,
        "the real pnpm ctl wrote a production change with no CTL_ACTOR, naming the container's login"
      ).toContain("Set CTL_ACTOR to your own name first");
      expect(unnamed.failed).toBe(true);
      const named = realCtl("asha");
      expect(named.err).not.toContain("Set CTL_ACTOR to your own name first");
    }
  );
});
