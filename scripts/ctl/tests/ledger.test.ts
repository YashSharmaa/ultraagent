/**
 * `pnpm ctl` against the ledger: real commands, real SQL, a real folder for the copies outside
 * and real signatures, with exit codes, which are what a cron and an auditor read. Tampering
 * here is what someone with the database's owner role could do: turn the trigger off, change
 * the rows, turn it back on.
 */
import {
  createPublicKey,
  generateKeyPairSync,
  verify as verifySignature,
} from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { rowHashOf } from "@core/audit/chain";
import { rootSpanIdOf } from "@core/telemetry/trace";
import {
  auditEventDetails,
  auditEvents,
  auditSubjects,
  telemetryPoints,
  telemetrySpans,
  crisisCountReviews,
} from "@db/schema/audit";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { complianceIncidents } from "@db/schema/compliance";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { insertControlPlaneDecisions } from "@db/services/control-plane";
import { recordCost } from "@db/services/cost";
import {
  countCrisisReferral,
  readCrisisCountReview,
  recordDeliveredMessages,
  recordMessageSources,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const pair = generateKeyPairSync("ed25519");
const seed = pair.privateKey
  .export({ format: "der", type: "pkcs8" })
  .subarray(-32)
  .toString("base64");
const verifyKey = pair.publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");
const planted = "PLANTED-LEDGER-WORDS";
const subject = "c".repeat(32);
const traceId = "d".repeat(32);
const now = Date.parse("2026-11-05T12:00:00.000Z");
let folder: string;
let anchorDirectory = "";

const ledgerEnvironment = {
  AUDIT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  AUDIT_SIGNING_KEY: seed,
  AUDIT_VERIFY_KEY: verifyKey,
};

async function runCommand(
  args: readonly string[],
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly production?: boolean;
    readonly at?: number;
  } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) =>
      new Map(
        Object.entries(
          options.env ?? {
            ...ledgerEnvironment,
            AUDIT_ANCHOR_DIR: anchorDirectory,
          }
        )
      ).get(name),
    production: options.production ?? false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => options.at ?? now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const { keyring } = readAuditKeyring(
  (name) => new Map(Object.entries(ledgerEnvironment)).get(name),
  false
);
const write = (event: Parameters<typeof appendAuditEvent>[1]) =>
  appendAuditEvent(database, event, { keyring, now: () => now });

async function plantRows(count = 5) {
  for (let index = 0; index < count; index += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One chain, in order.
    await write({
      type: "connector.read",
      actor: { kind: "agent" },
      subject,
      market: "us",
      traceId,
      reasonCode: `read-${String(index)}`,
      at: now - 60_000 + index,
    });
  }
}

async function tampered(statement: string) {
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    ${statement};
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
  `);
}

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

const rowsOfType = (type: string) =>
  database.select().from(auditEvents).where(eq(auditEvents.type, type));

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "ctl-ledger-"));
  anchorDirectory = folder;
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_event_details, audit_subjects,
      audit_subject_keys, audit_checkpoints, audit_checkpoint_heads, audit_checkpoint_anchors,
      cost_ledger, cost_spend_windows, cost_daily, delivered_messages, message_sources, telemetry_spans,
      telemetry_points, telemetry_rollups, crisis_referral_counts, compliance_incidents,
      control_plane_overrides, control_plane_override_audit, control_plane_decisions CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads ENABLE TRIGGER USER;
  `);
});

afterAll(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});

