/**
 * `pnpm ctl alerts verdict` (TP-VERDICT-COLUMN, decision AA2): a founder's verdict on an alert
 * event, on the ledger first like `set`, refused when the ledger cannot take it, and each rule's
 * precision read from those verdicts with Wilson's interval. `alerts ack` and `unack` (decision
 * SQ7): a firing page acknowledged with a reason code and an expiry, on the ledger first. `alerts
 * replay AL1` (decision SQ1): the ledger's spend walked through AL1 both ways. Real commands on real
 * SQL (PGlite with the tree's schema) and the real ledger with test keys.
 */
import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { digestText } from "@core/proactive/operators";
import { alertPrecision } from "@core/telemetry/alerts";
import {
  opsAlertAcks,
  opsAlertEvents,
  opsAlertStates,
} from "@db/schema/alerts";
import { auditEvents, costLedger } from "@db/schema/audit";
import { alertVerdictCounts } from "@db/services/alerts";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-12T12:00:00.000Z");
const pair = generateKeyPairSync("ed25519");
const ledgerEnvironment = {
  AUDIT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  AUDIT_SIGNING_KEY: pair.privateKey
    .export({ format: "der", type: "pkcs8" })
    .subarray(-32)
    .toString("base64"),
  AUDIT_VERIFY_KEY: pair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64"),
};

async function runCommand(
  args: readonly string[],
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly production?: boolean;
  } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) =>
      new Map(Object.entries(options.env ?? ledgerEnvironment)).get(name),
    production: options.production ?? false,
    actor: "test-founder",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Pages the alert job wrote, as it writes them. */
async function pages(count: number, kind: "fired" | "cleared" = "fired") {
  return database
    .insert(opsAlertEvents)
    .values(
      Array.from({ length: count }, (_, index) => ({
        rule: "AL18",
        scope: "cell",
        kind,
        severity: "page" as const,
        at: new Date(now - (index + 1) * 60 * 60_000),
      }))
    )
    .returning({ id: opsAlertEvents.id });
}

async function verdictOf(id: string) {
  const [row] = await database
    .select({ verdict: opsAlertEvents.verdict })
    .from(opsAlertEvents)
    .where(eq(opsAlertEvents.id, id));
  return row?.verdict;
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.delete(opsAlertEvents);
});

