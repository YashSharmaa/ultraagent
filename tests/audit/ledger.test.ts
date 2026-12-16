/**
 * The ledger on a real Postgres engine, in this process. Everything that needs two connections
 * at once is in `real-postgres.test.ts`, on a real server.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  auditChainHeads,
  auditCheckpointAnchors,
  auditCheckpointHeads,
  auditCheckpoints,
  auditEventDetails,
  auditEvents,
  auditLegalHolds,
  auditSubjectKeys,
  auditSubjects,
  costLedger,
  costSpendWindows,
  crisisCountReviews,
  crisisReferralCounts,
  deliveredMessages,
  messageSources,
  telemetryPoints,
  telemetryRollups,
  telemetrySpans,
} from "@db/schema/audit";
import { telemetryRetention } from "@core/audit/retention";
import { quantile } from "@core/telemetry/histogram";
import { metricRollupsDay } from "@db/schema/telemetry";
import { writeCheckpoint } from "@db/services/audit/checkpoint";
import {
  keyedRef,
  readAuditKeyring,
  unwrapSubjectKeys,
} from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import {
  appendAuditEvent,
  listAuditEventsForSubject,
  readSubjectDetails,
  scheduleSubjectKeyDestruction,
} from "@db/services/audit/ledger";
import {
  destroyDueSubjectKeys,
  purgeExpiredRecords,
  releaseLegalHold,
  rollUpMetrics,
  setLegalHold,
} from "@db/services/audit/retention";
import { verifyLedger } from "@db/services/audit/verify";
import { controlPlaneDecisions } from "@db/schema/control-plane";
import { eraseSubjectCost, recordCost } from "@db/services/cost";
import {
  countCrisisReferral,
  recordCrisisCountReview,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import { startFakeObjectLock } from "@tests/helpers/fake-object-lock";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { s3ObjectLockAnchorDefinition } from "@adapters/anchor/s3-object-lock/definition";

const client = new PGlite();
const database = drizzle(client);
const { keyring: readKeyring } = readAuditKeyring(() => undefined, false);
if (!readKeyring) throw new Error("No development keyring.");
const keyring: AuditKeyring = readKeyring;
const ctl = { market: "deployment", signal: new AbortController().signal };
const cell = "test-cell";
const subject = "a".repeat(32);
const otherSubject = "b".repeat(32);
const now = () => Date.now();

function freshSubject() {
  return randomBytes(16).toString("hex");
}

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

const append = (given: Partial<Parameters<typeof appendAuditEvent>[1]> = {}) =>
  appendAuditEvent(
    database,
    {
      type: "connector.read",
      actor: { kind: "agent" },
      subject,
      market: "us",
      traceId: "0".repeat(32),
      ...given,
    },
    { keyring, now }
  );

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
  `);
}

/** What someone holding the database's owner role can do, which is why checkpoints exist. */
async function asOwner<T>(work: () => Promise<T>) {
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
  `);
  await work();
  await client.exec(`
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads ENABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
  `);
}

const checkpoint = (fake: ReturnType<typeof startFakeObjectLock>) =>
  writeCheckpoint(database, {
    keyring,
    anchor: anchorOn(fake),
    cell,
    now,
    ctl,
  });

const verify = (fake: ReturnType<typeof startFakeObjectLock>) =>
  verifyLedger(database, {
    keyring,
    anchor: anchorOn(fake).port,
    cell,
    now: now(),
    ctl,
  });

const errorsOf = (result: Awaited<ReturnType<typeof verify>>) =>
  result.findings
    .filter((finding) => finding.severity === "error")
    .map((finding) => finding.code);

beforeAll(async () => {
  // The migrations, then what this round's schema adds before its one migration exists (WX1).
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("what a row can hold", () => {
  it("chains each row to the one before it", async () => {
    await wipeTheLedger();
    const first = await append();
    const second = await append();
    expect(second.seq).toBe(first.seq + 1);
    const rows = await database
      .select()
      .from(auditEvents)
      .orderBy(auditEvents.seq);
    expect(rows[1]?.prevHash).toBe(rows[0]?.rowHash);
  });

  it("gives each person and each tier a chain of their own", async () => {
    await wipeTheLedger();
    const read = await append();
    const consent = await append({ type: "consent.recorded" });
    const theirs = await append({ subject: otherSubject });
    const system = await append({ subject: undefined });
    expect(
      new Set([read, consent, theirs, system].map((r) => r.chainId)).size
    ).toBe(4);
    expect(read.chainId.endsWith(":R13")).toBe(true);
    expect(consent.chainId.endsWith(":R60")).toBe(true);
    expect(system.chainId).toBe("system:R13");
  });

  it("keeps a money approval on the longer tier", async () => {
    await wipeTheLedger();
    const plain = await append({ type: "approval.granted" });
    const money = await append({ type: "approval.granted", money: true });
    expect(plain.chainId.endsWith(":R24")).toBe(true);
    expect(money.chainId.endsWith(":R60")).toBe(true);
  });

  it.each([
    ["reason", { reasonCode: "they said please book the table" }],
    ["rule", { rule: "free text here" }],
    ["trace", { traceId: "not a trace id" }],
    ["adapter", { adapter: "some adapter" }],
    ["market", { market: "two words" }],
  ])(
    "refuses a sentence as a %s before any database is touched",
    async (_what, field) => {
      await wipeTheLedger();
      await expect(append(field)).rejects.toThrow(/Invalid/u);
      expect(await database.select().from(auditEvents)).toHaveLength(0);
    }
  );

  it("the database refuses a sentence too, whatever the code above it does", async () => {
    await wipeTheLedger();
    await append();
    const [row] = await database.select().from(auditEvents);
    await expect(
      client.query(
        `INSERT INTO audit_events (chain_id, seq, prev_hash, row_hash, at, type, tier, actor_kind, reason_code, expires_at)
         VALUES ('system:R13', 99, 'a', 'b', now(), 'connector.read', 'R13', 'agent', 'my card is 4242', now() + interval '13 months')`
      )
    ).rejects.toThrow(/audit_events_reason_code_check/u);
    expect(row).toBeDefined();
  });

  it("refuses a type that is not on the closed list", async () => {
    await wipeTheLedger();
    await expect(
      appendAuditEvent(
        database,
        // SAFETY: the point is a value the type would not allow.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Reaching past the type on purpose.
        { type: "made.up" as "connector.read", actor: { kind: "agent" } },
        { keyring, now }
      )
    ).rejects.toThrow(/Invalid/u);
  });

  it("stores a target as a keyed hash that does not come from the text", async () => {
    await wipeTheLedger();
    await append({ target: { kind: "address", id: "+12025550123" } });
    const [row] = await database.select().from(auditEvents);
    expect(row?.targetRef).toMatch(/^[a-f0-9]{32}$/u);
    expect(JSON.stringify(row)).not.toContain("2025550123");
    // Another deployment's key gives another answer, so a copy of the database proves nothing.
    expect(row?.targetRef).not.toBe(
      keyedRef(Buffer.alloc(32, 9), "address", "+12025550123")
    );
  });

  it("repeats nothing when the same event comes round again", async () => {
    await wipeTheLedger();
    const first = await append({ dedupeKey: "call-1" });
    const again = await append({ dedupeKey: "call-1" });
    expect(again.duplicate).toBe(true);
    expect(again.id).toBe(first.id);
    expect(await database.select().from(auditEvents)).toHaveLength(1);
  });
});

describe("the trigger", () => {
  it.each([
    ["update", `UPDATE audit_events SET reason_code = 'changed'`],
    ["delete", `DELETE FROM audit_events`],
    ["truncate", `TRUNCATE audit_events CASCADE`],
  ])(
    "refuses %s on a row whose time has not come",
    async (_what, statement) => {
      await wipeTheLedger();
      await append();
      await expect(client.query(statement)).rejects.toThrow(
        /append-only|truncated/u
      );
      expect(await database.select().from(auditEvents)).toHaveLength(1);
    }
  );

  it("will not let an expired row be changed, only ended", async () => {
    await wipeTheLedger();
    await append({ at: Date.parse("2020-01-01T00:00:00Z") });
    await expect(
      client.query(`UPDATE audit_events SET reason_code = 'changed'`)
    ).rejects.toThrow(/append-only/u);
  });

  it.each([
    ["head moved back", `UPDATE audit_chain_heads SET head_seq = 0`],
    ["head deleted", `DELETE FROM audit_chain_heads`],
    ["heads truncated", `TRUNCATE audit_chain_heads`],
  ])("refuses a %s", async (_what, statement) => {
    await wipeTheLedger();
    await append();
    await expect(client.query(statement)).rejects.toThrow(
      /only moves forward|cannot be truncated/u
    );
  });

  it("refuses any change to a checkpoint", async () => {
    await wipeTheLedger();
    await append();
    await checkpoint(startFakeObjectLock());
    await expect(
      client.query(`UPDATE audit_checkpoints SET rows_total = 0`)
    ).rejects.toThrow(/append-only/u);
    await expect(client.query(`DELETE FROM audit_checkpoints`)).rejects.toThrow(
      /append-only/u
    );
    await expect(
      client.query(`DELETE FROM audit_checkpoint_heads`)
    ).rejects.toThrow(/append-only/u);
  });
});

/**
 * A row as text, with each value that is only an id or a hash shown as `<hex>`. A random id or hash
 * spells any four digits about once in 200 rows, and no amount is a sentinel hex cannot spell, so
 * the amount is looked for in every other field, whole (decision DTS5). A value of plain digits is
 * not hex-shaped here, so an amount written anywhere is still found.
 */
function withRandomHexBlanked(
  row: typeof auditEvents.$inferSelect | undefined
) {
  const idOrHash =
    /^(?:[0-9a-f]{16,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u;
  const blanked = (value: string) =>
    idOrHash.test(value) && /[a-f]/u.test(value);
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(row ?? {}).map(([name, value]) => [
        name,
        blanked(String(value)) ? "<hex>" : value,
      ])
    )
  );
}

describe("detail outside the chain", () => {
  const detail = { amountMinor: 4999, currency: "USD", payee: "Sample Bistro" };

  it("is encrypted, and only the person's key opens it", async () => {
    await wipeTheLedger();
    await append({ type: "purchase.intent_created", detail });
    const [row] = await database.select().from(auditEventDetails);
    expect(row?.ciphertext).not.toContain("Sample");
    const opened = await readSubjectDetails(database, {
      subjectHash: subject,
      keyring,
    });
    expect(opened[0]?.detail).toMatchObject(detail);
    const [event] = await database.select().from(auditEvents);
    expect(JSON.stringify(event)).not.toContain("Sample");
    expect(withRandomHexBlanked(event)).not.toContain("4999");
    expect(event?.detailCommit).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("goes with the person's key, and the chain still verifies", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append({ type: "purchase.intent_created", detail });
    await append({ type: "purchase.confirmed", detail });
    await checkpoint(fake);
    await scheduleSubjectKeyDestruction(database, {
      subjectHash: subject,
      destroyAt: new Date(Date.now() - 1000),
    });
    await destroyDueSubjectKeys(database, new Date());
    expect(await database.select().from(auditEventDetails)).toHaveLength(0);
    expect(errorsOf(await verify(fake))).toEqual([]);
  });

  it("deleted any other way is found, because its row committed to it", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append({ type: "purchase.intent_created", detail });
    await checkpoint(fake);
    await database.delete(auditEventDetails);
    expect(errorsOf(await verify(fake))).toContain("detail_missing");
  });

  it("wraps a person's keys under a key the database does not hold", async () => {
    await wipeTheLedger();
    await append();
    const [row] = await database.select().from(auditSubjectKeys);
    if (!row) throw new Error("No keys were stored.");
    // Opened with the master key from outside.
    expect(
      unwrapSubjectKeys(keyring, row.subjectId, row.wrappedKeys).hash
    ).toHaveLength(32);
    // Nothing else opens them.
    const stranger = { ...keyring, master: Buffer.alloc(32, 7) };
    // The tag refuses it: Node 24 says it cannot authenticate the data, Node 26's OpenSSL "bad decrypt".
    expect(() =>
      unwrapSubjectKeys(stranger, row.subjectId, row.wrappedKeys)
    ).toThrow(/authenticate|bad decrypt/u);
  });
});

describe("erasure", () => {
  it("destroys the link at the floor, leaves rows unlinkable, and the chain still verifies", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    const person = freshSubject();
    await append({
      subject: person,
      type: "purchase.intent_created",
      detail: { payee: "Sample Bistro" },
    });
    await append({ subject: person });
    await checkpoint(fake);

    // Not yet: a legal floor can hold it for years.
    const later = new Date(Date.now() + 86_400_000);
    await scheduleSubjectKeyDestruction(database, {
      subjectHash: person,
      destroyAt: later,
    });
    expect(await destroyDueSubjectKeys(database, new Date())).toBe(0);
    expect(
      await listAuditEventsForSubject(database, { subjectHash: person })
    ).toHaveLength(2);

    // Once it is due: the link, the keys and the details all go. The rows do not.
    expect(
      await destroyDueSubjectKeys(database, new Date(later.getTime() + 1))
    ).toBe(1);
    expect(
      await listAuditEventsForSubject(database, { subjectHash: person })
    ).toEqual([]);
    expect(
      await database
        .select()
        .from(auditSubjects)
        .where(eq(auditSubjects.subjectHash, person))
    ).toEqual([]);
    expect(await database.select().from(auditSubjectKeys)).toHaveLength(0);
    expect(await database.select().from(auditEventDetails)).toHaveLength(0);
    // Theirs, with nobody's name on them now, and the row saying how many links went.
    const left = await database.select().from(auditEvents);
    expect(left).toHaveLength(3);
    expect(left.at(-1)).toMatchObject({
      type: "erasure.completed",
      reasonCode: "key_destroyed",
      itemCount: 1,
    });
    await checkpoint(fake);
    expect(errorsOf(await verify(fake))).toEqual([]);
  });

  it("someone who comes back gets a new link, with no way to the old rows", async () => {
    await wipeTheLedger();
    const person = freshSubject();
    const first = await append({ subject: person });
    await scheduleSubjectKeyDestruction(database, {
      subjectHash: person,
      destroyAt: new Date(0),
    });
    await destroyDueSubjectKeys(database, new Date());
    const second = await append({ subject: person });
    expect(second.chainId).not.toBe(first.chainId);
    expect(
      await listAuditEventsForSubject(database, { subjectHash: person })
    ).toHaveLength(1);
  });

  it("a later request cannot bring an agreed date forward past a floor", async () => {
    await wipeTheLedger();
    const person = freshSubject();
    await append({ subject: person });
    const floor = new Date(Date.now() + 1_000_000);
    await scheduleSubjectKeyDestruction(database, {
      subjectHash: person,
      destroyAt: floor,
    });
    await scheduleSubjectKeyDestruction(database, {
      subjectHash: person,
      destroyAt: new Date(0),
    });
    expect(await destroyDueSubjectKeys(database, new Date())).toBe(0);
  });
});

describe("retention", () => {
  const longAgo = Date.parse("2020-01-01T00:00:00Z");

  it("ends rows from the front of a chain, and the chain still verifies", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append({ at: longAgo });
    await append({ at: longAgo + 1000 });
    await checkpoint(fake);
    await append();
    await checkpoint(fake);
    const report = await purgeExpiredRecords(database, Date.now());
    expect(report.purged.audit).toBe(2);
    expect(report.overdue.audit).toBe(0);
    const rows = await database.select().from(auditEvents);
    expect(rows.filter((row) => row.subjectRef).map((row) => row.seq)).toEqual([
      3,
    ]);
    // What the job took is on the ledger, in the same transaction as the floor it moved.
    const purgeRows = rows.filter((row) => row.type === "retention.purge_ran");
    expect(purgeRows.map((row) => row.itemCount)).toEqual([2]);
    expect(purgeRows[0]?.reasonCode).toBe("audit");
    const [head] = await database
      .select()
      .from(auditChainHeads)
      .where(
        eq(
          auditChainHeads.chainId,
          rows.find((row) => row.subjectRef)?.chainId ?? ""
        )
      );
    expect(head?.floorSeq).toBe(2);
    expect(errorsOf(await verify(fake))).toEqual([]);
  });

  it("will not end a younger row, and the trigger would not let it", async () => {
    await wipeTheLedger();
    await append();
    const report = await purgeExpiredRecords(database, Date.now());
    expect(report.purged.audit).toBe(0);
    expect(await database.select().from(auditEvents)).toHaveLength(1);
  });

  it("a legal hold stops it, at the database too, and letting go lets it run", async () => {
    await wipeTheLedger();
    await append({ at: longAgo });
    const hold = await setLegalHold(database, {
      reasonCode: "counsel-matter-1",
    });
    if (!hold) throw new Error("No hold was set.");
    const held = await purgeExpiredRecords(database, Date.now());
    expect(held.purged.audit).toBe(0);
    await expect(client.query(`DELETE FROM audit_events`)).rejects.toThrow(
      /append-only/u
    );
    expect(await releaseLegalHold(database, hold, new Date())).toBe(true);
    const released = await purgeExpiredRecords(database, Date.now());
    expect(released.purged.audit).toBe(1);
    await database.delete(auditLegalHolds);
  });

  it("a hold on one person stops only theirs", async () => {
    await wipeTheLedger();
    const person = freshSubject();
    await append({ subject: person, at: longAgo });
    await append({ subject: otherSubject, at: longAgo });
    await setLegalHold(database, {
      subjectHash: person,
      reasonCode: "matter-2",
    });
    const report = await purgeExpiredRecords(database, Date.now());
    expect(report.purged.audit).toBe(1);
    const rows = await database.select().from(auditEvents);
    expect(rows.filter((row) => row.subjectRef)).toHaveLength(1);
    expect(
      rows.filter((row) => !row.subjectRef).map((row) => row.type)
    ).toEqual(["retention.purge_ran"]);
  });
});

const aDecision = (createdAt: Date, reason: string) => ({
  market: "us",
  port: "search",
  adapter: "brave",
  rule: null,
  policyVersion: "cp-1",
  outcome: "exception" as const,
  reason,
  traceId: "e".repeat(32),
  createdAt,
});

describe("the retention job", () => {
  const dayMs = 86_400_000;
  const at = Date.parse("2026-11-05T12:00:00Z");

  it("ends what a person looked at with the counts it was about", async () => {
    await database.delete(crisisCountReviews);
    const reviewed = (year: number, daysAgo: number) =>
      recordCrisisCountReview(database, {
        year,
        states: [],
        reviewedBy: "An operator",
        at: new Date(at - daysAgo * dayMs),
      });
    await reviewed(2023, (telemetryRetention.legalCounters.months + 1) * 31);
    await reviewed(2025, 300);
    await purgeExpiredRecords(database, at);
    const left = await database.select().from(crisisCountReviews);
    expect(left.map(({ year }) => year)).toEqual([2025]);
  });

  it("ends a policy decision at its time, and not before", async () => {
    await database.delete(controlPlaneDecisions);
    await database
      .insert(controlPlaneDecisions)
      .values([
        aDecision(new Date(at - 400 * dayMs), "old-enough"),
        aDecision(new Date(at - 380 * dayMs), "not-yet"),
      ]);
    await purgeExpiredRecords(database, at);
    const left = await database.select().from(controlPlaneDecisions);
    expect(left.map(({ reason }) => reason)).toEqual(["not-yet"]);
  });

  async function plantTelemetry(
    ageDays: number,
    traceId = randomBytes(16).toString("hex")
  ) {
    const when = at - ageDays * dayMs;
    await writeSpans(database, [
      {
        traceId,
        spanId: "1".repeat(16),
        name: "turn",
        startedAt: when,
        durationMs: 1,
        outcome: "ok",
        attributes: {},
      },
    ]);
    await writeMetricPoints(database, [
      {
        name: "turn.delivered",
        value: 100,
        labels: { market: "us", kind: "tool_free" },
        at: when,
      },
      {
        name: "turn.delivered",
        value: 300,
        labels: { market: "us", kind: "tool_free" },
        at: when,
      },
    ]);
    await database.insert(deliveredMessages).values({
      traceId,
      market: "us",
      channel: "telegram",
      outcome: "native",
      kind: "say",
      at: new Date(when),
    });
    await database.insert(messageSources).values({
      traceId,
      sourceKind: "web",
      sourceRef: "f".repeat(32),
      fetchedAt: new Date(when),
      tainted: 0,
    });
  }

  const cost = (subjectRef: string, costAt = at) =>
    recordCost(database, {
      at: costAt,
      subjectRef,
      market: "in",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: 5,
      windowStarts: [costAt],
    });

  beforeEach(async () => {
    await client.exec(`
      UPDATE audit_legal_holds SET released_at = now() WHERE released_at IS NULL;
      TRUNCATE telemetry_spans, telemetry_points, telemetry_rollups, delivered_messages,
        message_sources, cost_ledger, cost_spend_windows, crisis_referral_counts,
        telemetry_rollups_minute, telemetry_rollups_day, span_rollups_minute, span_rollups_hour,
        span_rollups_day, slo_counts_minute, slo_counts_hour, slo_counts_day, load_15m,
        load_daily, rollup_watermarks;
    `);
  });

  it("ends what is past its time and keeps what is not", async () => {
    await plantTelemetry(36);
    await plantTelemetry(34);
    const report = await purgeExpiredRecords(database, at);
    expect(report.purged).toMatchObject({
      spans: 1,
      delivered_messages: 1,
      message_sources: 1,
      metric_points: 2,
    });
    expect(await database.select().from(telemetrySpans)).toHaveLength(1);
    expect(await database.select().from(telemetryPoints)).toHaveLength(2);
    expect(await database.select().from(deliveredMessages)).toHaveLength(1);
    expect(await database.select().from(messageSources)).toHaveLength(1);
  });

  it("rolls points up before they go, so a target can still be read", async () => {
    await plantTelemetry(36);
    await purgeExpiredRecords(database, at);
    // Past 35 days the numbers live on as a day, merged upward (OV20): no lookup says the
    // market had 5 accounts that day, so it is `rest`.
    const rollups = await database.select().from(metricRollupsDay);
    expect(rollups).toHaveLength(1);
    expect(rollups[0]).toMatchObject({
      name: "turn.delivered",
      count: 2,
      sum: 400,
      min: 100,
      max: 300,
      merged: true,
    });
    expect(rollups[0]?.labels).toEqual({ market: "rest", kind: "tool_free" });
    const row = rollups[0];
    const p50 =
      row &&
      quantile(
        {
          scale: row.hScale,
          zero: row.hZero,
          offset: row.hOffset,
          counts: row.hCounts,
        },
        0.5,
        { min: row.min, max: row.max }
      );
    expect(Math.abs((p50 ?? 0) - 200) / 200).toBeLessThan(0.045);
  });

  it("a job that only runs once a night still rolls up every hour of the day", async () => {
    for (const hoursAgo of [1, 5, 13, 23]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time reads clearer.
      await writeMetricPoints(database, [
        {
          name: "turn.delivered",
          value: 100,
          labels: { market: "us" },
          at: at - hoursAgo * 3_600_000,
        },
      ]);
    }
    await rollUpMetrics(database, new Date(at));
    expect(await database.select().from(telemetryRollups)).toHaveLength(4);
    // And the next night's run goes on from where this one stopped.
    await writeMetricPoints(database, [
      {
        name: "turn.delivered",
        value: 100,
        labels: { market: "us" },
        at: at + 5 * 3_600_000,
      },
      {
        name: "turn.delivered",
        value: 100,
        labels: { market: "us" },
        at: at + 20 * 3_600_000,
      },
    ]);
    await rollUpMetrics(database, new Date(at + dayMs));
    expect(await database.select().from(telemetryRollups)).toHaveLength(6);
  });

  it("rolling up twice counts nothing twice", async () => {
    await plantTelemetry(36);
    await rollUpMetrics(database, new Date(at));
    await rollUpMetrics(database, new Date(at));
    const rollups = await database.select().from(metricRollupsDay);
    expect(rollups).toHaveLength(1);
    expect(rollups[0]?.count).toBe(2);
    await plantTelemetry(2);
    await rollUpMetrics(database, new Date(at));
    await rollUpMetrics(database, new Date(at));
    const hours = await database.select().from(telemetryRollups);
    expect(hours).toHaveLength(1);
    expect(hours[0]?.count).toBe(2);
  });

  it("a rollup outlasts its points, and goes in its own time", async () => {
    await wipeTheLedger();
    await plantTelemetry(36);
    await purgeExpiredRecords(database, at);
    await purgeExpiredRecords(database, at + 300 * dayMs);
    expect(await database.select().from(metricRollupsDay)).toHaveLength(1);
    await purgeExpiredRecords(database, at + 30 * 31 * dayMs);
    expect(await database.select().from(metricRollupsDay)).toHaveLength(0);
  });

  it("an hour is kept 35 days, and its day carries it on", async () => {
    await wipeTheLedger();
    await plantTelemetry(2);
    await purgeExpiredRecords(database, at);
    expect(await database.select().from(telemetryRollups)).toHaveLength(1);
    await purgeExpiredRecords(database, at + 40 * dayMs);
    expect(await database.select().from(telemetryRollups)).toHaveLength(0);
    const [dayRow] = await database.select().from(metricRollupsDay);
    expect(dayRow).toMatchObject({ count: 2, sum: 400, merged: true });
  });

  it("a legal count stays five years, whatever else goes", async () => {
    await wipeTheLedger();
    await countCrisisReferral(database, { state: "CA", market: "us", at });
    await writeMetricPoints(database, [
      { name: "crisis.referral", value: 1, labels: { state: "CA" }, at },
    ]);
    await purgeExpiredRecords(database, at);
    await purgeExpiredRecords(database, at + 30 * 31 * dayMs);
    expect(await database.select().from(crisisReferralCounts)).toHaveLength(1);
    expect(await database.select().from(telemetryRollups)).toHaveLength(1);
    await purgeExpiredRecords(database, at + 61 * 31 * dayMs);
    expect(await database.select().from(crisisReferralCounts)).toHaveLength(0);
    expect(await database.select().from(telemetryRollups)).toHaveLength(0);
  });

  it("cost goes after its 13 months, and the spend windows with it", async () => {
    await cost(subject);
    await purgeExpiredRecords(database, at + 300 * dayMs);
    expect(await database.select().from(costLedger)).toHaveLength(1);
    await purgeExpiredRecords(database, at + 14 * 31 * dayMs);
    expect(await database.select().from(costLedger)).toHaveLength(0);
    expect(await database.select().from(costSpendWindows)).toHaveLength(0);
  });

  it("says nothing is overdue once it has run", async () => {
    await plantTelemetry(36);
    const report = await purgeExpiredRecords(database, at);
    expect(report.overdue).toMatchObject({
      spans: 0,
      metric_points: 0,
      cost_ledger: 0,
    });
  });

  it("a hold on everything stops all of it, and its numbers are still rolled up", async () => {
    await plantTelemetry(36);
    await cost(subject, at - 500 * dayMs);
    const hold = await setLegalHold(database, { reasonCode: "matter-1" });
    const held = await purgeExpiredRecords(database, at);
    expect(Object.values(held.purged).every((count) => count === 0)).toBe(true);
    expect(held.overdue.spans).toBe(1);
    expect(await database.select().from(telemetrySpans)).toHaveLength(1);
    expect(await database.select().from(metricRollupsDay)).toHaveLength(1);
    expect(await database.select().from(costLedger)).toHaveLength(1);
    await releaseLegalHold(database, hold ?? "", new Date(at));
    const after = await purgeExpiredRecords(database, at);
    expect(after.purged.spans).toBe(1);
    expect(await database.select().from(costLedger)).toHaveLength(0);
  });

  it("a hold on one person keeps their spend and their traces, and nobody else's", async () => {
    const heldPerson = freshSubject();
    const otherPerson = freshSubject();
    const heldTrace = randomBytes(16).toString("hex");
    const otherTrace = randomBytes(16).toString("hex");
    await appendAuditEvent(
      database,
      {
        type: "connector.read",
        actor: { kind: "agent" },
        subject: heldPerson,
        traceId: heldTrace,
      },
      { keyring, now: () => at }
    );
    await plantTelemetry(36, heldTrace);
    await plantTelemetry(36, otherTrace);
    await cost(heldPerson, at - 500 * dayMs);
    await cost(otherPerson, at - 500 * dayMs);
    const hold = await setLegalHold(database, {
      subjectHash: heldPerson,
      reasonCode: "matter-2",
    });
    await purgeExpiredRecords(database, at);
    const keptSpans = await database.select().from(telemetrySpans);
    expect(keptSpans.map((span) => span.traceId)).toEqual([heldTrace]);
    expect(
      (await database.select().from(deliveredMessages)).map(
        (row) => row.traceId
      )
    ).toEqual([heldTrace]);
    expect(
      (await database.select().from(messageSources)).map((row) => row.traceId)
    ).toEqual([heldTrace]);
    const keptCost = await database.select().from(costLedger);
    expect(keptCost.map((row) => row.subjectRef)).toEqual([heldPerson]);
    await releaseLegalHold(database, hold ?? "", new Date(at));
  });

  it("erasing a person's spend leaves everyone else's", async () => {
    const leaving = freshSubject();
    const staying = freshSubject();
    await cost(leaving);
    await cost(staying);
    expect(await eraseSubjectCost(database, leaving)).toBe(2);
    expect(
      (await database.select().from(costLedger)).map((row) => row.subjectRef)
    ).toEqual([staying]);
    expect(
      (await database.select().from(costSpendWindows)).map(
        (row) => row.subjectRef
      )
    ).toEqual([staying]);
  });
});

describe("pnpm ctl audit verify", () => {
  async function ledgerWithCheckpoint() {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append({ reasonCode: "first" });
    await append({ reasonCode: "second" });
    await append({ reasonCode: "third" });
    await append({ reasonCode: "fourth" });
    await checkpoint(fake);
    return fake;
  }

  it("passes a ledger nobody touched", async () => {
    const fake = await ledgerWithCheckpoint();
    const result = await verify(fake);
    expect(errorsOf(result)).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.rows).toBe(4);
    expect(result.checkpoints).toBe(1);
  });

  it("finds a row changed in place", async () => {
    const fake = await ledgerWithCheckpoint();
    await asOwner(() =>
      client.query(
        `UPDATE audit_events SET reason_code = 'edited' WHERE seq = 2`
      )
    );
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("row_tampered");
  });

  it("finds a row that checks out by itself and no longer follows the one before", async () => {
    const fake = await ledgerWithCheckpoint();
    const { sha256Hex } = await import("@db/services/audit/keys");
    const { rowHashOf } = await import("@core/audit/chain");
    const rows = await database
      .select()
      .from(auditEvents)
      .orderBy(auditEvents.chainId, auditEvents.seq);
    const row = rows.find((candidate) => candidate.seq === 3);
    if (!row) throw new Error("No third row.");
    const elsewhere = "f".repeat(64);
    const rehashed = rowHashOf(
      elsewhere,
      Object.assign({}, row, {
        at: row.at.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
      }),
      sha256Hex
    );
    await asOwner(() =>
      client.query(
        `UPDATE audit_events SET prev_hash = $1, row_hash = $2 WHERE id = $3`,
        [elsewhere, rehashed, row.id]
      )
    );
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    const seqs = result.findings
      .filter((finding) => finding.code === "row_tampered")
      .map((finding) => finding.seq);
    expect(seqs).toContain(3);
  });

  it("finds a row taken out of the middle", async () => {
    const fake = await ledgerWithCheckpoint();
    await asOwner(() => client.query(`DELETE FROM audit_events WHERE seq = 2`));
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("row_deleted");
  });

  it("finds rows taken off the end, even with the head put back to match", async () => {
    const fake = await ledgerWithCheckpoint();
    await asOwner(async () => {
      await client.query(`DELETE FROM audit_events WHERE seq = 4`);
      await client.query(`
        UPDATE audit_chain_heads SET head_seq = 3,
          head_hash = (SELECT row_hash FROM audit_events WHERE seq = 3)`);
    });
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("chain_truncated");
  });

  it("finds rows taken off the front with a floor written to excuse it", async () => {
    const fake = await ledgerWithCheckpoint();
    await asOwner(async () => {
      await client.query(`DELETE FROM audit_events WHERE seq <= 4`);
      await client.query(`
        UPDATE audit_chain_heads SET floor_seq = 4, floor_hash = head_hash`);
    });
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("floor_premature");
  });

  it("a floor rubbed out of a signed leaf breaks what was signed, cut or no cut", async () => {
    const fake = await ledgerWithCheckpoint();
    expect(errorsOf(await verify(fake))).toEqual([]);
    await asOwner(async () => {
      await client.query(`UPDATE audit_checkpoint_heads SET floor_seq = NULL`);
    });
    const result = await verify(fake);
    expect(errorsOf(result)).toContain("checkpoint_leaf_mismatch");
  });

  it("the same with the front cut as well, and the floors are still held to what was signed", async () => {
    const fake = await ledgerWithCheckpoint();
    await asOwner(async () => {
      await client.query(`UPDATE audit_checkpoint_heads SET floor_seq = NULL`);
      await client.query(`DELETE FROM audit_events WHERE seq <= 4`);
      await client.query(`
        UPDATE audit_chain_heads SET floor_seq = 4, floor_hash = head_hash`);
    });
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("checkpoint_leaf_mismatch");
    expect(errorsOf(result)).toContain("floor_premature");
  });

  it("an edited floor on a signed leaf breaks the root", async () => {
    const fake = await ledgerWithCheckpoint();
    await asOwner(async () => {
      await client.query(`UPDATE audit_checkpoint_heads SET floor_seq = 2`);
    });
    expect(errorsOf(await verify(fake))).toContain("checkpoint_leaf_mismatch");
  });

  it("a floor that moved on a chain nothing ever signed has no record of moving", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (let index = 0; index < 4; index += 1) {
      await append({ subject: "d".repeat(32) });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await asOwner(async () => {
      await client.query(`DELETE FROM audit_events WHERE seq <= 2`);
      await client.query(`
        UPDATE audit_chain_heads SET floor_seq = 2, floor_hash = head_hash`);
    });
    expect(errorsOf(await verify(fake))).toContain("floor_unrecorded");
  });

  describe("a person's link to their rows", () => {
    const person = "e".repeat(32);

    it("cannot be taken out with a plain DELETE, or with their key first", async () => {
      await wipeTheLedger();
      await append({ subject: person });
      await expect(
        client.query(`DELETE FROM audit_subject_keys`)
      ).rejects.toThrow(/keeps a key/u);
      await expect(client.query(`DELETE FROM audit_subjects`)).rejects.toThrow(
        /keeps a person's link/u
      );
      expect(
        await listAuditEventsForSubject(database, { subjectHash: person })
      ).toHaveLength(1);
    });

    it("taken out by someone who can turn that off, is found", async () => {
      await wipeTheLedger();
      const fake = startFakeObjectLock();
      await append({ subject: person });
      await checkpoint(fake);
      expect(errorsOf(await verify(fake))).toEqual([]);
      await client.exec(`
        ALTER TABLE audit_subjects DISABLE TRIGGER USER;
        ALTER TABLE audit_subject_keys DISABLE TRIGGER USER;
        DELETE FROM audit_subject_keys;
        DELETE FROM audit_subjects;
        ALTER TABLE audit_subjects ENABLE TRIGGER USER;
        ALTER TABLE audit_subject_keys ENABLE TRIGGER USER;
      `);
      expect(errorsOf(await verify(fake))).toContain("subject_link_missing");
    });

    it("gone because their time came is accounted for, and nothing reads as wrong", async () => {
      await wipeTheLedger();
      const fake = startFakeObjectLock();
      await append({ subject: person });
      await checkpoint(fake);
      await scheduleSubjectKeyDestruction(database, {
        subjectHash: person,
        destroyAt: new Date(Date.now() - 1000),
      });
      expect(await destroyDueSubjectKeys(database, new Date())).toBe(1);
      await checkpoint(fake);
      expect(errorsOf(await verify(fake))).not.toContain(
        "subject_link_missing"
      );
    });
  });

  /** Everything agrees with its neighbour, which only proves someone did the sums. */
  async function recomputeTheChain() {
    const { sha256Hex } = await import("@db/services/audit/keys");
    const { genesisHash, rowHashOf } = await import("@core/audit/chain");
    await asOwner(async () => {
      await client.query(
        `UPDATE audit_events SET reason_code = 'edited' WHERE seq = 2`
      );
      const rows = await database
        .select()
        .from(auditEvents)
        .orderBy(auditEvents.seq);
      let previous = genesisHash(rows[0]?.chainId ?? "", sha256Hex);
      for (const row of rows) {
        const hash = rowHashOf(
          previous,
          {
            ...row,
            at: row.at.toISOString(),
            expiresAt: row.expiresAt.toISOString(),
          },
          sha256Hex
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each row depends on the last.
        await client.query(
          `UPDATE audit_events SET prev_hash = $1, row_hash = $2 WHERE id = $3`,
          [previous, hash, row.id]
        );
        previous = hash;
      }
      await client.query(`UPDATE audit_chain_heads SET head_hash = $1`, [
        previous,
      ]);
    });
  }

  it("finds a chain recomputed from an edit onwards", async () => {
    const fake = await ledgerWithCheckpoint();
    await recomputeTheChain();
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toEqual(["chain_recomputed"]);
  });

  it("still finds it with the database's copy of the pins rewritten, from the copy outside", async () => {
    const fake = await ledgerWithCheckpoint();
    await recomputeTheChain();
    await asOwner(() =>
      client.query(
        `UPDATE audit_checkpoint_heads SET head_hash = (SELECT head_hash FROM audit_chain_heads LIMIT 1)`
      )
    );
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("checkpoint_leaf_mismatch");
  });

  it("and with the root rewritten too, it fails on a signature nobody here can forge", async () => {
    const fake = await ledgerWithCheckpoint();
    await recomputeTheChain();
    const { checkpointRoot } = await import("@core/audit/chain");
    const { sha256Hex } = await import("@db/services/audit/keys");
    await asOwner(async () => {
      await client.query(
        `UPDATE audit_checkpoint_heads SET head_hash = (SELECT head_hash FROM audit_chain_heads LIMIT 1)`
      );
      const leaves = await database.select().from(auditCheckpointHeads);
      const root = checkpointRoot(
        leaves.map((leaf) => ({
          chainId: leaf.chainId,
          tier: leaf.tier,
          headSeq: leaf.headSeq,
          headHash: leaf.headHash,
          headAt: leaf.headAt.toISOString(),
          headExpiresAt: leaf.headExpiresAt?.toISOString() ?? null,
          floorSeq: leaf.floorSeq ?? 0,
          floorHash: leaf.floorHash,
          frontExpiresAt: leaf.frontExpiresAt?.toISOString() ?? null,
        })),
        sha256Hex
      );
      await client.query(`UPDATE audit_checkpoints SET merkle_root = $1`, [
        root,
      ]);
    });
    const result = await verify(fake);
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("checkpoint_bad_signature");
    expect(errorsOf(result)).toContain("anchor_mismatch");
  });

  it("finds a checkpoint removed from the database, by the copy still outside", async () => {
    const fake = await ledgerWithCheckpoint();
    await append();
    await checkpoint(fake);
    await asOwner(async () => {
      await client.query(
        `DELETE FROM audit_checkpoint_heads WHERE checkpoint_seq = 2`
      );
      await client.query(`DELETE FROM audit_checkpoints WHERE seq = 2`);
    });
    const result = await verify(fake);
    expect(errorsOf(result)).toContain("checkpoint_missing");
  });

  it("finds a copy that does not match, or is gone", async () => {
    const fake = await ledgerWithCheckpoint();
    const [key] = fake.keys();
    if (!key) throw new Error("Nothing was anchored.");
    fake.overwrite(key, new TextEncoder().encode('{"body":"something else"}'));
    expect(errorsOf(await verify(fake))).toContain("anchor_mismatch");
    fake.forget(key);
    expect(errorsOf(await verify(fake))).toContain("anchor_missing");
  });

  it("a signature by another key fails, because the verifier pins its own", async () => {
    const fake = await ledgerWithCheckpoint();
    const { publicKey } = (await import("node:crypto")).generateKeyPairSync(
      "ed25519"
    );
    const result = await verifyLedger(database, {
      keyring: { ...keyring, verifyKey: publicKey },
      anchor: anchorOn(fake).port,
      cell,
      now: now(),
      ctl,
    });
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("checkpoint_bad_signature");
  });

  it("with nothing outside to compare, production fails and development says so", async () => {
    await wipeTheLedger();
    await append();
    const checked = (production: boolean) =>
      verifyLedger(database, {
        keyring,
        anchor: undefined,
        cell,
        now: now(),
        ctl,
        production,
      });
    const live = await checked(true);
    expect(live.ok).toBe(false);
    expect(errorsOf(live)).toContain("anchor_unavailable");
    const dev = await checked(false);
    expect(errorsOf(dev)).not.toContain("anchor_unavailable");
    expect(dev.findings.map((finding) => finding.code)).toContain(
      "anchor_unavailable"
    );
  });

  it("reads every cell's copies, so moving the cell cannot leave the old ones unread", async () => {
    // Someone with the database, the signing key and the env: rewrite, re-sign, and anchor it
    // all afresh under a new cell. The copies under the old one are the only thing left to say.
    const fake = await ledgerWithCheckpoint();
    const moved = "another-cell";
    await wipeTheLedger();
    await append({ reasonCode: "rewritten" });
    await writeCheckpoint(database, {
      keyring,
      anchor: anchorOn(fake),
      cell: moved,
      now,
      ctl,
    });
    const result = await verifyLedger(database, {
      keyring,
      anchor: anchorOn(fake).port,
      cell: moved,
      now: now(),
      ctl,
    });
    expect(result.ok).toBe(false);
    expect(errorsOf(result)).toContain("anchor_extra");
  });

  it("says when nothing has been checkpointed lately", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append();
    await checkpoint(fake);
    const result = await verifyLedger(database, {
      keyring,
      anchor: anchorOn(fake).port,
      cell,
      now: now() + 3 * 60 * 60 * 1000,
      ctl,
    });
    expect(
      result.findings.some((finding) => finding.code === "checkpoint_stale")
    ).toBe(true);
  });

  it("names an irreversible action with nothing after it", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append({
      type: "action.irreversible_intent",
      target: { kind: "tool_call", id: "call-1" },
      at: Date.now() - 2 * 60 * 60 * 1000,
    });
    await checkpoint(fake);
    const result = await verify(fake);
    expect(
      result.findings.filter((finding) => finding.code === "intent_unresolved")
    ).toHaveLength(1);
    await append({
      type: "action.irreversible_done",
      target: { kind: "tool_call", id: "call-1" },
    });
    const after = await verify(fake);
    expect(
      after.findings.filter((finding) => finding.code === "intent_unresolved")
    ).toHaveLength(0);
  });

  it("takes a stopped ending as an ending too (OQ6)", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append({
      type: "action.irreversible_intent",
      target: { kind: "tool_call", id: "call-2" },
      at: Date.now() - 2 * 60 * 60 * 1000,
    });
    await append({
      type: "action.irreversible_stopped",
      target: { kind: "tool_call", id: "call-2" },
    });
    await checkpoint(fake);
    const result = await verify(fake);
    expect(
      result.findings.filter((finding) => finding.code === "intent_unresolved")
    ).toHaveLength(0);
  });
});

describe("the checkpoint", () => {
  it("holds nothing about anyone in what leaves the database", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append();
    await append({ subject: otherSubject });
    await checkpoint(fake);
    const [key] = fake.keys();
    const text = new TextDecoder().decode(fake.bytes(key ?? ""));
    const [chain] = await database.select().from(auditChainHeads);
    expect(text).not.toContain(chain?.chainId ?? "missing");
    expect(text).not.toContain(subject);
    expect(JSON.parse(text)).toMatchObject({
      body: { cell, seq: 1, chainsChanged: 2, rowsTotal: 2 },
    });
    expect(fake.locked(key ?? "")?.mode).toBe("COMPLIANCE");
    const [anchored] = await database.select().from(auditCheckpointAnchors);
    expect(anchored?.adapter).toBe("s3-object-lock");
    expect(anchored?.lockedUntil).not.toBeNull();
  });

  it("only pins what moved, and chains to the one before it", async () => {
    await wipeTheLedger();
    const fake = startFakeObjectLock();
    await append();
    const first = await checkpoint(fake);
    expect(first.chainsChanged).toBe(1);
    const quiet = await checkpoint(fake);
    expect(quiet.chainsChanged).toBe(0);
    await append({ subject: otherSubject });
    const third = await checkpoint(fake);
    expect(third.chainsChanged).toBe(1);
    const rows = await database
      .select()
      .from(auditCheckpoints)
      .orderBy(auditCheckpoints.seq);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(errorsOf(await verify(fake))).toEqual([]);
  });

  it("a store that is down costs the copy, and the next run sends it", async () => {
    await wipeTheLedger();
    let down = true;
    const fake = startFakeObjectLock({ down: () => down });
    await append();
    const failed = await checkpoint(fake);
    expect(failed.anchored).toBe(false);
    expect(failed.anchorFailure).toBeDefined();
    expect(await database.select().from(auditCheckpoints)).toHaveLength(1);
    expect(fake.keys()).toEqual([]);
    down = false;
    const next = await checkpoint(fake);
    expect(next.anchored).toBe(true);
    expect(fake.keys()).toHaveLength(2);
    expect(errorsOf(await verify(fake))).toEqual([]);
  });
});

describe("the keys", () => {
  it("in production, nothing is assumed", () => {
    const reading = readAuditKeyring(() => undefined, true);
    expect(reading.keyring).toBeUndefined();
    expect(reading.issues.join(" ")).toContain("AUDIT_MASTER_KEY");
  });

  it("a key of the wrong size is refused and not printed", () => {
    const secret = Buffer.alloc(9, 1).toString("base64");
    const reading = readAuditKeyring(
      (name) => (name === "AUDIT_MASTER_KEY" ? secret : undefined),
      true
    );
    expect(reading.keyring).toBeUndefined();
    expect(reading.issues.join(" ")).not.toContain(secret);
  });

  it("without keys in production, a subject's row cannot be written", async () => {
    await wipeTheLedger();
    await expect(
      appendAuditEvent(
        database,
        { type: "connector.read", actor: { kind: "agent" }, subject },
        { keyring: undefined, now }
      )
    ).rejects.toMatchObject({ code: "audit.key_missing" });
    const [count] = await database
      .select({ n: sql<number>`count(*)` })
      .from(auditEvents);
    expect(Number(count?.n)).toBe(0);
  });
});
