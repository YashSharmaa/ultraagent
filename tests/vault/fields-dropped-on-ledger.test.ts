/**
 * `pnpm ctl vault drop-unopened --reason <code>` (decision DAR14): a value sealed at rest that no key
 * given opens fails closed wherever its column reads it, and this is the one way it goes before its
 * time. Its `operator.fields_dropped` row (who, the reason code and how many) goes on the ledger
 * first, then each such value goes as its field says; a value any key opens is never touched; a
 * reason the ledger cannot keep, or a ledger that cannot take the row, deletes nothing. Real
 * commands on real SQL (PGlite with the tree's schema) and the real ledger, with made-up words and
 * keys built at run time.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { auditEvents } from "@db/schema/audit";
import { user } from "@db/schema/auth";
import { conversationMessages, conversations } from "@db/schema/messaging";
import { fieldKeysOf, sealFieldWith } from "@db/sealing/cipher";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { runCtl } from "../../scripts/ctl/commands";

const client = new PGlite();
const database = drizzle(client);
/** The key the tests' own env gives (`tests/setup-env.ts`), which every write here seals under. */
const testKey = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const lostKeys = fieldKeysOf(randomBytes(32).toString("base64"), undefined);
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
  SECRET_ENCRYPTION_KEY: testKey,
};
const droppedType = "operator.fields_dropped";
let conversationId = "";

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
    now: () => Date.now(),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function droppedRows() {
  const rows = await database
    .select()
    .from(auditEvents)
    .orderBy(asc(auditEvents.at), asc(auditEvents.seq));
  return rows.filter((row) => row.type === droppedType);
}

async function bodies() {
  const { rows } = await client.query<{ body: string }>(
    "SELECT body FROM conversation_messages ORDER BY id"
  );
  return rows.map((row) => row.body);
}

let ledgerRowsBefore = 0;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  await database
    .insert(user)
    .values({ id: "drop-1", name: "n", email: "drop-1@channel.invalid" });
  const [conversation] = await database
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: "drop-1",
      userId: "drop-1",
      market: "us",
    })
    .returning({ id: conversations.id });
  conversationId = conversation?.id ?? "";
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database
    .delete(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId));
  // One that opens, and one sealed under a key nobody has now.
  await database.insert(conversationMessages).values({
    conversationId,
    channel: "telegram",
    direction: "in",
    body: "this one opens",
    status: "received",
  });
  await client.query(
    "INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'telegram', 'in', $2, 'received')",
    [
      conversationId,
      sealFieldWith(lostKeys, "conversation_messages.body", "lost for good"),
    ]
  );
  // The ledger is a chain, so its rows stay: each case counts what it added.
  ledgerRowsBefore = (await droppedRows()).length;
});

describe("vault drop-unopened on the ledger (DAR14)", () => {
  it("puts one operator row with the count and the reason on the ledger, then deletes only what no key opens", async () => {
    const run = await runCommand([
      "vault",
      "drop-unopened",
      "--reason",
      "key_lost_for_good",
    ]);
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain(
      "conversation_messages.body: 1 that no key opens deleted"
    );
    expect(run.out).not.toContain("lost for good");
    const rows = (await droppedRows()).slice(ledgerRowsBefore);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      itemCount: 1,
      reasonCode: "key_lost_for_good",
      actorKind: "operator",
    });
    const kept = await bodies();
    expect(kept).toHaveLength(1);
    const [opened] = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId));
    expect(opened?.body).toBe("this one opens");
    // Nothing more to drop, and nothing more on the ledger.
    const again = await runCommand([
      "vault",
      "drop-unopened",
      "--reason",
      "key_lost_for_good",
    ]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("Nothing was deleted.");
    expect((await droppedRows()).slice(ledgerRowsBefore)).toHaveLength(1);
  });

  it("refuses a reason the ledger cannot keep, and one not given, before anything is read", async () => {
    const spaced = await runCommand([
      "vault",
      "drop-unopened",
      "--reason",
      "The key is lost for good",
    ]);
    expect(spaced.code).toBe(2);
    expect(spaced.err).toContain("--reason takes a code");
    const none = await runCommand(["vault", "drop-unopened"]);
    expect(none.code).toBe(2);
    expect(await bodies()).toHaveLength(2);
    expect((await droppedRows()).slice(ledgerRowsBefore)).toHaveLength(0);
  });

  it("deletes nothing when the ledger cannot take the row first", async () => {
    // A production shell with the field key and no ledger keys.
    const run = await runCommand(
      ["vault", "drop-unopened", "--reason", "key_lost_for_good"],
      { env: { SECRET_ENCRYPTION_KEY: testKey }, production: true }
    );
    expect(run.code).toBe(1);
    expect(run.err).toContain(
      "could not be put on the ledger first, so nothing was deleted"
    );
    expect(await bodies()).toHaveLength(2);
    expect((await droppedRows()).slice(ledgerRowsBefore)).toHaveLength(0);
  });
});