describe("a founder's verdict on an alert event (TP-VERDICT-COLUMN)", () => {
  it("goes on the ledger first, then on the event, and 10 of 10 reads 72.2% to 100%", async () => {
    const ids = await pages(10);
    for (const { id } of ids) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One verdict at a time, as a founder gives them.
      const given = await runCommand([
        "alerts",
        "verdict",
        id,
        "real",
        "--reason",
        "jobs_were_failing",
      ]);
      expect(given.code).toBe(0);
      expect(given.out).toMatch(/^AL18 fired page in cell at .*: real\.$/u);
    }
    const rows = await database
      .select({ type: auditEvents.type, rule: auditEvents.rule })
      .from(auditEvents)
      .where(eq(auditEvents.type, "operator.alert_verdict"));
    expect(rows).toHaveLength(10);
    expect(rows.every((row) => row.rule === "AL18")).toBe(true);
    const [counts] = await alertVerdictCounts(database);
    expect(counts).toEqual({
      rule: "AL18",
      real: 10,
      falseAlarm: 0,
      unsure: 0,
    });
    const read = counts ? alertPrecision(counts) : undefined;
    expect(read?.low).toBeCloseTo(0.7225, 4);
    expect(read?.high).toBe(1);
    // The weekly digest's line, and the same reading in `pnpm ctl alerts`.
    expect(
      digestText({
        day: "2026-11-16",
        counts: {
          failedJobs: 0,
          failedTraces: [],
          brokenTurns: [],
          stopReasons: [],
          judgeRefused: 0,
          replyP90Ms: undefined,
          replies: 0,
          spentMicros: 0,
          accountsOverSpend: 0,
          spendAboveMicros: 500_000,
          unpricedCalls: 0,
          turns: 0,
          toolCalls: 0,
          topWork: [],
        },
        openIncidents: 0,
        alertPrecision: read ? [{ rule: "AL18", ...read }] : [],
      })
    ).toContain(
      "• Alert precision, from your verdicts: AL18 background jobs failing 100.0% real (72.2% to 100.0%, 10 verdicts)"
    );
    const shown = await runCommand(["alerts", "--since", "30d"]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(
      "AL18 real 10, false 0, unsure 0  precision 100.0% (72.2% to 100.0%, Wilson 95%)"
    );
    // Each event's id is printed, so a founder can give it a verdict.
    expect(shown.out).toContain(ids[0]?.id ?? "-");
  });

  it("says nothing of precision under 10 real or false, and leaves unsure out of it", async () => {
    const ids = await pages(12);
    for (const [index, { id }] of ids.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await runCommand([
        "alerts",
        "verdict",
        id,
        index < 3 ? "unsure" : index < 5 ? "false" : "real",
      ]);
    }
    const [counts] = await alertVerdictCounts(database);
    expect(counts).toEqual({ rule: "AL18", real: 7, falseAlarm: 2, unsure: 3 });
    expect(counts ? alertPrecision(counts) : "none").toBeUndefined();
    expect((await runCommand(["alerts"])).out).toContain(
      "precision after 10 real or false"
    );
  });

  it("replaces a verdict given again, and the ledger keeps both", async () => {
    const [page] = await pages(1);
    const id = page?.id ?? "";
    await runCommand(["alerts", "verdict", id, "real"]);
    const again = await runCommand(["alerts", "verdict", id, "false"]);
    expect(again.out).toMatch(/: false, was real\.$/u);
    expect(await verdictOf(id)).toBe("false");
    const rows = await database
      .select({ decision: auditEvents.decision })
      .from(auditEvents)
      .where(eq(auditEvents.type, "operator.alert_verdict"));
    expect(rows.map((row) => row.decision).slice(-2)).toEqual([
      "real",
      "false",
    ]);
  });

  it("refuses what is not a verdict, an event that is not there, and a cleared one", async () => {
    const [page] = await pages(1);
    const [cleared] = await pages(1, "cleared");
    const id = page?.id ?? "";
    expect((await runCommand(["alerts", "verdict", id, "maybe"])).code).toBe(2);
    expect((await runCommand(["alerts", "verdict", "AL18", "real"])).code).toBe(
      2
    );
    expect(
      (
        await runCommand([
          "alerts",
          "verdict",
          id,
          "real",
          "--reason",
          "two words",
        ])
      ).code
    ).toBe(2);
    expect((await runCommand(["alerts", "verdicts"])).code).toBe(2);
    const missing = await runCommand([
      "alerts",
      "verdict",
      "00000000-0000-4000-8000-000000000000",
      "real",
    ]);
    expect(missing.code).toBe(1);
    const clearedOne = await runCommand([
      "alerts",
      "verdict",
      cleared?.id ?? "",
      "real",
    ]);
    expect(clearedOne.code).toBe(1);
    expect(clearedOne.err).toContain("not a page");
    expect(await verdictOf(id)).toBeNull();
  });

  it("changes nothing when the ledger cannot take the verdict first", async () => {
    const [page] = await pages(1);
    const id = page?.id ?? "";
    // A production shell with no ledger keys: the founders' AL9 of 12 November, on purpose.
    const refused = await runCommand(["alerts", "verdict", id, "real"], {
      env: {},
      production: true,
    });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      "could not be put on the ledger first, so nothing was changed"
    );
    expect(await verdictOf(id)).toBeNull();
  });
});

