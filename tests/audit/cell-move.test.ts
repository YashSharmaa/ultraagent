/**
 * A deployment whose cell changed between two checkpoints, as the founders' did on 2026-11-23 when
 * the bot moved from a developer's machine (cell us-1) to a hosted server (au-1), on a real Postgres engine
 * in this process (decisions OPH1 to OPH4). Every checkpoint holds and links to the one before it,
 * and the first links to its own cell's start. Verify read that first one against the start of the
 * cell the deployment has today and failed every night on `checkpoint_broken_link`, with
 * `anchor_unavailable` hidden behind it. Now it reads each checkpoint under the cell signed into
 * it, accepts an older cell only where an operator recorded the move, and fails on a move nobody
 * recorded. The jobs name every error and never write an unanchored checkpoint's age as 0.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { s3ObjectLockAnchorDefinition } from "@adapters/anchor/s3-object-lock/definition";
import controlPlane from "@config/control-plane";
import { createLedgerJobs } from "@compose/ledger-jobs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import { anchorKeyFor } from "@core/audit/chain";
import type { AuditEventInput } from "@core/audit/events";
import type { TelemetryFields } from "@core/ports/telemetry";
import { auditEvents } from "@db/schema/audit";
import { complianceIncidents } from "@db/schema/compliance";
import { anchorStanding, writeCheckpoint } from "@db/services/audit/checkpoint";
import { ledgerQueries } from "@db/services/audit/jobs";
import { readAuditKeyring } from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { verifyLedger } from "@db/services/audit/verify";
import { startFakeObjectLock } from "@tests/helpers/fake-object-lock";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const { keyring: readKeyring } = readAuditKeyring(() => undefined, false);
if (!readKeyring) throw new Error("No development keyring.");
const keyring: AuditKeyring = readKeyring;
const ctl = { market: "deployment", signal: new AbortController().signal };
const before = "us-1";
const after = "au-1";
const hourMs = 60 * 60 * 1000;
let clock = Date.parse("2026-11-23T08:00:00.000Z");
const now = () => clock;

function anchorOn(fake: ReturnType<typeof startFakeObjectLock>) {
  return {
    adapter: "s3-object-lock",
    port: s3ObjectLockAnchorDefinition.create({
      env: {
        AUDIT_ANCHOR_S3_ENDPOINT: "https://locked.example",
        AUDIT_ANCHOR_S3_BUCKET: "checkpoints",
        AUDIT_ANCHOR_S3_REGION: "us-east-1",
        AUDIT_ANCHOR_S3_ACCESS_KEY_ID: "id",
        AUDIT_ANCHOR_S3_SECRET_ACCESS_KEY: "secret",
      },
      fetch: fake.fetch,
      now,
      routeFor: () => ({ model: "unused" }),
    }),
  };
}

const record = (event: AuditEventInput) =>
  appendAuditEvent(database, event, { keyring, now });

/** An hour passes, something happens in it, and the hourly job signs it under `cell`. */
async function anHour(
  cell: string,
  fake: ReturnType<typeof startFakeObjectLock> | undefined
) {
  clock += hourMs;
  await record({
    type: "connector.read",
    actor: { kind: "agent" },
    subject: "9".repeat(32),
    market: "us",
  });
  return writeCheckpoint(database, {
    keyring,
    anchor: fake ? anchorOn(fake) : undefined,
    cell,
    now,
    ctl,
  });
}

