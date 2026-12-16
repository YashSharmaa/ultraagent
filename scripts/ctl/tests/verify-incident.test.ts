/**
 * What opened the founders' Tuesday incidents (decision DOP1): an `incident_opened` row at 02:23,
 * the nightly verify's own minute (`agent/schedules/audit-verify.ts`), actor `audit-verify`, no
 * markets. Two writers stored an override with no ledger row of its own, the browser holding a
 * site that refused it (`holdSite`) and a beta invite's allowlist, so every verify after read the
 * stored row as one put in behind the ledger's back (`override_unrecorded`). And the incident was
 * named after the first finding, a warning on a development cell, so one cause could open two.
 * Real commands, real SQL and a real folder for the copies outside, as `ledger.test.ts` has them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { auditEvents } from "@db/schema/audit";
import { controlPlaneOverrides } from "@db/schema/control-plane";
import { complianceIncidents } from "@db/schema/compliance";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import {
  setControlPlaneOverride,
  unsetControlPlaneOverride,
} from "@db/services/control-plane";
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
const subject = "e".repeat(32);
const now = Date.parse("2026-11-17T02:23:00.000Z");
let folder = "";

const ledgerEnvironment = {
  AUDIT_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
  AUDIT_SIGNING_KEY: seed,
  AUDIT_VERIFY_KEY: verifyKey,
};

async function runCommand(args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) =>
      new Map(
        Object.entries({ ...ledgerEnvironment, AUDIT_ANCHOR_DIR: folder })
      ).get(name),
    production: false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const { keyring } = readAuditKeyring(
  (name) => new Map(Object.entries(ledgerEnvironment)).get(name),
  false
);

/** An ordinary day on the ledger, signed and copied outside, as the hourly job leaves it. */
async function anOrdinaryDay() {
  for (let index = 0; index < 4; index += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One chain, in order.
    await appendAuditEvent(
      database,
      {
        type: "connector.read",
        actor: { kind: "agent" },
        subject,
        market: "us",
        reasonCode: `read-${String(index)}`,
        at: now - 3_600_000 + index,
      },
      { keyring, now: () => now }
    );
  }
  expect((await runCommand(["audit", "checkpoint"])).code).toBe(0);
}

/** A site the browser holds, written as `holdSite` writes it: no ledger row of its own. */
const heldSite = {
  actor: "browser-worker",
  reason: "The site refused the browser",
  path: "browser.stops",
  value: [
    {
      domain: "made-up-shop.example",
      policy: "human_only",
      reason: "blocked",
      at: "2026-11-09T18:40:00.000Z",
    },
  ],
};

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "ctl-verify-incident-"));
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
    ALTER TABLE audit_checkpoint_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_event_details, audit_subjects,
      audit_subject_keys, audit_checkpoints, audit_checkpoint_heads, audit_checkpoint_anchors,
      telemetry_spans, telemetry_points, compliance_incidents, control_plane_overrides,
      control_plane_override_audit CASCADE;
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

describe("the Tuesday incidents (DOP1)", () => {
  it("a site the browser held is on the ledger, so the night's verify passes and opens nothing", async () => {
    await anOrdinaryDay();
    await setControlPlaneOverride(database, heldSite, () => undefined);
    const set = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "config.override_set"));
    expect(set).toHaveLength(1);
    expect(set[0]?.actorKind).toBe("system");
    expect(set[0]?.rule).toBe("browser.stops");

    const night = await runCommand(["audit", "verify"]);
    expect(night.err).not.toContain("override_unrecorded");
    expect(night.code).toBe(0);
    expect(await database.select().from(complianceIncidents)).toEqual([]);
  });

  it("an override taken off by a writer with no record of its own is on the ledger too", async () => {
    await anOrdinaryDay();
    await setControlPlaneOverride(database, heldSite, () => undefined);
    await unsetControlPlaneOverride(
      database,
      { actor: "browser-worker", reason: "Lifted", path: heldSite.path },
      () => undefined
    );
    const unset = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "config.override_unset"));
    expect(unset).toHaveLength(1);
    expect((await runCommand(["audit", "verify"])).code).toBe(0);
  });

  it("an override put in behind the ledger still opens one incident, named for what failed", async () => {
    await anOrdinaryDay();
    // What someone with the owner's role could do, and what verify is there to find.
    await database.insert(controlPlaneOverrides).values({
      path: "markets.us.channels.imessage.enabled",
      value: false,
      updatedBy: "someone",
      reason: "Nobody ran pnpm ctl for this.",
    });
    const first = await runCommand(["audit", "verify"]);
    expect(first.code).toBe(1);
    // A development cell lists warnings before it, which fail nothing.
    expect(first.out).toContain("writer_owns_table");
    await runCommand(["audit", "verify"]);
    const incidents = await database.select().from(complianceIncidents);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.markets).toEqual([]);
    expect(incidents[0]?.openedBy).toBe("audit-verify");
    expect(incidents[0]?.summary).toContain("override_unrecorded");
    expect(incidents[0]?.summary).not.toContain("writer_owns_table");
    const failed = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "audit.verify_failed"));
    expect(failed.map((row) => row.reasonCode)).toEqual([
      "override_unrecorded",
      "override_unrecorded",
    ]);
  });
});
