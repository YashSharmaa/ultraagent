/**
 * `pnpm ctl doctor --production` on a plane shaped like a tunnelled host's of 7 December 2026
 * (decisions RLG1 and RLG2): the markets at `internal`, their data policy widened by
 * deploy/au-host/derive.ts, and one more market, et, at `internal` whose data policy the server's
 * settings did not widen, so the backup target in India stops the deployment. What stops it comes
 * first and again last, names the market, the decision and what clears it, and the thousands of
 * notes before markets open are counted, not listed, unless `--all` asks for them. The exit code and
 * every item's `stops` are what they were.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { runCtl } from "../commands";
import { stoppingHeading } from "../preflight";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-12-07T12:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await client.exec(
    "CREATE SCHEMA workflow; CREATE TABLE workflow.workflow_runs (id text);"
  );
});

afterAll(async () => {
  await client.close();
});

/** What `scripts/deployment-keys.mjs` makes, and what compose sets. Only ever fixtures. */
function deploymentKeys() {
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

/**
 * The server's settings as derive.ts wrote them that evening: the markets at `internal` and the cell
 * au-1. Two things it writes today did not exist yet and are taken out: et's own keys (CBA5) and
 * the cell's allowance for places at internal (CBA9). With either, et's data would rest in the
 * cell's own places and nothing would stop.
 */
function derivedThatEvening() {
  const settings = z.looseObject({ cell: z.looseObject({}) }).parse(
    JSON.parse(
      execFileSync("node_modules/.bin/tsx", ["deploy/au-host/derive.ts"], {
        encoding: "utf8",
      })
    )
  );
  const withoutEt = Object.fromEntries(
    Object.entries(settings).filter(([key]) => !key.startsWith("markets.et."))
  );
  return JSON.stringify({
    ...withoutEt,
    cell: { ...settings.cell, placesAtInternal: false },
  });
}
const derived = derivedThatEvening();

const env = {
  ...deploymentKeys(),
  DATABASE_URL: "postgresql://agent:fixture@postgres:5432/agent",
  DATABASE_URL_UNPOOLED: "postgresql://agent:fixture@postgres:5432/agent",
  BETTER_AUTH_URL: "https://agent.example",
  WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
  WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
  WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
  EVE_TELEMETRY_DISABLED: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  CONTROL_PLANE_OVERRIDES: derived,
};
const readEnv = (name: string) => new Map(Object.entries(env)).get(name);

const etMarket = z
  .looseObject({ status: z.string() })
  .parse(controlPlane.markets.et);

/** The file, with et at internal, as the database row of that evening put it. */
function tonightPlane() {
  const et = controlPlane.markets.et;
  if (!et) throw new Error("the plane has no et market");
  return {
    ...controlPlane,
    markets: { ...controlPlane.markets, et: { ...et, status: "internal" } },
  } satisfies ControlPlane;
}
const tonight = tonightPlane();

/** No metadata service answers: the tunnelled host is no droplet. */
const noMetadata: typeof fetch = () =>
  Promise.reject(new Error("no metadata service"));

async function preflight(
  file: ControlPlane,
  args: readonly string[] = [],
  read: (name: string) => string | undefined = readEnv
) {
  const out: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCtl(["doctor", "--production", ...args], {
    file,
    registry: adapterRegistry,
    readEnv: read,
    production: false,
    actor: "test-operator",
    database,
    print: (line) => {
      out.push(line);
      stdout.push(line);
    },
    printError: (line) => {
      out.push(line);
      stderr.push(line);
    },
    now: () => now,
    fetch: noMetadata,
  });
  return {
    code,
    lines: out.join("\n").split("\n"),
    stdout: stdout.join("\n").split("\n"),
    stderr: stderr.join("\n"),
  };
}

describe("a market at internal whose data policy does not allow the backup's place (RLG1, RLG2)", () => {
  it("is not et's own state in the file: the test opens it as the database row did", () => {
    expect(etMarket.status).not.toBe("internal");
  });

  it("stops, and says what stops first and last: the market, the decision and the remedy", async () => {
    const { code, lines } = await preflight(tonight);
    expect(code).toBe(1);
    const heading = `${stoppingHeading} (1):`;
    // First, before anything else is said.
    expect(lines[0]).toBe(heading);
    expect(lines[1]).toMatch(
      /^ {2}1\. host, market et, decision RBB3: Backup target "off-host" keeps copies in country:IN, which market et \(at internal\) does not allow at rest/u
    );
    expect(lines[2]).toContain(
      "     remedy: this server's settings do not let market et keep data in country:IN"
    );
    expect(lines[2]).toContain("`host.sh derive`");
    expect(lines[2]).toContain(
      '`pnpm ctl set markets.et.status waitlist --reason "..."`'
    );
    // Again last, beside the verdict, which says where the items are.
    const last = lines.lastIndexOf(heading);
    expect(last).toBeGreaterThan(3);
    expect(lines.slice(last + 1, last + 3)).toEqual(lines.slice(1, 3));
    expect(lines.at(-1)).toBe(
      "This deployment cannot start: 1 to fix, each named in the block above."
    );
  });

  it("counts the notes before markets open, and lists them only with --all", async () => {
    const counted = await preflight(tonight);
    const summary = counted.lines.filter((line) =>
      line.includes("notes that stop nothing, before")
    );
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatch(
      /^[\d,]+ notes that stop nothing, before \d+ markets can open: [\d,]+ missing keys of adapters, [\d,]+ sign-offs/u
    );
    expect(summary[0]).toContain("`pnpm ctl doctor --production --all`");
    expect(
      counted.lines.some((line) => /^before \S+ can open:$/u.test(line))
    ).toBe(false);
    expect(counted.lines.length).toBeLessThan(40);
    const listed = await preflight(tonight, ["--all"]);
    expect(listed.code).toBe(1);
    expect(listed.lines).toContain("before et can open:");
    expect(listed.lines.length).toBeGreaterThan(counted.lines.length + 100);
    // The count is what --all lists.
    const from = listed.lines.findIndex((line) =>
      /^before \S+ can open:$/u.test(line)
    );
    const to = listed.lines.findIndex((line) =>
      line.startsWith("These are research readings")
    );
    const notes = listed.lines
      .slice(from, to)
      .filter((line) => /^ {2}[a-z]/u.test(line));
    const total = Number(
      (/^([\d,]+) notes/u.exec(summary[0] ?? "")?.[1] ?? "").replaceAll(",", "")
    );
    expect(notes.length).toBe(total);
  });

  it("gives --json the same split, with every item's stops as it was", async () => {
    const { code, lines } = await preflight(tonight, ["--json"]);
    expect(code).toBe(1);
    const data = z
      .object({
        stopping: z.array(
          z.looseObject({
            stops: z.literal(true),
            market: z.string().optional(),
            decision: z.string().optional(),
            remedy: z.string().optional(),
          })
        ),
        notes: z.array(z.looseObject({ stops: z.literal(false) })),
      })
      .parse(JSON.parse(lines.join("\n")));
    expect(data.stopping.map((item) => [item.market, item.decision])).toEqual([
      ["et", "RBB3"],
    ]);
    expect(data.stopping[0]?.remedy).toContain("markets.et.status waitlist");
    expect(data.notes.length).toBeGreaterThan(100);
  });

  it("gives --ledger what stops it alone on standard output, and the report on standard error (RLG15)", async () => {
    const { code, stdout, stderr } = await preflight(tonight, ["--ledger"]);
    expect(code).toBe(1);
    const plain = await preflight(tonight);
    expect(stderr).toBe(plain.lines.join("\n"));
    // The block the report opens with, and nothing else.
    expect(stdout).toEqual([...plain.lines.slice(0, 3), ""]);
  });

  it("names a doctor's finding in --ledger by its code alone, since its words can quote what it was given (RLG15)", async () => {
    // An override whose path is refused: the doctor quotes the path, which here is a planted value.
    const planted = "sk_live_PLANTED_7c1f0a2e9b";
    const overrides = {
      ...z.record(z.string(), z.unknown()).parse(JSON.parse(derived)),
      [`markets.${planted}.status`]: "live",
    };
    const read = (name: string) =>
      name === "CONTROL_PLANE_OVERRIDES"
        ? JSON.stringify(overrides)
        : readEnv(name);
    const { code, stdout, stderr } = await preflight(
      tonight,
      ["--ledger"],
      read
    );
    expect(code).toBe(1);
    expect(stderr).toContain(planted);
    expect(stdout.join("\n")).not.toContain(planted);
    expect(
      stdout.some((line) =>
        /^ {2}\d+\. doctor: the doctor's finding overrides\.rejected, in full on the terminal\.$/u.test(
          line
        )
      )
    ).toBe(true);
  });

  it("starts once the server's settings allow it, and says nothing stops it, first", async () => {
    const { code, lines } = await preflight(controlPlane);
    expect(code).toBe(0);
    expect(lines[0]).toBe(`${stoppingHeading}: nothing.`);
    expect(lines.at(-1)).toBe(
      "This deployment can start. Anything above stops a market and not the server."
    );
  });
});
