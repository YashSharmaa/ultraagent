/**
 * The founders' ledger as it stood on 2026-11-30, on this server's own anchor (decisions OPH28 to
 * OPH31): checkpoints 1 to 3 signed under cell us-1 and their copies sent to a folder on the operator's machine (2's
 * lost, and recorded as a gap, as HKB2 did for 65), then the move to au-1, where production had no
 * anchor at all, so 4 and 5 have no copy anywhere outside the database. With the server's own store,
 * the next run sends 4, 5 and its own and says 4 and 5 went late; the operator machine's copies are copied in
 * byte for byte, and only those the database already says; and verify passes, naming the gap.
 */
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalFileAnchorPort } from "@adapters/anchor/local-file/port";
import { createServerDiskAnchorPort } from "@adapters/anchor/server-disk/port";
import { anchorKeyFor, cellMoveRule } from "@core/audit/chain";
import { auditCheckpointAnchors } from "@db/schema/audit";
import {
  anchorGapRule,
  anchorGapType,
  anchorStanding,
  cellMoveType,
  importAnchorCopies,
  writeCheckpoint,
} from "@db/services/audit/checkpoint";
import type { AnchorChoice } from "@db/services/audit/checkpoint";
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
// Each "hour" is a minute, so every copy sent in its own run is on time by the clock as well.
let clock = Date.now() - 30 * 60 * 1000;
const now = () => clock;
const deps = { fetch, now, routeFor: () => ({ model: "unused" }) };

const folders: string[] = [];
function folder(prefix: string) {
  const made = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(made, 0o700);
  folders.push(made);
  return made;
}
const macFolder = folder("server-anchor-mac-");
const serverFolder = folder("server-anchor-host-");
const mac: AnchorChoice = {
  adapter: "local-file",
  port: createLocalFileAnchorPort({
    ...deps,
    env: { AUDIT_ANCHOR_DIR: macFolder },
  }),
};
const server: AnchorChoice = {
  adapter: "server-disk",
  port: createServerDiskAnchorPort({
    ...deps,
    env: { AUDIT_ANCHOR_SERVER_DIR: serverFolder },
  }),
};

async function anHour() {
  clock += 60 * 1000;
  await appendAuditEvent(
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
}

const checkpoint = (cell: string, anchor: AnchorChoice | undefined) =>
  writeCheckpoint(database, { keyring, anchor, cell, now, ctl });

/** Every copy in the operator machine's folder, by key, as `pnpm ctl audit anchor-import` reads it. */
function macCopies() {
  return new Map(
    readdirSync(join(macFolder, "checkpoints"), { recursive: true })
      .map(String)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [
        `checkpoints/${name}`,
        new Uint8Array(readFileSync(join(macFolder, "checkpoints", name))),
      ])
  );
}

const verify = () =>
  verifyLedger(database, {
    keyring,
    anchor: server.port,
    cell: "au-1",
    now: now(),
    ctl,
  });
const errorsOf = (result: Awaited<ReturnType<typeof verify>>) =>
  result.findings.filter((finding) => finding.severity === "error");

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
  for (const made of folders) {
    rmSync(made, { recursive: true, force: true });
  }
});