describe("an acknowledged page (decision SQ7)", () => {
  const firingSince = new Date(now - 3 * 60 * 60_000);

  beforeEach(async () => {
    await database.delete(opsAlertAcks);
    await database.delete(opsAlertStates);
    await database.insert(opsAlertStates).values([
      {
        rule: "AL9",
        scope: "metric:audit.unrecorded",
        firing: "page",
        since: firingSince,
        lastPagedAt: firingSince,
        value: 3,
        evaluatedAt: new Date(now),
      },
      {
        rule: "AL3",
        scope: "cell",
        firing: "ticket",
        since: firingSince,
        evaluatedAt: new Date(now),
      },
    ]);
  });

  async function acks() {
    return database.select().from(opsAlertAcks);
  }

  it("goes on the ledger first, then holds that firing until its time, and shows beside it", async () => {
    const given = await runCommand([
      "alerts",
      "ack",
      "AL9",
      "metric:audit.unrecorded",
      "--reason",
      "session_reads",
      "--for",
      "26h",
    ]);
    expect(given.code).toBe(0);
    expect(given.out).toContain(
      "AL9 in metric:audit.unrecorded acknowledged until 2026-11-13T14:00:00.000Z (session_reads)"
    );
    const [ack] = await acks();
    expect(ack).toMatchObject({
      rule: "AL9",
      scope: "metric:audit.unrecorded",
      reason: "session_reads",
      firingSince,
      until: new Date(now + 26 * 60 * 60_000),
      liftedAt: null,
    });
    const rows = await database
      .select({ rule: auditEvents.rule, decision: auditEvents.decision })
      .from(auditEvents)
      .where(eq(auditEvents.type, "operator.alert_ack"));
    expect(rows).toEqual([{ rule: "AL9", decision: "acknowledged" }]);
    const shown = await runCommand(["alerts"]);
    expect(shown.out).toContain(
      "(acknowledged until 2026-11-13T14:00:00.000Z, session_reads)"
    );
  });

  it("is taken back on the ledger, and only where one holds", async () => {
    await runCommand([
      "alerts",
      "ack",
      "AL9",
      "metric:audit.unrecorded",
      "--reason",
      "session_reads",
      "--for",
      "6h",
    ]);
    const lifted = await runCommand([
      "alerts",
      "unack",
      "AL9",
      "metric:audit.unrecorded",
      "--reason",
      "cause_fixed",
    ]);
    expect(lifted.code).toBe(0);
    expect((await acks())[0]?.liftedAt).toEqual(new Date(now));
    const again = await runCommand([
      "alerts",
      "unack",
      "AL9",
      "metric:audit.unrecorded",
      "--reason",
      "cause_fixed",
    ]);
    expect(again.code).toBe(1);
    const decisions = await database
      .select({ decision: auditEvents.decision })
      .from(auditEvents)
      .where(eq(auditEvents.type, "operator.alert_ack"));
    expect(decisions.map((row) => row.decision).slice(-2)).toEqual([
      "acknowledged",
      "lifted",
    ]);
  });

  it("refuses what is not paging, a reason that is not a code, and a time past a week, changing nothing", async () => {
    const ack = (...extra: string[]) => runCommand(["alerts", "ack", ...extra]);
    // A ticket is never said again, and a rule not firing has nothing to acknowledge.
    expect(
      (await ack("AL3", "cell", "--reason", "x", "--for", "1h")).code
    ).toBe(1);
    expect(
      (
        await ack(
          "AL8",
          "metric:card.guard_hit",
          "--reason",
          "x",
          "--for",
          "1h"
        )
      ).code
    ).toBe(1);
    for (const usage of [
      ["AL9", "metric:audit.unrecorded", "--for", "1h"],
      [
        "AL9",
        "metric:audit.unrecorded",
        "--reason",
        "two words",
        "--for",
        "1h",
      ],
      ["AL9", "metric:audit.unrecorded", "--reason", "x", "--for", "8d"],
      ["AL9", "metric:audit.unrecorded", "--reason", "x", "--for", "soon"],
      ["AL99", "metric:audit.unrecorded", "--reason", "x", "--for", "1h"],
      ["AL9", "person:61400000042", "--reason", "x", "--for", "1h"],
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One refusal at a time.
      expect((await ack(...usage)).code).toBe(2);
    }
    expect(await acks()).toEqual([]);
  });

  it("changes nothing when the ledger cannot take it first", async () => {
    const refused = await runCommand(
      [
        "alerts",
        "ack",
        "AL9",
        "metric:audit.unrecorded",
        "--reason",
        "session_reads",
        "--for",
        "26h",
      ],
      { env: {}, production: true }
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      "could not be put on the ledger first, so nothing was changed"
    );
    expect(await acks()).toEqual([]);
  });
});

describe("AL1 replayed over the ledger's spend (decision SQ1)", () => {
  beforeEach(async () => {
    await database.delete(costLedger);
  });

  it("walks each budgeted market both ways and prints pages a day", async () => {
    // Three days of $0.20 an hour in India, with two jobs landing in one hour each evening.
    const rows = Array.from({ length: 3 * 24 }, (_, back) => ({
      market: "in",
      adapter: "openai",
      port: "llm",
      kind: "model",
      costMicros: back % 24 === 5 ? 500_000 : 200_000,
      at: new Date(now - back * 60 * 60_000 - 30 * 60_000),
    }));
    await database.insert(costLedger).values(rows);
    const replayed = await runCommand([
      "alerts",
      "replay",
      "AL1",
      "--since",
      "2d",
      "--market",
      "in",
    ]);
    expect(replayed.code).toBe(0);
    const line = replayed.out
      .split("\n")
      .find((each) => each.startsWith("in "));
    const [built, paced] = [
      ...(line ?? "").matchAll(/\((\d+)(?: pages)?\)/gu),
    ].map((match) => Number(match[1]));
    expect(built).toBeGreaterThan(0);
    expect(paced).toBe(0);
    expect(line).toContain("100% fewer");
    expect((await runCommand(["alerts", "replay", "AL4"])).code).toBe(2);
  });
});

// The tree's schema on PGlite takes a while on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
