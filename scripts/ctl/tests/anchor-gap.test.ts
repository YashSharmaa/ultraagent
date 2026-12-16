/**
 * `pnpm ctl audit anchor-gap` on a throwaway ledger left exactly as the founders' cell was left
 * (decision HKB2): checkpoint 3 recorded as sent, its copy in another tree's folder, and the
 * checkpoints either side of it in the bot's own. Verify fails before the record and passes after
 * it, naming the checkpoint every time; the record is itself a row on the ledger, signed by the
 * next checkpoint like any other; and nothing it cannot prove is recorded.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { anchorKeyFor } from "@core/audit/chain";
import {
  auditCheckpointAnchors,
  auditCheckpoints,
  auditEvents,
} from "@db/schema/audit";
import {
  anchorDocument,
  bodyOfCheckpoint,
  writeCheckpoint,
} from "@db/services/audit/checkpoint";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const pair = generateKeyPairSync("ed25519");
const ledgerEnvironment = {
  AUDIT_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
  AUDIT_SIGNING_KEY: pair.privateKey
    .export({ format: "der", type: "pkcs8" })
    .subarray(-32)
    .toString("base64"),
  AUDIT_VERIFY_KEY: pair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64"),
};
const botFolder = mkdtempSync(join(tmpdir(), "anchor-gap-bot-"));
const otherFolder = mkdtempSync(join(tmpdir(), "anchor-gap-other-"));
const cell = controlPlane.cell.id;
let clock = Date.parse("2026-11-09T09:00:00.000Z");
const now = () => clock;
const ctl = { market: "deployment", signal: new AbortController().signal };
const { keyring } = readAuditKeyring(
  (name) => new Map(Object.entries(ledgerEnvironment)).get(name),
  false
);

async function ctlRun(args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) =>
      new Map(
        Object.entries({ ...ledgerEnvironment, AUDIT_ANCHOR_DIR: botFolder })
      ).get(name),
    production: false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** An hour passes, and something happens in it. */
async function anHour() {
  clock += 60 * 60 * 1000;
  await appendAuditEvent(
    database,
    {
      type: "connector.read",
      actor: { kind: "agent" },
      subject: "9".repeat(32),
      market: "us",
    },
    { keyring, now }
  );
}

/**
 * What main's writer did for the other server's process: sign, put the copy in its own folder,
 * and record it as sent. The writer now refuses that store, so the old outcome is set by hand.
 */
async function strayCheckpoint() {
  if (!keyring) throw new Error("No keyring.");
  const written = await writeCheckpoint(database, {
    keyring,
    anchor: undefined,
    cell,
    now,
    ctl,
  });
  const [row] = await database
    .select()
    .from(auditCheckpoints)
    .where(eq(auditCheckpoints.seq, written.seq));
  if (!row) throw new Error("No checkpoint.");
  const key = anchorKeyFor(cell, row.seq);
  // Where the local store in the other tree put it: its own folder, read-only (adapters/anchor/local-file).
  const path = join(otherFolder, key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, anchorDocument(bodyOfCheckpoint(row), row.signature), {
    flag: "wx",
    mode: 0o444,
  });
  await database
    .insert(auditCheckpointAnchors)
    .values({ checkpointSeq: row.seq, adapter: "local-file", key });
  return row.seq;
}