async function wipeTheLedger() {
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_checkpoints, audit_checkpoint_heads,
      audit_checkpoint_anchors, audit_event_details, audit_subjects, audit_subject_keys,
      audit_legal_holds CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads ENABLE TRIGGER USER;
    TRUNCATE compliance_incidents CASCADE;
  `);
}

/** Two hours under the old cell and two under the new, each copied outside under its own. */
async function aMovedLedger() {
  await wipeTheLedger();
  const fake = startFakeObjectLock();
  await anHour(before, fake);
  await anHour(before, fake);
  await anHour(after, fake);
  await anHour(after, fake);
  return fake;
}

const verify = (fake: ReturnType<typeof startFakeObjectLock> | undefined) =>
  verifyLedger(database, {
    keyring,
    anchor: fake ? anchorOn(fake).port : undefined,
    cell: after,
    now: now(),
    ctl,
  });

const errorsOf = (result: Awaited<ReturnType<typeof verify>>) =>
  result.findings
    .filter((finding) => finding.severity === "error")
    .map((finding) => `${finding.code}@${String(finding.checkpoint ?? "-")}`);

const moved = (rule: string, kind: "operator" | "system" = "operator") =>
  record({
    type: "audit.cell_moved",
    actor: { kind, id: kind === "operator" ? "A founder" : undefined },
    rule,
    reasonCode: "host_moved_to_au",
    itemCount: 1,
    dedupeKey: rule,
  });

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("a cell that moved between two checkpoints", () => {
  it("reads checkpoint 1 under its own cell, and fails on the move until it is recorded", async () => {
    const fake = await aMovedLedger();
    const unrecorded = await verify(fake);
    expect(unrecorded.ok).toBe(false);
    // Nothing broke: what fails is a move nobody recorded, where the old cell starts and where
    // the new one does, and the old cell's copies that nothing yet answers for.
    expect(errorsOf(unrecorded)).not.toContain("checkpoint_broken_link@1");
    expect(errorsOf(unrecorded)).toEqual(
      expect.arrayContaining([
        "checkpoint_cell_changed@1",
        "checkpoint_cell_changed@3",
      ])
    );

    await moved(`cell:${before}:${after}:3`);
    const recorded = await verify(fake);
    expect(errorsOf(recorded)).toEqual([]);
    expect(recorded.ok).toBe(true);
    // Each copy where the writer sent it, under the cell signed into its checkpoint.
    expect(fake.keys().toSorted()).toEqual(
      [
        anchorKeyFor(before, 1),
        anchorKeyFor(before, 2),
        anchorKeyFor(after, 3),
        anchorKeyFor(after, 4),
      ].toSorted()
    );
  });

  it("takes no record but an operator's of exactly that move", async () => {
    const fake = await aMovedLedger();
    await moved(`cell:${before}:${after}:4`);
    await moved(`cell:somewhere-else:${after}:3`);
    await moved(`cell:${before}:${after}:3`, "system");
    expect(errorsOf(await verify(fake))).toEqual(
      expect.arrayContaining([
        "checkpoint_cell_changed@1",
        "checkpoint_cell_changed@3",
      ])
    );
  });

  it("fails a second move nobody recorded, after one that was", async () => {
    const fake = await aMovedLedger();
    await moved(`cell:${before}:${after}:3`);
    await anHour("eu-1", fake);
    const result = await verifyLedger(database, {
      keyring,
      anchor: anchorOn(fake).port,
      cell: "eu-1",
      now: now(),
      ctl,
    });
    expect(errorsOf(result)).toEqual(
      expect.arrayContaining([
        "checkpoint_cell_changed@1",
        "checkpoint_cell_changed@5",
      ])
    );
  });

  it("still fails a copy under the other cell's name, so a move cannot hide a rewrite", async () => {
    const fake = await aMovedLedger();
    await moved(`cell:${before}:${after}:3`);
    // Checkpoint 2's copy under the new cell's name, beside its own under the old.
    await anchorOn(fake).port.put(
      anchorKeyFor(after, 2),
      new TextEncoder().encode('{"body":"something else"}'),
      { retainUntil: "2033-11-23T00:00:00.000Z" },
      ctl
    );
    expect(errorsOf(await verify(fake))).toContain("anchor_extra@2");
  });

  it("never lets a recorded move excuse a checkpoint rewritten where the cell changed", async () => {
    const fake = await aMovedLedger();
    await moved(`cell:${before}:${after}:3`);
    expect(errorsOf(await verify(fake))).toEqual([]);
    // Checkpoint 3 rewritten in the database so it no longer links to checkpoint 2.
    await client.exec(`
      ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
      UPDATE audit_checkpoints SET prev_hash = '${"0".repeat(64)}' WHERE seq = 3;
      ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
    `);
    const errors = errorsOf(await verify(fake));
    expect(errors).toContain("checkpoint_broken_link@3");
    expect(errors).toContain("checkpoint_bad_signature@3");
  });

  it("reads a recorded gap under its own checkpoint's cell (HKB2's is under us-1)", async () => {
    const fake = await aMovedLedger();
    await moved(`cell:${before}:${after}:3`);
    fake.forget(anchorKeyFor(before, 1));
    expect(errorsOf(await verify(fake))).toContain("anchor_missing@1");
    await record({
      type: "audit.anchor_gap_recorded",
      actor: { kind: "operator", id: "A founder" },
      rule: `anchor:${before}:1`,
      adapter: "s3-object-lock",
      reasonCode: "anchor_in_another_store",
      itemCount: 1,
      dedupeKey: `anchor:${before}:1`,
    });
    const result = await verify(fake);
    expect(errorsOf(result)).toEqual([]);
    expect(result.findings).toContainEqual({
      code: "anchor_gap_recorded",
      severity: "warning",
      checkpoint: 1,
    });
  });
});

describe("the jobs, on the host as it was left", () => {
  /** What the jobs read and write, as production, with nothing outside to send a copy to. */
  function hostJobs() {
    const points: {
      readonly name: string;
      readonly value: number;
      readonly labels: TelemetryFields;
    }[] = [];
    const rows: AuditEventInput[] = [];
    const composition = createComposition({
      file: { ...controlPlane, cell: { ...controlPlane.cell, id: after } },
      registry: adapterRegistry,
      production: true,
      decisionSink: () => Promise.resolve(),
      readEnv: () => undefined,
    });
    const jobsComposition: Composition = {
      ...composition,
      ledger: {
        ...composition.ledger,
        record: async (event) => {
          rows.push(event);
          await record(event);
          return true;
        },
      },
      telemetry: {
        ...composition.telemetry,
        span: () => undefined,
        metric: (name, value, labels = {}) => {
          points.push({ name, value, labels });
        },
      },
    };
    const jobs = createLedgerJobs({
      queries: ledgerQueries(database),
      composition: jobsComposition,
      keyring,
      production: true,
      now,
      declarations: [],
    });
    return { jobs, points, rows };
  }

  it("never writes an unanchored checkpoint's age as 0, and gives its since", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await anHour(before, fake);
    await anHour(before, undefined);
    const firstUnsent = clock;
    await anHour(before, undefined);
    clock += 30 * 60 * 1000;
    const { jobs, points } = hostJobs();
    await jobs.checkpoint();
    const age = points.find(
      (point) => point.name === "audit.checkpoint_age_seconds"
    );
    expect(age).toEqual({
      name: "audit.checkpoint_age_seconds",
      value: (clock - firstUnsent) / 1000,
      labels: { outcome: "unanchored" },
    });
    expect(await anchorStanding(database)).toMatchObject({
      newest: { seq: 4 },
      lastSent: { seq: 1, adapter: "s3-object-lock" },
      unsent: { fromSeq: 2, toSeq: 4, count: 3, since: new Date(firstUnsent) },
    });
  });

  it("names every error on its row and in its incident, and opens one more only for one not named", async () => {
    await wipeTheLedger();
    await anHour(before, undefined);
    await anHour(after, undefined);
    const { jobs, rows } = hostJobs();
    const first = await jobs.verify();
    expect(first.ok).toBe(false);
    const failed = rows.find((row) => row.type === "audit.verify_failed");
    expect(failed?.reasonCode).toBe("checkpoint_cell_changed");
    expect(failed?.rule).toBe("checkpoint_cell_changed.anchor_unavailable");
    const incidents = () =>
      database
        .select()
        .from(complianceIncidents)
        .where(eq(complianceIncidents.openedBy, "audit-verify"));
    expect((await incidents()).map((row) => row.summary)).toEqual([
      "Audit ledger verify failed: checkpoint_cell_changed, anchor_unavailable. See pnpm ctl audit verify.",
    ]);

    // The same errors again, or fewer of them: the open incident says it already.
    await jobs.verify();
    await moved(`cell:${before}:${after}:2`);
    const fewer = await jobs.verify();
    expect(
      fewer.findings
        .filter((finding) => finding.severity === "error")
        .map((finding) => finding.code)
    ).toEqual(["anchor_unavailable"]);
    expect(await incidents()).toHaveLength(1);
    const rule = await database
      .select({ rule: auditEvents.rule })
      .from(auditEvents)
      .where(eq(auditEvents.type, "audit.verify_failed"));
    expect(rule.map((row) => row.rule)).toEqual([
      "checkpoint_cell_changed.anchor_unavailable",
      "checkpoint_cell_changed.anchor_unavailable",
      "anchor_unavailable",
    ]);
  });
});
