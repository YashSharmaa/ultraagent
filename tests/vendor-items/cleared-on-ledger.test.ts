/**
 * `pnpm ctl vendor-items cleared` on the ledger (cold audit 348, decision A2E1): marking sound
 * effects and songs cleared by hand on ElevenLabs' website takes a reason, and that reason, who gave
 * it and how many items it marked go on the ledger as an `operator.vendor_items_cleared` row before
 * the record changes, like every other reasoned ctl write (`alerts verdict`, `alerts ack`). A ledger
 * that cannot take it changes nothing, and a reason the ledger cannot keep is refused before
 * anything is read. Real commands on real SQL (PGlite with the tree's schema) and the real ledger
 * with test keys made at run time.
 */
import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { asc, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { auditEvents } from "@db/schema/audit";
import { vendorItems } from "@db/schema/vendor-items";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { runCtl } from "../../scripts/ctl/commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-18T12:00:00.000Z");
const hourMs = 60 * 60 * 1000;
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

/** The ledger's type for this row, as a string so the file reads the same before the type lands. */
const clearedType = "operator.vendor_items_cleared";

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

/** Two sound effects and a song made before the clearing, one sound after it, and a speech. */
async function plantItems() {
  const item = (kind: string, ref: string, hoursAgo: number) => ({
    vendor: "elevenlabs",
    kind,
    ref,
    place: "default",
    madeAt: new Date(now - hoursAgo * hourMs),
    nextTryAt: new Date(now - hoursAgo * hourMs),
  });
  await database
    .insert(vendorItems)
    .values([
      item("sound", "MadeUpSound0001", 72),
      item("sound", "MadeUpSound0002", 48),
      item("music", "MadeUpSong00001", 30),
      item("sound", "MadeUpSound0003", 1),
      item("speech", "MadeUpSpeech001", 30),
    ]);
}

async function rowsOfType() {
  const rows = await database
    .select()
    .from(auditEvents)
    .orderBy(asc(auditEvents.at), asc(auditEvents.seq));
  return rows.filter((row) => row.type === clearedType);
}

async function stillKept() {
  return database
    .select({ kind: vendorItems.kind })
    .from(vendorItems)
    .where(isNull(vendorItems.clearedAt));
}

const before = new Date(now - 24 * hourMs).toISOString();
let ledgerRowsBefore = 0;

async function addedRows() {
  return (await rowsOfType()).slice(ledgerRowsBefore);
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.delete(vendorItems);
  await plantItems();
  // The ledger is a chain, so its rows stay: each case counts what it added.
  ledgerRowsBefore = (await rowsOfType()).length;
});

describe("vendor-items cleared on the ledger (cold audit 348)", () => {
  it("leaves one operator row that names the count, the reason and the vendor", async () => {
    const run = await runCommand([
      "vendor-items",
      "cleared",
      "--kinds",
      "sound,music",
      "--before",
      before,
      "--reason",
      "founder_cleared_on_website",
    ]);
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain("3 sound and music item(s)");
    expect(run.out).toContain("Nothing was sent to the vendor.");
    expect(run.out).toContain("2 items of ours still kept (1 speech, 1 sound)");
    const rows = await addedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      itemCount: 3,
      reasonCode: "founder_cleared_on_website",
      adapter: "elevenlabs",
      actorKind: "operator",
    });
    expect((await stillKept()).map((row) => row.kind).toSorted()).toEqual([
      "sound",
      "speech",
    ]);
  });

  it("refuses a reason the ledger cannot keep before anything is marked", async () => {
    const run = await runCommand([
      "vendor-items",
      "cleared",
      "--kinds",
      "sound,music",
      "--before",
      before,
      "--reason",
      "Cleared on the website by a founder",
    ]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("--reason takes a code");
    expect(await addedRows()).toHaveLength(0);
    expect(await stillKept()).toHaveLength(5);
  });

  it("marks nothing when the ledger cannot take the row first", async () => {
    // A production shell with no ledger keys.
    const run = await runCommand(
      [
        "vendor-items",
        "cleared",
        "--kinds",
        "sound,music",
        "--before",
        before,
        "--reason",
        "founder_cleared_on_website",
      ],
      { env: {}, production: true }
    );
    expect(run.code).toBe(1);
    expect(run.err).toContain(
      "could not be put on the ledger first, so nothing was marked"
    );
    expect(await addedRows()).toHaveLength(0);
    expect(await stillKept()).toHaveLength(5);
  });
});
