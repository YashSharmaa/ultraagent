/**
 * `pnpm ctl audit cell-move` on a throwaway ledger left as one is after a move (decision OPH1):
 * checkpoints signed on a development machine under cell us-1, each copied to its folder, and
 * then, from the new host's first hour, checkpoints under au-1 that nothing outside holds.
 * Verify fails on the move until it is recorded, naming every error; the record needs a founder's
 * name, a code and a proof from the database and the verify key alone; it is written once; and
 * from then on verify fails only on what is really missing, which the next copy sent closes.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { checkpointGenesis, checkpointText } from "@core/audit/chain";
import { auditCheckpoints, auditEvents } from "@db/schema/audit";
import { complianceIncidents } from "@db/schema/compliance";
import { writeCheckpoint } from "@db/services/audit/checkpoint";
import {
  readAuditKeyring,
  sha256Hex,
  signCheckpoint,
} from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { consoleOverview } from "@db/services/operator-console";
import { runCtl } from "../commands";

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
const { keyring } = readAuditKeyring(
  (name) => new Map(Object.entries(ledgerEnvironment)).get(name),
  false
);
const ctl = { market: "deployment", signal: new AbortController().signal };
const mac = { ...controlPlane, cell: { ...controlPlane.cell, id: "us-1" } };
const host = { ...controlPlane, cell: { ...controlPlane.cell, id: "au-1" } };
/** One throwaway ledger, its clock, and `pnpm ctl` against it as a development machine or the host. */
function aLedger() {
  const folder = mkdtempSync(join(tmpdir(), "cell-move-"));
  const client = new PGlite();
  const database = drizzle(client);
  let clock = Date.parse("2026-11-23T08:00:00.000Z");
  const now = () => clock;
  const run = async (
    args: readonly string[],
    plane: typeof controlPlane = host
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCtl(args, {
      file: plane,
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
      now,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  /** An hour passes, and something happens in it. */
  const anHour = async () => {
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
  };
  /** What the host's hourly job did: sign under au-1, with no store outside to send a copy to. */
  const onTheHost = async () => {
    if (!keyring) throw new Error("No keyring.");
    await anHour();
    return writeCheckpoint(database, {
      keyring,
      anchor: undefined,
      cell: "au-1",
      now,
      ctl,
    });
  };
  return { client, database, run, anHour, onTheHost, now };
}

const move = (
  run: ReturnType<typeof aLedger>["run"],
  seq: number,
  extra: readonly string[] = [],
  plane: typeof controlPlane = host
) =>
  run(
    [
      "audit",
      "cell-move",
      String(seq),
      "--by",
      "A Founder",
      "--reason",
      "host_moved_to_au",
      ...extra,
    ],
    plane
  );

describe("audit cell-move", () => {
  const ledger = aLedger();
  const { database, run } = ledger;

  beforeAll(async () => {
    await migrate(database, { migrationsFolder: "db/migrations" });
  }, 120_000);

  afterAll(async () => {
    await ledger.client.close();
  });

  it("fails verify on the move, naming every error, records it on a proof, and then fails only on what is missing", async () => {
    for (let hour = 0; hour < 2; hour += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      await ledger.anHour();
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      expect((await run(["audit", "checkpoint"], mac)).out).toContain(
        "anchored"
      );
    }
    expect((await run(["audit", "verify"], mac)).code).toBe(0);
    await ledger.onTheHost();
    await ledger.onTheHost();

    const before = await run(["audit", "verify"]);
    expect(before.code).toBe(1);
    // What the founders' nightly verify said, read as what it is: a move nobody recorded.
    expect(before.err).not.toContain("checkpoint_broken_link");
    expect(before.err).toContain(
      "error: checkpoint_cell_changed chain=- seq=- checkpoint=1"
    );
    expect(before.err).toContain(
      "error: checkpoint_cell_changed chain=- seq=- checkpoint=3"
    );
    expect(before.err).toContain(
      "error: anchor_missing chain=- seq=- checkpoint=3"
    );
    const [incident] = await database
      .select({ summary: complianceIncidents.summary })
      .from(complianceIncidents);
    expect(incident?.summary).toBe(
      "Audit ledger verify failed: checkpoint_cell_changed, anchor_extra, anchor_missing. See pnpm ctl audit verify."
    );
    const overview = await consoleOverview(database, new Date(0));
    expect(overview.lastVerify).toMatchObject({
      failed: true,
      // The development machine's copies, under a cell nothing yet says this ledger moved from.
      errors: ["checkpoint_cell_changed", "anchor_extra", "anchor_missing"],
      more: false,
    });
    expect(overview.anchors).toMatchObject({
      newest: { seq: 4 },
      lastSent: { seq: 2, adapter: "local-file" },
      unsent: { fromSeq: 3, toSeq: 4, count: 2 },
    });

    // Nothing without who, a code for why, or a proof.
    expect((await run(["audit", "cell-move", "3", "--reason", "x"])).code).toBe(
      2
    );
    expect((await move(run, 3, ["--reason", "two words"])).code).toBe(2);
    expect((await move(run, 1)).err).toContain("nothing before it");
    expect((await move(run, 2)).err).toContain(
      "Checkpoint 2 is under cell us-1, and this deployment's cell is au-1"
    );
    expect((await move(run, 4)).err).toContain("both under cell au-1");
    expect((await move(run, 3, [], mac)).err).toContain(
      "Checkpoint 3 is under cell au-1, and this deployment's cell is us-1"
    );
    expect((await move(run, 9)).err).toContain("are not both here");

    const recorded = await move(run, 3);
    expect(recorded.err).toBe("");
    expect(recorded.code).toBe(0);
    expect(recorded.out).toContain(
      "checkpoint 3, signed 2026-11-23T11:00:00.000Z under cell au-1: its signature holds, and it links to checkpoint 2's hash"
    );
    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "audit.cell_moved"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: "operator",
      rule: "cell:us-1:au-1:3",
      reasonCode: "host_moved_to_au",
      itemCount: 1,
      tier: "R60",
    });
    // Who, as a keyed hash and never the name.
    expect(rows[0]?.actorRef).toMatch(/^[a-f0-9]{16,64}$/u);
    expect(JSON.stringify(rows[0])).not.toContain("A Founder");
    expect((await move(run, 3)).err).toContain("on the ledger already");

    const after = await run(["audit", "verify"]);
    expect(after.code).toBe(1);
    expect(after.err).not.toContain("checkpoint_cell_changed");
    expect(after.err).not.toContain("checkpoint_broken_link");
    expect(after.err).toContain(
      "error: anchor_missing chain=- seq=- checkpoint=3"
    );
    expect(after.err).toContain(
      "error: anchor_missing chain=- seq=- checkpoint=4"
    );

    // A store outside again: the next hour sends what it lacks, oldest first, and verify passes.
    await ledger.anHour();
    expect((await run(["audit", "checkpoint"])).out).toMatch(
      /^checkpoint 5: \d+ chains moved, anchored$/u
    );
    const whole = await run(["audit", "verify"]);
    expect(whole.err).toBe("");
    expect(whole.code).toBe(0);
    expect((await consoleOverview(database, new Date(0))).anchors.unsent).toBe(
      undefined
    );
  });
});

describe("audit cell-move refuses what is not a move", () => {
  const ledger = aLedger();
  const { client, database, run } = ledger;

  beforeAll(async () => {
    await migrate(database, { migrationsFolder: "db/migrations" });
    await ledger.anHour();
    await run(["audit", "checkpoint"], mac);
  }, 120_000);

  afterAll(async () => {
    await client.close();
  });

  it("a checkpoint under the new cell that does not link to the one before it", async () => {
    if (!keyring) throw new Error("No keyring.");
    // Signed with the real key, so only the link is wrong: a fresh start under au-1.
    const body = {
      version: 2 as const,
      cell: "au-1",
      seq: 2,
      at: new Date(ledger.now() + 60_000).toISOString(),
      prevHash: checkpointGenesis("au-1", sha256Hex),
      root: "0".repeat(64),
      chainsChanged: 0,
      rowsTotal: 1,
      keyId: keyring.keyId ?? "",
    };
    await database.insert(auditCheckpoints).values({
      seq: body.seq,
      version: body.version,
      at: new Date(body.at),
      cell: body.cell,
      prevHash: body.prevHash,
      merkleRoot: body.root,
      chainsChanged: body.chainsChanged,
      rowsTotal: body.rowsTotal,
      keyId: body.keyId,
      signature: signCheckpoint(keyring, checkpointText(body)),
    });
    const refused = await move(run, 2);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("does not link to checkpoint 1's hash");
  });

  it("a checkpoint whose signature does not hold", async () => {
    await client.exec(`
      ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
      UPDATE audit_checkpoints SET rows_total = rows_total + 1 WHERE seq = 1;
      UPDATE audit_checkpoints SET prev_hash = '${"1".repeat(64)}' WHERE seq = 2;
      ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
    `);
    const [first] = await database
      .select()
      .from(auditCheckpoints)
      .where(eq(auditCheckpoints.seq, 1));
    if (!first) throw new Error("No checkpoint 1.");
    // Checkpoint 2 now links to checkpoint 1 as it stands, so only checkpoint 1's signature fails.
    const { bodyOfCheckpoint } = await import("@db/services/audit/checkpoint");
    const { checkpointHash } = await import("@core/audit/chain");
    await client.exec(`
      ALTER TABLE audit_checkpoints DISABLE TRIGGER USER;
      UPDATE audit_checkpoints SET prev_hash = '${checkpointHash(bodyOfCheckpoint(first), sha256Hex)}' WHERE seq = 2;
      ALTER TABLE audit_checkpoints ENABLE TRIGGER USER;
    `);
    const refused = await move(run, 2);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      "Checkpoint 1's signature does not hold with this verify key"
    );
    expect(
      await database
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.type, "audit.cell_moved"))
    ).toEqual([]);
  });
});