describe("this server's own anchor, on the founders' ledger as it stood", () => {
  it("catches up the copies production never sent, saying which went late", async () => {
    for (let hour = 0; hour < 3; hour += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      await anHour();
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      expect((await checkpoint("us-1", mac)).anchored).toBe(true);
    }
    // 2's copy went from the operator machine's folder, and the gap was recorded (HKB2 did it for 65).
    rmSync(join(macFolder, anchorKeyFor("us-1", 2)), { force: true });
    await appendAuditEvent(
      database,
      {
        type: anchorGapType,
        actor: { kind: "operator", id: "Both founders" },
        rule: anchorGapRule("us-1", 2),
        reasonCode: "anchor_in_another_store",
        itemCount: 1,
      },
      { keyring, now }
    );
    // The move to au-1, where production had no anchor at all.
    for (let hour = 0; hour < 2; hour += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      await anHour();
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      const unanchored = await checkpoint("au-1", undefined);
      expect(unanchored.anchored).toBe(false);
    }
    await appendAuditEvent(
      database,
      {
        type: cellMoveType,
        actor: { kind: "operator", id: "Both founders" },
        rule: cellMoveRule("us-1", "au-1", 4),
        reasonCode: "host_moved_to_au",
        itemCount: 1,
      },
      { keyring, now }
    );
    expect((await anchorStanding(database)).unsent).toMatchObject({
      fromSeq: 4,
      toSeq: 5,
      count: 2,
    });

    await anHour();
    const sixth = await checkpoint("au-1", server);
    expect(sixth).toMatchObject({
      seq: 6,
      anchored: true,
      sentLate: { fromSeq: 4, toSeq: 5, count: 2 },
    });
    await anHour();
    const seventh = await checkpoint("au-1", server);
    expect(seventh.anchored).toBe(true);
    expect(seventh.sentLate).toBeUndefined();
    const standing = await anchorStanding(database);
    expect(standing.unsent).toBeUndefined();
    expect(standing.lastSent).toMatchObject({
      seq: 7,
      adapter: "server-disk",
      onServerOnly: true,
    });
  });

  it("fails verify on the us-1 copies the server's store does not hold", async () => {
    const before = await verify();
    expect(before.ok).toBe(false);
    expect(
      errorsOf(before).map(
        ({ code, checkpoint: seq }) => `${code}:${String(seq)}`
      )
    ).toEqual(["anchor_missing:1", "anchor_missing:2", "anchor_missing:3"]);
  });

  it("copies in, byte for byte, only what the database already says, and refuses the rest", async () => {
    const copies = macCopies();
    expect([...copies.keys()]).toEqual([
      anchorKeyFor("us-1", 1),
      anchorKeyFor("us-1", 3),
    ]);
    // What a folder could hold besides: a changed copy, a checkpoint never sent, and a stranger.
    const changed = new TextDecoder()
      .decode(copies.get(anchorKeyFor("us-1", 3)))
      .replace('"rowsTotal":', '"rowsTotal":1');
    const offered = new Map([
      ...copies,
      [anchorKeyFor("us-1", 8), new TextEncoder().encode("{}")],
      ["checkpoints/us-1/notes.json", new TextEncoder().encode("{}")],
    ]);
    const tampered = new Map([
      [anchorKeyFor("us-1", 3), new TextEncoder().encode(changed)],
    ]);
    expect(
      await importAnchorCopies(database, {
        anchor: server,
        copies: tampered,
        ctl,
      })
    ).toEqual({
      copied: [],
      alreadyThere: [],
      refused: [{ key: anchorKeyFor("us-1", 3), code: "copy_differs" }],
    });
    const result = await importAnchorCopies(database, {
      anchor: server,
      copies: offered,
      ctl,
    });
    expect(result).toEqual({
      copied: [1, 3],
      alreadyThere: [],
      refused: [
        { key: anchorKeyFor("us-1", 8), code: "no_such_checkpoint" },
        { key: "checkpoints/us-1/notes.json", code: "not_a_checkpoint_key" },
      ],
    });
    for (const key of copies.keys()) {
      expect(readFileSync(join(serverFolder, key))).toEqual(
        Buffer.from(copies.get(key) ?? new Uint8Array())
      );
    }
    // Run twice, nothing new: the store already holds the same bytes.
    expect(
      await importAnchorCopies(database, { anchor: server, copies, ctl })
    ).toEqual({ copied: [], alreadyThere: [1, 3], refused: [] });
    // When each was sent stays as the database recorded it: to the operator machine's folder, then.
    const [first] = await database
      .select()
      .from(auditCheckpointAnchors)
      .where(eq(auditCheckpointAnchors.checkpointSeq, 1));
    expect(first?.adapter).toBe("local-file");
  });

  it("then passes verify, naming the recorded gap as a warning", async () => {
    const after = await verify();
    expect(errorsOf(after)).toEqual([]);
    expect(after.ok).toBe(true);
    expect(
      after.findings.map(
        ({ code, checkpoint: seq }) => `${code}:${String(seq)}`
      )
    ).toContain("anchor_gap_recorded:2");
  });

  it("still fails verify when a copy on the server goes, or is changed by someone who can", async () => {
    // Read-only stops nobody who owns the folder, which is why it is no proof against root here.
    const key = anchorKeyFor("au-1", 5);
    const original = readFileSync(join(serverFolder, key));
    rmSync(join(serverFolder, key));
    expect(
      errorsOf(await verify()).map(
        ({ code, checkpoint: seq }) => `${code}:${String(seq)}`
      )
    ).toEqual(["anchor_missing:5"]);
    const changed = new TextEncoder().encode(
      original.toString("utf8").replace('"rowsTotal":', '"rowsTotal":1')
    );
    const options = { retainUntil: "2033-01-01T00:00:00.000Z" };
    await server.port.put(key, changed, options, ctl);
    expect(
      errorsOf(await verify()).map(
        ({ code, checkpoint: seq }) => `${code}:${String(seq)}`
      )
    ).toEqual(["anchor_mismatch:5"]);
    rmSync(join(serverFolder, key));
    await server.port.put(key, original, options, ctl);
    expect((await verify()).ok).toBe(true);
  });
});

describe("a server's store that cannot be read", () => {
  it("fails verify as an anchor that is not there, and still returns, so the run records it", async () => {
    const gone = createServerDiskAnchorPort({
      ...deps,
      env: { AUDIT_ANCHOR_SERVER_DIR: join(serverFolder, "not-mounted") },
    });
    const result = await verifyLedger(database, {
      keyring,
      anchor: gone,
      cell: "au-1",
      now: now(),
      ctl,
    });
    expect(result.ok).toBe(false);
    expect(errorsOf(result).map(({ code }) => code)).toEqual([
      "anchor_unavailable",
    ]);
  });
});

describe("what the standing says of late copies", () => {
  it("counts a copy recorded more than an hour after its checkpoint as sent late", async () => {
    await database.execute(
      sql`UPDATE audit_checkpoint_anchors SET anchored_at = anchored_at + interval '2 hours' WHERE checkpoint_seq IN (4, 5)`
    );
    expect((await anchorStanding(database)).sentLate).toEqual({
      fromSeq: 4,
      toSeq: 5,
      count: 2,
    });
  });
});
