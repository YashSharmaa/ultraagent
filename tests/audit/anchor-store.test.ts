/**
 * A checkpoint's copy outside goes to this ledger's own store, or nowhere until it can (decision
 * HKB2). On the founders' cell, checkpoint 65 of 2026-11-09 16:07 IST was written by a second
 * server on the same database, started at 15:28 from another tree. With `AUDIT_ANCHOR_DIR` unset
 * the local store's folder is `.eve/audit-anchor` under the process's own directory, so the copy
 * went into that tree's folder, the database recorded it as sent, the bot's next run had nothing
 * to resend, and `audit verify` has failed with `anchor_missing` at 65 every night since. This
 * runs the same thing: two servers, one database, two folders.
 */
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalFileAnchorPort } from "@adapters/anchor/local-file/port";
import { auditCheckpointAnchors } from "@db/schema/audit";
import { writeCheckpoint } from "@db/services/audit/checkpoint";
import { readAuditKeyring } from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { verifyLedger } from "@db/services/audit/verify";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const { keyring: readKeyring } = readAuditKeyring(() => undefined, false);
if (!readKeyring) throw new Error("No development keyring.");
const keyring: AuditKeyring = readKeyring;
const ctl = { market: "deployment", signal: new AbortController().signal };
const cell = "test-cell";
const now = () => Date.now();

/** A local store, as a server started in `folder` with `AUDIT_ANCHOR_DIR` unset resolves it. */
function storeIn(folder: string) {
  return {
    adapter: "local-file",
    port: createLocalFileAnchorPort({
      env: { AUDIT_ANCHOR_DIR: join(folder, ".eve/audit-anchor") },
      fetch,
      now,
      routeFor: () => ({ model: "unused" }),
    }),
  };
}

const theBot = storeIn(mkdtempSync(join(tmpdir(), "anchor-bot-tree-")));
const anotherTree = mkdtempSync(join(tmpdir(), "anchor-other-tree-"));
const theOther = storeIn(anotherTree);

const append = () =>
  appendAuditEvent(
    database,
    {
      type: "connector.read",
      actor: { kind: "agent" },
      subject: "e".repeat(32),
      market: "us",
      traceId: "0".repeat(32),
    },
    { keyring, now }
  );

const checkpointWith = (anchor: typeof theBot) =>
  writeCheckpoint(database, { keyring, anchor, cell, now, ctl });

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("two servers on one ledger, each with a store of its own", () => {
  it("sends every copy to the store that holds the ones before it, so verify passes", async () => {
    for (let hour = 0; hour < 3; hour += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      await append();
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      expect((await checkpointWith(theBot)).anchored).toBe(true);
    }
    // The other server's process runs the hourly job once, as it did at 16:07.
    await append();
    const stray = await checkpointWith(theOther);
    expect(stray.seq).toBe(4);
    expect(stray.anchored).toBe(false);
    expect(stray.anchorFailure).toBe("anchor.wrong_store");
    // Nothing was put in the other tree's folder, and nothing recorded as sent.
    expect(
      readdirSync(join(anotherTree), { recursive: true }).filter((name) =>
        String(name).endsWith(".json")
      )
    ).toEqual([]);
    const sent = await database.select().from(auditCheckpointAnchors);
    expect(
      sent.map((row) => row.checkpointSeq).toSorted((a, b) => a - b)
    ).toEqual([1, 2, 3]);
    // The bot's next hour sends 4's copy and its own.
    await append();
    expect((await checkpointWith(theBot)).anchored).toBe(true);
    const result = await verifyLedger(database, {
      keyring,
      anchor: theBot.port,
      cell,
      now: now(),
      ctl,
    });
    expect(
      result.findings.filter((finding) => finding.severity === "error")
    ).toEqual([]);
    expect(result.checkpoints).toBe(5);
  });

  it("sends as before to another kind of store, which holds nothing of this ledger yet", async () => {
    // A deployment moving its copies from a folder to a bucket: the new kind starts empty.
    await append();
    const moved = await checkpointWith({
      adapter: "another-kind",
      port: storeIn(mkdtempSync(join(tmpdir(), "anchor-moved-"))).port,
    });
    expect(moved.anchored).toBe(true);
  });

  it("records a copy the store took when the process stopped before recording it, and goes on (HKV2)", async () => {
    // The put succeeded and the process went before the row was written: a crash, a restart, a
    // database restored to before the row, or the bucket's own check after a write timing out.
    // The store then refuses the same key forever (`anchor.already_there`), and every later
    // checkpoint stayed unanchored behind it.
    await append();
    const crashed = await checkpointWith({
      adapter: theBot.adapter,
      port: {
        ...theBot.port,
        async put(key, document, options, putCtl) {
          await theBot.port.put(key, document, options, putCtl);
          throw new Error("The process stopped here.");
        },
      },
    });
    expect(crashed.anchored).toBe(false);
    await append();
    const next = await checkpointWith(theBot);
    expect(next.anchorFailure).toBeUndefined();
    expect(next.anchored).toBe(true);
    const sent = new Set(
      (await database.select().from(auditCheckpointAnchors)).map(
        (row) => row.checkpointSeq
      )
    );
    expect(sent.has(crashed.seq)).toBe(true);
    expect(sent.has(next.seq)).toBe(true);
  });

  it("never records a copy already in the store that is not this checkpoint's (HKV2)", async () => {
    // A key taken by different bytes is not this checkpoint's copy: a restore that rewrote
    // history, or another ledger's store. It stays refused, and nothing is recorded as sent.
    await append();
    const taken = await checkpointWith({
      adapter: theBot.adapter,
      port: {
        ...theBot.port,
        async put(key, _document, options, putCtl) {
          await theBot.port.put(
            key,
            new TextEncoder().encode('{"not":"this checkpoint"}'),
            options,
            putCtl
          );
          throw new Error("The process stopped here.");
        },
      },
    });
    await append();
    const next = await checkpointWith(theBot);
    expect(next.anchored).toBe(false);
    expect(next.anchorFailure).toBe("anchor.mismatch");
    const sent = new Set(
      (await database.select().from(auditCheckpointAnchors)).map(
        (row) => row.checkpointSeq
      )
    );
    expect(sent.has(taken.seq)).toBe(false);
  });

  it("still sends the first copy a ledger ever sends, which has nothing before it", async () => {
    const fresh = new PGlite();
    const freshDatabase = drizzle(fresh);
    await applyTreeSchema(fresh, freshDatabase);
    await appendAuditEvent(
      freshDatabase,
      {
        type: "connector.read",
        actor: { kind: "agent" },
        subject: "f".repeat(32),
        market: "us",
      },
      { keyring, now }
    );
    const store = storeIn(mkdtempSync(join(tmpdir(), "anchor-first-")));
    const first = await writeCheckpoint(freshDatabase, {
      keyring,
      anchor: store,
      cell,
      now,
      ctl,
    });
    expect(first.anchored).toBe(true);
    await fresh.close();
  });
});
