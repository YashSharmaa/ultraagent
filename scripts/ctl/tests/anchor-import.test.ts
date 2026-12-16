/**
 * `pnpm ctl audit anchor-import` on a throwaway ledger (decision OPH31): its first checkpoints'
 * copies went to a development folder, and the deployment then names this server's own store, which holds none of them. Verify fails on
 * each until they are copied in, and passes after; only copies the database already says go in,
 * and what went in is one row on the ledger, with who as a keyed hash and never the name.
 */
import { generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { anchorKeyFor } from "@core/audit/chain";
import { auditEvents } from "@db/schema/audit";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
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
const macFolder = mkdtempSync(join(tmpdir(), "anchor-import-mac-"));
const serverFolder = mkdtempSync(join(tmpdir(), "anchor-import-server-"));
chmodSync(serverFolder, 0o700);
const cell = controlPlane.cell.id;
let clock = Date.now() - 60 * 60 * 1000;
const now = () => clock;
const { keyring } = readAuditKeyring(
  (name) => new Map(Object.entries(ledgerEnvironment)).get(name),
  false
);
/** Which store the deployment names: the development folder first, then this server's own. */
/** The names that pick the store, as the env file would hold them. */
interface StoreNames {
  readonly AUDIT_ANCHOR_DIR?: string;
  readonly AUDIT_ANCHOR_SERVER_DIR?: string;
}
let store: StoreNames = { AUDIT_ANCHOR_DIR: macFolder };

async function ctlRun(args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) =>
      new Map(Object.entries({ ...ledgerEnvironment, ...store })).get(name),
    production: false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function anHour() {
  clock += 60 * 1000;
  await appendAuditEvent(
    database,
    {
      type: "connector.read",
      actor: { kind: "agent" },
      subject: "8".repeat(32),
      market: "us",
    },
    { keyring, now }
  );
}

const importFrom = (folder: string, extra: readonly string[] = []) =>
  ctlRun([
    "audit",
    "anchor-import",
    "--from",
    folder,
    "--by",
    "Jane Doe and John Roe",
    "--reason",
    "copies_from_development",
    ...extra,
  ]);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("audit anchor-import", () => {
  it("fails verify until the earlier copies are copied in, and passes after", async () => {
    for (let hour = 0; hour < 3; hour += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      await anHour();
      // oxlint-disable-next-line eslint/no-await-in-loop -- The hours, in order.
      const written = await ctlRun(["audit", "checkpoint"]);
      expect(written.out).toContain("anchored");
    }
    store = { AUDIT_ANCHOR_SERVER_DIR: serverFolder };
    await anHour();
    expect((await ctlRun(["audit", "checkpoint"])).out).toContain(
      "checkpoint 4: 1 chains moved, anchored"
    );
    const before = await ctlRun(["audit", "verify"]);
    expect(before.out).toContain("reading checkpoints against: server-disk");
    expect(before.code).toBe(1);
    for (const seq of [1, 2, 3]) {
      expect(before.err).toContain(
        `error: anchor_missing chain=- seq=- checkpoint=${String(seq)}`
      );
    }

    // Nothing without where from, who, or a code for why.
    expect((await ctlRun(["audit", "anchor-import", "--by", "x"])).code).toBe(
      2
    );
    expect(
      (
        await ctlRun([
          "audit",
          "anchor-import",
          "--from",
          macFolder,
          "--reason",
          "x",
        ])
      ).code
    ).toBe(2);
    expect((await importFrom(macFolder, ["--reason", "two words"])).code).toBe(
      2
    );

    const done = await importFrom(macFolder);
    expect(done.err).toBe("");
    expect(done.code).toBe(0);
    expect(done.out).toContain(
      "copied into server-disk, byte for byte: 3 (1 to 3)"
    );
    for (const seq of [1, 2, 3]) {
      const key = anchorKeyFor(cell, seq);
      expect(readFileSync(join(serverFolder, key))).toEqual(
        readFileSync(join(macFolder, key))
      );
    }
    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "audit.anchor_copies_imported"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: "operator",
      rule: "anchor-import:1:3",
      adapter: "server-disk",
      reasonCode: "copies_from_development",
      itemCount: 3,
      tier: "R60",
    });
    expect(JSON.stringify(rows[0])).not.toContain("Dhruv");

    const after = await ctlRun(["audit", "verify"]);
    expect(after.err).toBe("");
    expect(after.code).toBe(0);
    expect(after.out).toContain("ok");

    // Again: nothing new, and no second row.
    const again = await importFrom(macFolder);
    expect(again.code).toBe(0);
    expect(again.out).toContain("there already, the same bytes: 3 (1 to 3)");
    expect(
      await database
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.type, "audit.anchor_copies_imported"))
    ).toHaveLength(1);
  });

  it("refuses a changed copy, a link and a stranger, naming each, and copies none of them", async () => {
    const folder = mkdtempSync(join(tmpdir(), "anchor-import-offered-"));
    const own = readFileSync(join(macFolder, anchorKeyFor(cell, 2)), "utf8");
    const write = (key: string, text: string) => {
      const path = join(folder, key);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    write(anchorKeyFor(cell, 2), own.replace('"rowsTotal":', '"rowsTotal":1'));
    write(anchorKeyFor(cell, 99), "{}");
    symlinkSync(
      join(macFolder, anchorKeyFor(cell, 1)),
      join(folder, anchorKeyFor(cell, 1))
    );
    const refused = await importFrom(folder);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      `refused: ${anchorKeyFor(cell, 1)} not_a_plain_file`
    );
    expect(refused.err).toContain(
      `refused: ${anchorKeyFor(cell, 2)} copy_differs`
    );
    expect(refused.err).toContain(
      `refused: ${anchorKeyFor(cell, 99)} no_such_checkpoint`
    );
    expect(refused.out).toContain(
      "copied into server-disk, byte for byte: none"
    );
    // The server's copy of 2 is still checkpoint 2's own.
    expect(
      readFileSync(join(serverFolder, anchorKeyFor(cell, 2)), "utf8")
    ).toBe(own);
    expect((await ctlRun(["audit", "verify"])).code).toBe(0);
    expect((await importFrom(join(folder, "nothing-here"))).code).toBe(1);
  });
});