const gap = (seq: number, extra: readonly string[] = []) =>
  ctlRun([
    "audit",
    "anchor-gap",
    String(seq),
    "--by",
    "Test Operator",
    "--reason",
    "anchor_in_another_store",
    ...extra,
  ]);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("audit anchor-gap", () => {
  it("fails verify at the lost copy, records it on the ledger, and passes after, naming it", async () => {
    for (let hour = 0; hour < 2; hour += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      await anHour();
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      expect((await ctlRun(["audit", "checkpoint"])).out).toContain("anchored");
    }
    await anHour();
    const lost = await strayCheckpoint();
    expect(lost).toBe(3);
    await anHour();
    const fourth = await ctlRun(["audit", "checkpoint"]);
    expect(fourth.out).toContain("checkpoint 4: 1 chains moved, anchored");

    const before = await ctlRun(["audit", "verify"]);
    expect(before.code).toBe(1);
    expect(before.err).toContain("error: anchor_missing");
    expect(before.err).toContain("checkpoint=3");
    expect(before.out).toContain("failed");

    // Nothing is recorded without who, a code for why, or a checkpoint whose copy is there.
    expect(
      (await ctlRun(["audit", "anchor-gap", "3", "--reason", "x"])).code
    ).toBe(2);
    expect((await gap(3, ["--reason", "two words"])).code).toBe(2);
    const present = await gap(4);
    expect(present.code).toBe(1);
    expect(present.err).toContain("nothing is missing");

    const recorded = await gap(3);
    expect(recorded.err).toBe("");
    expect(recorded.code).toBe(0);
    expect(recorded.out).toContain(
      `missing: ${anchorKeyFor(cell, 3)} in local-file, which this database recorded as sent to local-file`
    );
    expect(recorded.out).toContain("held by: checkpoint 4");

    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "audit.anchor_gap_recorded"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: "operator",
      rule: `anchor:${cell}:3`,
      adapter: "local-file",
      reasonCode: "anchor_in_another_store",
      itemCount: 1,
      tier: "R60",
    });
    // Who, as a keyed hash and never the name.
    expect(rows[0]?.actorRef).toMatch(/^[a-f0-9]{16,64}$/u);
    expect(JSON.stringify(rows[0])).not.toContain("Test Operator");

    const after = await ctlRun(["audit", "verify"]);
    expect(after.err).toBe("");
    expect(after.code).toBe(0);
    expect(after.out).toContain("warning: anchor_gap_recorded");
    expect(after.out).toContain("checkpoint=3");
    expect(after.out).toContain("ok");

    // Once only, and the record is pinned by the next checkpoint like any row.
    expect((await gap(3)).err).toContain("on the ledger already");
    await anHour();
    expect((await ctlRun(["audit", "checkpoint"])).out).toContain(
      "checkpoint 5:"
    );
    const later = await ctlRun(["audit", "verify"]);
    expect(later.code).toBe(0);
    expect(later.out).toContain("checkpoint=3");
  });

  it("cannot hide a row changed under the checkpoint whose gap it records (HKV3)", async () => {
    // The row the lost copy's checkpoint pinned, from its hour, changed by someone with the owner
    // role after the gap is on the ledger. The record speaks for a copy, never for a row.
    const changed = `
      ALTER TABLE audit_events DISABLE TRIGGER USER;
      UPDATE audit_events SET market = CASE market WHEN 'us' THEN 'au' ELSE 'us' END
        WHERE type = 'connector.read' AND at = '2026-11-09T12:00:00.000Z';
      ALTER TABLE audit_events ENABLE TRIGGER USER;
    `;
    expect((await ctlRun(["audit", "verify"])).code).toBe(0);
    await client.exec(changed);
    const result = await ctlRun(["audit", "verify"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("failed");
    expect(result.err).toContain("error: row_tampered");
    // Put back, so the next case starts from the ledger as it was.
    await client.exec(changed);
    expect((await ctlRun(["audit", "verify"])).code).toBe(0);
  });

  it("records nothing for the newest checkpoint, which nothing outside holds yet", async () => {
    await anHour();
    const newest = await strayCheckpoint();
    const refused = await gap(newest);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Nothing outside holds");
    expect(
      await database
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.rule, `anchor:${cell}:${String(newest)}`))
    ).toEqual([]);
  });

  it("cannot stand in for a checkpoint that was changed", async () => {
    // Someone with the owner role changes checkpoint 3, whose gap is recorded.
    await client.exec(`
      ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
      UPDATE audit_checkpoints SET rows_total = rows_total + 1 WHERE seq = 3;
      ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
    `);
    const result = await ctlRun(["audit", "verify"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("error: anchor_missing");
    expect(result.err).toContain("checkpoint_bad_signature");
  });
});