describe("pnpm ctl audit verify", () => {
  async function checkpointed() {
    await plantRows();
    const written = await runCommand(["audit", "checkpoint"]);
    expect(written.code).toBe(0);
    expect(written.out).toContain("anchored");
    expect(written.out).not.toContain("not anchored");
  }

  it("exits 0 on a ledger nobody touched, and says it ran, on the ledger", async () => {
    await checkpointed();
    const result = await runCommand(["audit", "verify"]);
    expect(result.out).toContain("ok");
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(await rowsOfType("audit.verify_ran")).toHaveLength(1);
  });

  it("a job run from here leaves the same telemetry a scheduled one does", async () => {
    await checkpointed();
    const spans = await database.select().from(telemetrySpans);
    expect(spans.map((span) => span.name)).toContain("audit.checkpoint");
    await runCommand(["audit", "verify"]);
    const points = await database.select().from(telemetryPoints);
    expect(points.map((point) => point.name)).toContain(
      "audit.checkpoint_age_seconds"
    );
  });

  it.each([
    [
      "a row changed in place",
      `UPDATE audit_events SET reason_code = 'changed' WHERE seq = 3 AND type = 'connector.read'`,
      "row_tampered",
    ],
    [
      "a row deleted",
      `DELETE FROM audit_events WHERE seq = 3 AND type = 'connector.read'`,
      "row_deleted",
    ],
    [
      "the newest rows deleted, with the head wound back to match",
      `DELETE FROM audit_events WHERE seq > 3 AND type = 'connector.read';
       UPDATE audit_chain_heads h SET head_seq = 3, head_hash = (
         SELECT row_hash FROM audit_events e WHERE e.chain_id = h.chain_id AND e.seq = 3
       ) WHERE h.chain_id LIKE '%:R13'`,
      "chain_truncated",
    ],
  ])("exits 1 on %s, and names it", async (_what, statement, code) => {
    await checkpointed();
    await tampered(statement);
    const result = await runCommand(["audit", "verify"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(code);
    expect(result.out).toContain("failed");
    expect(await rowsOfType("audit.verify_failed")).toHaveLength(1);
  });

  it("exits 1 on a chain recomputed from an edit on, however careful", async () => {
    await checkpointed();
    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "connector.read"))
      .orderBy(asc(auditEvents.seq));
    const chainId = rows[0]?.chainId ?? "";
    await tampered(
      `UPDATE audit_events SET reason_code = 'rewritten' WHERE chain_id = '${chainId}' AND seq = 2`
    );
    const fresh = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.chainId, chainId))
      .orderBy(asc(auditEvents.seq));
    let previous = fresh[0]?.prevHash ?? "";
    for (const row of fresh) {
      const next = rowHashOf(
        previous,
        {
          chainId: row.chainId,
          seq: row.seq,
          at: row.at.toISOString(),
          type: row.type,
          actorKind: row.actorKind,
          actorRef: row.actorRef,
          subjectRef: row.subjectRef,
          targetKind: row.targetKind,
          targetRef: row.targetRef,
          market: row.market,
          subnational: row.subnational,
          channel: row.channel,
          adapter: row.adapter,
          rule: row.rule,
          decision: row.decision,
          effectClass: row.effectClass,
          approvalId: row.approvalId,
          traceId: row.traceId,
          policyVersion: row.policyVersion,
          reasonCode: row.reasonCode,
          itemCount: row.itemCount,
          detailCommit: row.detailCommit,
          tier: row.tier,
          expiresAt: row.expiresAt.toISOString(),
        },
        sha256
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- Row by row, like an attacker has to.
      await tampered(
        `UPDATE audit_events SET prev_hash = '${previous}', row_hash = '${next}' WHERE id = '${row.id}'`
      );
      previous = next;
    }
    await tampered(
      `UPDATE audit_chain_heads SET head_hash = '${previous}' WHERE chain_id = '${chainId}'`
    );
    // Row by row it now reads clean. Only what was pinned, and copied outside, can say otherwise.
    const result = await runCommand(["audit", "verify"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("chain_recomputed");
    expect(result.err).not.toContain("row_tampered");
  });

  it("exits 1 when a copy outside has gone", async () => {
    await checkpointed();
    const copies = readdirSync(folder, { recursive: true }).map(String);
    const file = copies.find((name) => name.endsWith(".json"));
    expect(file).toBeDefined();
    rmSync(join(folder, file ?? ""));
    const result = await runCommand(["audit", "verify"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("anchor_missing");
  });

  it("opens one incident for a failure that goes on failing", async () => {
    await checkpointed();
    await tampered(
      `UPDATE audit_events SET reason_code = 'changed' WHERE seq = 3 AND type = 'connector.read'`
    );
    await runCommand(["audit", "verify"]);
    await runCommand(["audit", "verify"]);
    const incidents = await database.select().from(complianceIncidents);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.summary).toContain("row_tampered");
    expect(incidents[0]?.closedAt).toBeNull();
    expect(await rowsOfType("incident.opened")).toHaveLength(1);
  });
});

describe("pnpm ctl audit export", () => {
  it("is a folder an auditor can check with only the public key", async () => {
    await plantRows();
    await write({
      type: "purchase.intent_created",
      actor: { kind: "agent" },
      subject,
      detail: { payee: planted, amountMinor: 987_654, currency: "USD" },
    });
    await runCommand(["audit", "checkpoint"]);
    const out = join(folder, "bundle");
    const result = await runCommand(["audit", "export", "--out", out]);
    expect(result.code).toBe(0);
    const names = readdirSync(out).toSorted();
    expect(names).toEqual([
      "anchor-copies.ndjson",
      "anchor-receipts.ndjson",
      "checkpoints.ndjson",
      "config.json",
      "declarations.json",
      "events.ndjson",
      "manifest.json",
      "manifest.sig",
      "retention.json",
      "verification.json",
    ]);
    const manifest = readFileSync(join(out, "manifest.json"), "utf8");
    const signature = readFileSync(join(out, "manifest.sig"), "utf8");
    expect(
      verifySignature(
        null,
        Buffer.from(manifest),
        createPublicKey({
          key: Buffer.from(verifyKey, "base64"),
          format: "der",
          type: "spki",
        }),
        Buffer.from(signature, "base64")
      )
    ).toBe(true);
    const parsed: unknown = JSON.parse(manifest);
    expect(parsed).toMatchObject({ verified: true, rows: 6, checkpoints: 1 });
    for (const name of names) {
      const text = readFileSync(join(out, name), "utf8");
      // Nobody's payee or amount is in here: details stay out of what can be handed over.
      expect(text).not.toContain(planted);
      expect(text).not.toContain("987654");
    }
    const digests = z
      .object({ sha256: z.record(z.string(), z.string()) })
      .parse(parsed).sha256;
    for (const [name, digest] of Object.entries(digests)) {
      expect(sha256(readFileSync(join(out, name), "utf8"))).toBe(digest);
    }
    const events = readFileSync(join(out, "events.ndjson"), "utf8").split("\n");
    expect(events).toHaveLength(6);
    expect(events[0]).not.toContain("dedupeKey");
    // The detail is still there for whoever holds the person's key, and it is not in clear.
    expect(await database.select().from(auditEventDetails)).toHaveLength(1);
    expect(await rowsOfType("audit.export_created")).toHaveLength(1);
    expect(await rowsOfType("operator.audit_read")).toHaveLength(1);
  });

  it("says when what it wrote did not verify", async () => {
    await plantRows();
    await tampered(
      `UPDATE audit_events SET reason_code = 'changed' WHERE seq = 2 AND type = 'connector.read'`
    );
    const out = join(folder, "bundle");
    const result = await runCommand(["audit", "export", "--out", out]);
    expect(result.err).toContain("did not verify");
    expect(readFileSync(join(out, "verification.json"), "utf8")).toContain(
      "row_tampered"
    );
  });

  it("needs somewhere to put it", async () => {
    const result = await runCommand(["audit", "export"]);
    expect(result.code).toBe(2);
  });
});

describe("pnpm ctl trace and provenance", () => {
  async function aTurn() {
    await writeSpans(database, [
      {
        traceId,
        spanId: rootSpanIdOf(traceId),
        name: "turn",
        startedAt: now - 5000,
        durationMs: 4000,
        outcome: "ok",
        attributes: { market: "us", turn_key: "turn-99" },
      },
      {
        traceId,
        spanId: "1".repeat(16),
        parentSpanId: rootSpanIdOf(traceId),
        name: "model.call",
        startedAt: now - 4000,
        durationMs: 1000,
        outcome: "ok",
        attributes: {
          model: "a-model",
          input_tokens: 12,
          provider_response_id: "resp_abc",
        },
      },
      {
        traceId,
        spanId: "2".repeat(16),
        parentSpanId: rootSpanIdOf(traceId),
        name: "tool.execute",
        startedAt: now - 3000,
        durationMs: 500,
        outcome: "ok",
        attributes: {
          tool_name: "web_search",
          tool_call_id: "call-7",
          effect_class: "read",
        },
      },
    ]);
    await recordDeliveredMessages(database, [
      {
        traceId,
        turnKey: "turn-99",
        market: "us",
        channel: "telegram",
        adapter: "telegram",
        providerMessageId: "tg-555",
        outcome: "native",
        contentCommit: "e".repeat(32),
        kind: "say",
      },
    ]);
    await recordMessageSources(database, [
      {
        traceId,
        toolCallId: "call-7",
        sourceKind: "web",
        sourceRef: "f".repeat(32),
      },
    ]);
    await insertControlPlaneDecisions(database, [
      {
        market: "us",
        port: "search",
        adapter: "brave",
        rule: null,
        policyVersion: "v1",
        outcome: "deny",
        reason: "policy.region",
        at: new Date(now - 4500),
        traceId,
      },
    ]);
    await write({
      type: "policy.denied",
      actor: { kind: "system" },
      traceId,
      adapter: "brave",
      reasonCode: "policy.region",
      at: now - 4400,
    });
  }

  it("prints a timeline that links what was delivered, the ledger and the decisions", async () => {
    await aTurn();
    const result = await runCommand(["trace", traceId]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`trace ${traceId}`);
    expect(result.out).toMatch(/span\s+turn ok 4000ms/u);
    expect(result.out).toMatch(
      /span\s+model\.call ok 1000ms.*provider_response_id=resp_abc/u
    );
    expect(result.out).toMatch(
      /span\s+tool\.execute ok 500ms.*tool_call_id=call-7/u
    );
    expect(result.out).toMatch(
      /delivery say native channel=telegram.*message=tg-555/u
    );
    expect(result.out).toMatch(/source\s+web ref=f+ call=call-7/u);
    expect(result.out).toMatch(
      /decision deny policy\.region market=us port=search adapter=brave/u
    );
    expect(result.out).toMatch(/audit\s+policy\.denied chain=system:R13/u);
    // Oldest first, whatever table it came from.
    const offsets = [...result.out.matchAll(/^\+\s*(\d+)ms/gmu)].map((match) =>
      Number(match[1])
    );
    expect(offsets).toEqual(offsets.toSorted((a, b) => a - b));
    expect(offsets.length).toBe(7);
  });

  it("prints the same as JSON, with everything that can be read as JSON", async () => {
    await aTurn();
    const result = await runCommand(["trace", traceId, "--json"]);
    expect(result.code).toBe(0);
    const parsed = z
      .object({
        traceId: z.string(),
        spans: z.array(z.object({ name: z.string() })),
        delivered: z.array(z.object({ providerMessageId: z.string() })),
        sources: z.array(z.object({ sourceRef: z.string() })),
        decisions: z.array(z.object({ reason: z.string() })),
        audit: z.array(z.object({ type: z.string() })),
      })
      .parse(JSON.parse(result.out));
    expect(parsed.traceId).toBe(traceId);
    expect(parsed.spans).toHaveLength(3);
    expect(parsed.delivered[0]?.providerMessageId).toBe("tg-555");
    expect(parsed.decisions[0]?.reason).toBe("policy.region");
    expect(parsed.audit[0]?.type).toBe("policy.denied");
  });

  it("finds it from a turn key or a provider's message id", async () => {
    await aTurn();
    for (const reference of ["turn-99", "tg-555"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time reads clearer.
      const result = await runCommand(["trace", reference]);
      expect(result.code).toBe(0);
      expect(result.out).toContain(`trace ${traceId}`);
    }
  });

  it("reading a trace goes on the ledger, by a keyed hash of who", async () => {
    await aTurn();
    await runCommand(["trace", traceId]);
    const reads = await rowsOfType("operator.trace_read");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.traceId).toBe(traceId);
    expect(reads[0]?.actorRef).toBeTruthy();
    expect(reads[0]?.actorRef).not.toContain("test-operator");
  });

  // Cold audit 255: the person whose trace it is sees the read on their own record.
  it("names the trace's owner on the read, from trace and from provenance", async () => {
    await aTurn();
    await recordCost(database, {
      at: now - 4000,
      traceId,
      subjectRef: subject,
      market: "us",
      port: "llm",
      adapter: "openai",
      model: "a-model",
      kind: "model",
      windowStarts: [],
      costMicros: 1000,
    });
    await runCommand(["trace", traceId]);
    await runCommand(["provenance", "tg-555"]);
    const [owner] = await database
      .select({ id: auditSubjects.subjectId })
      .from(auditSubjects)
      .where(eq(auditSubjects.subjectHash, subject));
    const reads = await rowsOfType("operator.trace_read");
    expect(owner?.id).toBeTruthy();
    expect(reads.map(({ subjectRef }) => subjectRef)).toEqual([
      owner?.id,
      owner?.id,
    ]);
  });

  it("refuses something it has never heard of", async () => {
    const result = await runCommand(["trace", "turn-nothing"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Nothing is on record");
    expect((await runCommand(["trace"])).code).toBe(2);
  });

  it("takes a delivered message back to its tool calls and what they read", async () => {
    await aTurn();
    const result = await runCommand(["provenance", "tg-555"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("say native on telegram");
    expect(result.out).toContain(`trace ${traceId}`);
    expect(result.out).toMatch(
      /tool web_search ok 500ms call=call-7 effect=read/u
    );
    expect(result.out).toMatch(/source web ref=f+ call=call-7/u);
    expect(await rowsOfType("operator.trace_read")).toHaveLength(1);
  });
});

describe("pnpm ctl slo", () => {
  const point = (
    name: "turn.delivered" | "turn.first_bubble" | "presence.latency",
    value: number,
    kind?: string
  ) => ({
    name,
    value,
    labels: kind ? { kind, market: "us" } : { market: "us" },
    at: now - 60_000,
  });
  /** The points, then the minute job that keeps each target's exact counts (SPEED-CERT). */
  async function rolledUp(points: readonly ReturnType<typeof point>[]) {
    await writeMetricPoints(database, points);
    const { rollUpTelemetry } = await import("@db/services/rollups");
    await rollUpTelemetry(database, { now });
  }
  const many = (
    count: number,
    name: Parameters<typeof point>[0],
    from: number,
    kind?: string
  ) =>
    Array.from({ length: count }, (_, index) =>
      point(name, from + index, kind)
    );

  it("says nothing was measured when nothing was, and that is not a pass", async () => {
    const result = await runCommand(["slo"]);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/^cell us-1, against docs\/architecture.md/u);
    expect(result.out).toMatch(
      /no data\s+Tool-free reply fully delivered: target 2000ms; median no data \(0 of 0 at or under, 0 hours\)/u
    );
    expect(result.out).not.toMatch(/^certified/mu);
  });

  // The old reading said "met" for the typing signal from 2 samples and "missed" from 3 (decision
  // SS1 re-baselines this case): a verdict now needs the counts to carry it, either way.
  it("certifies from exact counts, and exits 1 on a miss and on nothing else", async () => {
    await rolledUp([
      ...many(10, "presence.latency", 90),
      ...many(30, "turn.delivered", 2100, "tool_free"),
    ]);
    const result = await runCommand(["slo"]);
    expect(result.out).toMatch(
      /^certified\s+Typing or read signal after webhook: target 150ms; median certified \(10 of 10 at or under, 1 hour\)/mu
    );
    expect(result.out).toMatch(
      /^missed\s+Tool-free reply fully delivered: target 2000ms; median missed \(0 of 30 at or under, 1 hour\); p90 missed \(0 of 30 at or under, 1 hour\), reported beside; read off histograms: p50 \d+ms/mu
    );
    expect(result.code).toBe(1);
  });

  it("is never met on too few, however good they look, and a p90 needs 29", async () => {
    await rolledUp([
      ...many(12, "turn.delivered", 1000, "tool_free"),
      ...many(12, "turn.first_bubble", 900, "tool_free"),
    ]);
    const result = await runCommand(["slo"]);
    // The last bubble's p90 is said beside, so its median carries the line.
    expect(result.out).toMatch(
      /^certified\s+Tool-free reply fully delivered: target 2000ms; median certified \(12 of 12 at or under, 1 hour\); p90 not enough \(12 of 12 at or under, 1 hour, a bar here needs 29\), reported beside/mu
    );
    // The first bubble's p90 is the founders' target, so too few holds the line at not enough.
    expect(result.out).toMatch(
      /^not enough\s+Tool-free reply's first bubble delivered: target 2000ms; median certified \(12 of 12 at or under, 1 hour\); p90 not enough \(12 of 12 at or under, 1 hour, a bar here needs 29\);/mu
    );
    expect(result.code).toBe(0);
  });

  it("does not count a turn of another kind against a target", async () => {
    await rolledUp(many(30, "turn.delivered", 9000, "tools"));
    const result = await runCommand(["slo"]);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/no data\s+Tool-free reply fully delivered/u);
  });

  it("still answers once the points have gone, from the counts the minute job kept", async () => {
    await rolledUp(many(30, "turn.first_bubble", 1000, "tool_free"));
    await client.exec("DELETE FROM telemetry_points");
    const result = await runCommand(["slo", "--json"]);
    const parsed = z
      .object({
        cell: z.string(),
        rows: z.array(
          z.object({
            target: z.object({ id: z.string() }),
            verdict: z.string(),
            certificate: z.object({
              tail: z
                .object({ good: z.number(), total: z.number() })
                .optional(),
            }),
          })
        ),
      })
      .parse(JSON.parse(result.out));
    expect(parsed.cell).toBe("us-1");
    const first = parsed.rows.find(
      (row) => row.target.id === "tool_free_first_bubble"
    );
    expect(first?.verdict).toBe("certified");
    expect(first?.certificate.tail).toEqual({
      ...first?.certificate.tail,
      good: 30,
      total: 30,
    });
    expect(result.code).toBe(0);
  });
});

describe("pnpm ctl economics, a day against the ceiling (N11, SS5)", () => {
  // 2026-11-05 and the day before, in India, whose beta ceiling is $0.60 a day.
  const day = (offset: number) => now - offset * 86_400_000 - 1000;
  const spent = (subjectRef: string, at: number, costMicros: number) =>
    recordCost(database, {
      at,
      subjectRef,
      market: "in",
      port: "llm",
      adapter: "openai",
      model: "a-model",
      kind: "model",
      costMicros,
      population: "tester",
      windowStarts: [],
    });

  it("reads the mean over people and counts the days at each line, with no one named", async () => {
    await spent("a".repeat(32), day(0), 100_000);
    await spent("a".repeat(32), day(1), 500_000);
    await spent("b".repeat(32), day(0), 700_000);
    const result = await runCommand([
      "economics",
      "--market",
      "in",
      "--month",
      "2026-11",
      "--population",
      "tester",
    ]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "a day per active person against in's ceiling of $0.60 (degrading at $0.48): 2 people, 3 person-days; mean $0.45"
    );
    // One day past the degrade line, and the one past the ceiling counts at it.
    expect(result.out).toMatch(/at the degrade line 2 of 3 \(exact 95%/u);
    expect(result.out).toMatch(/at the ceiling 1 of 3 \(exact 95%/u);
    expect(result.out).not.toContain("a".repeat(32));
  });
});

describe("pnpm ctl cost", () => {
  const cost = (fields: Partial<Parameters<typeof recordCost>[1]>) =>
    recordCost(database, {
      at: now - 1000,
      subjectRef: subject,
      market: "us",
      port: "llm",
      adapter: "openai",
      model: "a-model",
      kind: "model",
      windowStarts: [],
      ...fields,
    });

  it("adds up by market, adapter, model and person", async () => {
    await cost({ costMicros: 1_500_000, inputTokens: 100, outputTokens: 20 });
    await cost({
      costMicros: 500_000,
      market: "in",
      subjectRef: "e".repeat(32),
    });
    expect((await runCommand(["cost"])).out).toContain("us: $1.5000, 1 calls");
    expect((await runCommand(["cost"])).out).toContain("in: $0.5000, 1 calls");
    expect((await runCommand(["cost", "--by", "adapter"])).out).toContain(
      "openai: $2.0000, 2 calls"
    );
    expect((await runCommand(["cost", "--by", "model"])).out).toContain(
      "a-model: $2.0000"
    );
    // A person prints as an alias for this run, never as a hash, whole or cut (OV27, B7).
    const byUser = await runCommand(["cost", "--by", "user", "--market", "us"]);
    expect(byUser.out).toContain("person 1: $1.5000");
    expect(byUser.out).not.toContain(subject.slice(0, 8));
    expect(byUser.out).not.toContain("e".repeat(8));
    const byIdentity = await runCommand(["cost", "--by", "identity"]);
    expect(byIdentity.out).toContain("identity 1: $1.5000");
    expect(byIdentity.out).toContain("identity 2: $0.5000");
    expect((await runCommand(["cost", "--by", "nonsense"])).code).toBe(2);
  });

  it("never reads an unknown cost as nothing, and says a total is a floor", async () => {
    await cost({ costMicros: 1_000_000 });
    await cost({ unknownReason: "usage_not_reported" });
    const result = await runCommand(["cost"]);
    expect(result.out).toContain(
      "us: at least $1.0000, plus 1 call of unknown cost, 2 calls"
    );
    expect(result.out).toContain("These totals are a floor, not a bill.");
  });

  it("leaves out what is too old", async () => {
    await cost({ costMicros: 1_000_000, at: now - 40 * 86_400_000 });
    expect((await runCommand(["cost"])).out).toContain("(nothing on record)");
    expect((await runCommand(["cost", "--since", "60d"])).out).toContain(
      "$1.0000"
    );
  });

  it("says which route and model served each turn, for the founders' own runs alone (SXS4-4)", async () => {
    // The acceptance run's ledger said how many calls each route had, never which model served a
    // turn: two of its turns, a call no trace carried, and a tester's turn, which is never read.
    const reply = "a".repeat(32);
    const research = "b".repeat(32);
    const tester = "f".repeat(32);
    await cost({
      at: now - 60_000,
      traceId: reply,
      route: "reply",
      model: "gpt-6.1-terra",
      attempt: "first",
      costMicros: 4320,
      inputTokens: 12_000,
      cachedTokens: 8400,
      outputTokens: 60,
      reasoningTokens: 10,
      population: "founder",
    });
    await cost({
      at: now - 50_000,
      traceId: research,
      route: "coordinator",
      model: "gpt-6.1-terra",
      attempt: "first",
      costMicros: 9000,
      population: "founder",
    });
    await cost({
      at: now - 40_000,
      traceId: research,
      route: "deep",
      model: "gpt-6.2-sol",
      attempt: "first",
      costMicros: 30_000,
      population: "founder",
    });
    await cost({
      at: now - 30_000,
      route: "memory",
      model: "gpt-6-luna",
      costMicros: 70,
      population: "founder",
    });
    await cost({
      at: now - 20_000,
      traceId: tester,
      subjectRef: "e".repeat(32),
      route: "reply",
      model: "gpt-6.1-terra",
      costMicros: 1000,
      population: "tester",
    });
    const result = await runCommand(["cost", "turns", "--since", "1h"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      `turn 1, 2026-11-05T11:59:00Z, trace ${reply}:\n  reply gpt-6.1-terra first on openai (llm): $0.0043, 1 calls, 12000 in (8400 cached), 60 out (10 reasoning)`
    );
    expect(result.out).toContain(
      `turn 2, 2026-11-05T11:59:10Z, trace ${research}:\n  coordinator gpt-6.1-terra first on openai (llm)`
    );
    expect(result.out).toContain("  deep gpt-6.2-sol first on openai (llm)");
    expect(result.out).toContain(
      "calls on no turn's trace, from 2026-11-05T11:59:30Z:\n  memory gpt-6-luna on openai (llm)"
    );
    expect(result.out).not.toContain(tester);
    const read = z
      .object({
        turns: z.array(
          z.object({
            traceId: z.string().nullable(),
            calls: z.array(
              z.object({ route: z.string().nullable(), model: z.string() })
            ),
          })
        ),
      })
      .parse(
        JSON.parse(
          (await runCommand(["cost", "turns", "--since", "1h", "--json"])).out
        )
      );
    expect(
      read.turns.map((turn) => [
        turn.traceId,
        turn.calls.map(({ route, model }) => `${route ?? "none"} ${model}`),
      ])
    ).toEqual([
      [reply, ["reply gpt-6.1-terra"]],
      [research, ["coordinator gpt-6.1-terra", "deep gpt-6.2-sol"]],
      [null, ["memory gpt-6-luna"]],
    ]);
    // A tester's or the public's turns, one by one, would single a person out.
    for (const population of ["tester", "public", "none"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each refusal on its own.
      const refused = await runCommand([
        "cost",
        "turns",
        "--population",
        population,
      ]);
      expect(refused.code).toBe(2);
      expect(refused.err).toContain("would single a person out");
    }
  });
});

describe("pnpm ctl crisis-report", () => {
  it("counts by state, in a year, with no one in it", async () => {
    const at = Date.parse("2026-03-01T00:00:00Z");
    await countCrisisReferral(database, { state: "CA", market: "us", at });
    await countCrisisReferral(database, {
      state: "CA",
      market: "us",
      at: at + 86_400_000,
    });
    await countCrisisReferral(database, { state: "unknown", market: "us", at });
    await countCrisisReferral(database, {
      state: "CA",
      market: "us",
      at: Date.parse("2025-03-01T00:00:00Z"),
    });
    const result = await runCommand(["crisis-report", "--year", "2026"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("CA: 2");
    expect(result.out).toContain("unknown: 1");
    expect(result.out).toContain("not legal advice");
    const one = await runCommand([
      "crisis-report",
      "--year",
      "2026",
      "--state",
      "US-CA",
    ]);
    expect(one.out).toContain("CA: 2");
    expect(one.out).not.toContain("unknown: 1");
    expect((await runCommand(["crisis-report"])).code).toBe(2);
  });
});

describe("pnpm ctl crisis-report --reviewed-by", () => {
  const review = (...more: readonly string[]) =>
    runCommand(["crisis-report", "--year", "2025", ...more]);

  it("says nothing is published until someone has looked", async () => {
    await countCrisisReferral(database, {
      state: "WA",
      market: "us",
      at: Date.parse("2025-03-01T00:00:00Z"),
    });
    const result = await review();
    expect(result.code).toBe(0);
    expect(result.out).toContain("no number for 2025 is published");
    expect(await readCrisisCountReview(database, 2025)).toBeUndefined();
  });

  it("is what lets a year's counts go up, as they stood when someone looked, on the ledger", async () => {
    await database.delete(crisisCountReviews);
    await countCrisisReferral(database, {
      state: "OR",
      market: "us",
      at: Date.parse("2025-05-01T00:00:00Z"),
    });
    const before = (await review()).out;
    const result = await review("--reviewed-by", "Someone Real");
    expect(result.code).toBe(0);
    expect(result.out).toContain("as Someone Real looked at them");
    const row = await readCrisisCountReview(database, 2025);
    expect(row?.reviewedBy).toBe("Someone Real");
    expect(row?.states).toEqual(
      expect.arrayContaining([expect.objectContaining({ state: "OR" })])
    );
    expect(before).not.toContain("as Someone Real");
    const [ledgerRow] = await rowsOfType("crisis.count_reviewed");
    expect(ledgerRow).toMatchObject({
      rule: "year:2025",
      itemCount: row?.total,
      actorKind: "operator",
    });
    // A name is the operator's, and it stays off the chain.
    expect(JSON.stringify(ledgerRow)).not.toContain("Someone Real");
  });

  it("refuses one state, a year not yet over, and no name", async () => {
    expect((await review("--reviewed-by", "  ")).code).toBe(2);
    expect(
      (await review("--reviewed-by", "Someone", "--state", "WA")).code
    ).toBe(2);
    const open = await runCommand([
      "crisis-report",
      "--year",
      String(new Date(now).getUTCFullYear()),
      "--reviewed-by",
      "Someone",
    ]);
    expect(open.code).toBe(1);
    expect(open.err).toContain("not over");
  });
});

describe("pnpm ctl set and unset, on the ledger", () => {
  it("a change and its row are one thing", async () => {
    const set = await runCommand([
      "set",
      "markets.au.channels.imessage.enabled",
      "false",
      "--reason",
      `Vendor incident ${planted}`,
    ]);
    expect(set.code).toBe(0);
    const [row] = await rowsOfType("config.override_set");
    expect(row).toMatchObject({
      market: "au",
      rule: "markets.au.channels.imessage.enabled",
      decision: "unset:false",
      tier: "R24",
      actorKind: "operator",
    });
    expect(row?.actorRef).toBeTruthy();
    expect(row?.actorRef).not.toContain("test-operator");
    // The reason an operator typed is in the override's own audit row, not on the chain.
    expect(JSON.stringify(row)).not.toContain(planted);
    const unset = await runCommand([
      "unset",
      "markets.au.channels.imessage.enabled",
      "--reason",
      "Recovered",
    ]);
    expect(unset.code).toBe(0);
    const [undone] = await rowsOfType("config.override_unset");
    expect(undone?.decision).toBe("false:unset");
  });

  // Three `set`s, each validating the whole control plane in a transaction: 0.9 s alone and 1.9 s
  // under a load of 17 (known-issues, the load rows; decision DTS6).
  it("a kill and a market's status get a row of their own", async () => {
    await runCommand([
      "set",
      "adapters.brave.enabled",
      "false",
      "--reason",
      "x",
    ]);
    const [killed] = await rowsOfType("adapter.killed");
    expect(killed?.adapter).toBe("brave");
    await runCommand([
      "set",
      "markets.au.adapters.openai.enabled",
      "false",
      "--reason",
      "x",
    ]);
    expect(await rowsOfType("adapter.killed")).toHaveLength(2);
    await runCommand(["set", "markets.au.status", "off", "--reason", "x"]);
    const [status] = await rowsOfType("market.status_changed");
    expect(status?.market).toBe("au");
    expect(status?.decision).toBe("unset:off");
  }, 15_000);

  it("no row means no change", async () => {
    await client.exec(`
      CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'The ledger is down.'; END $$;
      CREATE TRIGGER test_refuse BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION test_refuse();
    `);
    try {
      const result = await runCommand([
        "set",
        "markets.au.channels.imessage.enabled",
        "false",
        "--reason",
        "x",
      ]);
      expect(result.code).not.toBe(0);
      expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
      expect(await database.select().from(controlPlaneOverrideAudit)).toEqual(
        []
      );
    } finally {
      await client.exec(`
        DROP TRIGGER test_refuse ON audit_events;
        DROP FUNCTION test_refuse();
      `);
    }
  });

  it("a kill is not held up by a key this shell does not have", async () => {
    const result = await runCommand(
      [
        "set",
        "markets.au.channels.imessage.enabled",
        "false",
        "--reason",
        "Now",
      ],
      { env: {}, production: true }
    );
    expect(await database.select().from(controlPlaneOverrides)).toHaveLength(1);
    const [row] = await rowsOfType("config.override_set");
    expect(row?.actorRef).toBeNull();
    expect(row?.rule).toBe("markets.au.channels.imessage.enabled");
    expect(result.out).toContain("null -> false");
  });
});

describe("pnpm ctl audit hold", () => {
  it("holds a tier-expired row past its time, and letting go lets it end", async () => {
    await write({
      type: "connector.read",
      actor: { kind: "agent" },
      at: Date.parse("2020-01-01T00:00:00Z"),
    });
    const held = await runCommand([
      "audit",
      "hold",
      "set",
      "--reason",
      "matter-7",
    ]);
    expect(held.code).toBe(0);
    const id = /hold ([0-9a-f-]+):/u.exec(held.out)?.[1] ?? "";
    await runCommand(["audit", "retention"]);
    expect(await rowsOfType("connector.read")).toHaveLength(1);
    expect((await runCommand(["audit", "hold", "release", id])).code).toBe(0);
    const purged = await runCommand(["audit", "retention"]);
    expect(purged.code).toBe(0);
    expect(await rowsOfType("connector.read")).toEqual([]);
    expect(await rowsOfType("legal_hold.set")).toHaveLength(1);
    expect(await rowsOfType("legal_hold.released")).toHaveLength(1);
  });

  it("wants a code, not a sentence", async () => {
    const result = await runCommand([
      "audit",
      "hold",
      "set",
      "--reason",
      "a sentence with a name in it",
    ]);
    expect(result.code).toBe(2);
  });
});
