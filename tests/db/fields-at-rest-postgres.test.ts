/**
 * Fields sealed at rest (decisions DAR1 to DAR12) on what production runs: a real Postgres server
 * and the `pg` driver, as a role that owns no table, as the app's own does. PGlite parses jsonb,
 * text arrays and parameters its own way, so this holds that the driver in production hands the
 * column types and the pass what they expect: every sealed column written and read back, the pass
 * sealing rows from before in place and again in a rotation, the reads that moved to code, and the
 * roll-back's way back to the clear. It starts a throwaway cluster of its own on a free port and
 * removes it afterwards; with no Postgres on this machine it says so and skips, and
 * `REQUIRE_REAL_POSTGRES=1` turns that into a failure. Made-up words and keys.
 */
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { user } from "@db/schema/auth";
import { connectorAccounts } from "@db/schema/connectors";
import { conversationMessages, conversations } from "@db/schema/messaging";
import { workDrafts, workStyleNotes } from "@db/schema/work";
import { fieldKeyIdOf, fieldKeysOf, sealedKeyIdOf } from "@db/sealing/cipher";
import { lookupHashOf } from "@db/sealing/lookup";
import { fileItem, filedUnderReference } from "@db/services/agent-mail";
import {
  fieldsStanding,
  openFieldsAtRest,
  sealFieldsAtRest,
} from "@db/services/fields-at-rest";
import { searchOwnMessages } from "@db/services/message-search";
import {
  redactInConversation,
  storeInboundMessage,
} from "@db/services/messaging";
import { findPostgresBin } from "../../scripts/local-postgres";

// oxlint-disable-next-line eslint/no-restricted-properties -- A test decides by what is on this machine.
const environment = process.env;
const bin = findPostgresBin(environment);
const required = environment.REQUIRE_REAL_POSTGRES === "1";

/** The key the tests' own env gives (`tests/setup-env.ts`), and one more for a rotation. */
const testKey = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const newKey = randomBytes(32).toString("base64");

function tool(name: string, args: readonly string[]) {
  if (!bin) throw new Error("No Postgres on this machine.");
  const result = spawnSync(join(bin, name), args, {
    encoding: "utf8",
    // Postgres will not start on macOS without a locale it can read.
    env: { ...environment, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) throw new Error(`${name} failed: ${result.stderr}`);
  return result.stdout;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  await new Promise((resolve) => server.close(resolve));
  return port;
}

it.runIf(required && !bin)("needs a real Postgres when asked for one", () => {
  expect(bin).toBeDefined();
});

describe.skipIf(!bin)("fields sealed at rest, on a real Postgres", () => {
  let dataDirectory = "";
  let port = 0;
  let owner: Pool;
  let app: Pool;
  const connectionsEnded: Promise<unknown>[] = [];
  const openPool = (who: string, max: number) => {
    const opened = new Pool({
      connectionString: `postgresql://${who}@127.0.0.1:${String(port)}/fields`,
      max,
    });
    opened.on("connect", (client) => {
      connectionsEnded.push(
        new Promise((resolve) => {
          client.once("end", resolve);
        })
      );
    });
    return opened;
  };
  const database = () => drizzle({ client: app });
  let userId = "";
  let conversationId = "";

  beforeAll(async () => {
    dataDirectory = mkdtempSync(join(tmpdir(), "fields-pg-"));
    port = await freePort();
    tool("initdb", [
      "-D",
      dataDirectory,
      "-U",
      "postgres",
      "--auth=trust",
      "--encoding=UTF8",
      "--locale=C",
    ]);
    tool("pg_ctl", [
      "start",
      "-D",
      dataDirectory,
      "-w",
      "-l",
      join(dataDirectory, "server.log"),
      "-o",
      `-p ${String(port)} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c max_connections=20`,
    ]);
    tool("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "-U",
      "postgres",
      "fields",
    ]);
    owner = openPool("postgres", 2);
    await migrate(drizzle({ client: owner }), {
      migrationsFolder: "db/migrations",
    });
    // The role the app runs as: it can read and write, and it owns nothing.
    await owner.query(`
      CREATE ROLE app_writer LOGIN;
      GRANT USAGE ON SCHEMA public TO app_writer;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_writer;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_writer;
    `);
    app = openPool("app_writer", 4);
    userId = "pg-fields-1";
    await database()
      .insert(user)
      .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
    const [conversation] = await database()
      .insert(conversations)
      .values({
        channel: "telegram",
        providerConversationId: userId,
        userId,
        market: "us",
      })
      .returning({ id: conversations.id });
    conversationId = conversation?.id ?? "";
    await database()
      .insert(connectorAccounts)
      .values({
        userId,
        provider: "google",
        subjectHash: "h",
        market: "us",
        abilities: ["mail.read"],
        sealedKey: "k",
        sealedAccess: "a",
        accessExpiresAt: new Date(Date.now() + 3_600_000),
      });
  }, 120_000);

  afterAll(async () => {
    vi.stubEnv("SECRET_ENCRYPTION_KEY", testKey);
    vi.stubEnv("SECRET_ENCRYPTION_KEY_PREVIOUS", "");
    await app.end();
    await owner.end();
    await Promise.all(connectionsEnded);
    tool("pg_ctl", ["stop", "-D", dataDirectory, "-m", "fast"]);
    rmSync(dataDirectory, { recursive: true, force: true });
  }, 60_000);

  it("writes and reads every kind of sealed column through the driver production uses", async () => {
    await storeInboundMessage(database(), {
      conversationId,
      channel: "telegram",
      providerEventId: "telegram:pg-1",
      providerMessageId: "pg-m-1",
      body: "the THAI place in Indiranagar, booking ZK4471",
    });
    const [draft] = await database()
      .insert(workDrafts)
      .values({
        userId,
        provider: "google",
        conversationId,
        to: ["ravi@acme.example", "meera@acme.example"],
        cc: [],
        subject: "Acme renewal",
        body: "Hi Ravi, the renewal is fine at 12 seats.",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning({ id: workDrafts.id });
    const note = { greeting: "Hi <first name>", signOff: "Cheers, Yash" };
    await database()
      .insert(workStyleNotes)
      .values({ userId, provider: "google", note });
    await database()
      .insert(conversationMessages)
      .values({
        conversationId,
        channel: "telegram",
        direction: "out",
        body: "held for the window",
        status: "deferred",
        deferred: {
          retryAt: "2026-11-27T10:00:00.000Z",
          firstDeferredAt: "2026-11-27T09:59:00.000Z",
          bubbles: ["Your Indigo PNR is QX7ZT2"],
          landedIds: [],
        },
      });

    const stored = await owner.query<{ value: string }>(
      `SELECT body AS value FROM conversation_messages
       UNION ALL SELECT deferred ->> 'sealed' FROM conversation_messages WHERE deferred IS NOT NULL
       UNION ALL SELECT unnest("to") FROM work_drafts
       UNION ALL SELECT subject FROM work_drafts
       UNION ALL SELECT body FROM work_drafts
       UNION ALL SELECT note #>> '{}' FROM work_style_notes`
    );
    expect(stored.rows).toHaveLength(8);
    for (const { value } of stored.rows) {
      expect(sealedKeyIdOf(value)).toBe(fieldKeyIdOf(testKey));
      for (const word of [
        "Indiranagar",
        "QX7ZT2",
        "acme.example",
        "Cheers, Yash",
        "12 seats",
      ]) {
        expect(value).not.toContain(word);
      }
    }
    const [read] = await database()
      .select()
      .from(workDrafts)
      .where(eq(workDrafts.id, draft?.id ?? ""));
    expect(read).toMatchObject({
      to: ["ravi@acme.example", "meera@acme.example"],
      cc: [],
      subject: "Acme renewal",
      body: "Hi Ravi, the renewal is fine at 12 seats.",
    });
    const [style] = await database().select().from(workStyleNotes);
    expect(style?.note).toEqual(note);
    const held = await database()
      .select({ deferred: conversationMessages.deferred })
      .from(conversationMessages)
      .where(eq(conversationMessages.status, "deferred"));
    expect(held[0]?.deferred?.bubbles).toEqual(["Your Indigo PNR is QX7ZT2"]);
    // The reads that moved to code, through this driver.
    const hits = await searchOwnMessages(database(), {
      userId,
      terms: ["thai"],
      limit: 3,
    });
    expect(hits.map((hit) => hit.body)).toEqual([
      "the THAI place in Indiranagar, booking ZK4471",
    ]);
    expect(
      await redactInConversation(database(), conversationId, ["ZK4471"])
    ).toBe(1);
    const [redacted] = await database()
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.direction, "in"));
    expect(redacted?.body).toBe(
      "the THAI place in Indiranagar, booking [password]"
    );
  });

  it("finds a filed item by its reference's keyed hash, and one kept before by its opened facts", async () => {
    await fileItem(database(), {
      userId,
      kind: "trip",
      sourceId: "pg-mail-1",
      facts: { vendor: "Indigo", reference: "QX7ZT2" },
      receivedAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await owner.query(
      "INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at) VALUES ($1, 'trip', 'pg-mail-0', $2::jsonb, now() - interval '2 minutes', now() + interval '1 day')",
      [userId, JSON.stringify({ vendor: "Indigo", reference: "qx7zt2" })]
    );
    const found = await filedUnderReference(database(), {
      userId,
      kind: "trip",
      reference: "Qx7zT2",
    });
    expect(found.map((row) => row.facts)).toEqual([
      { vendor: "Indigo", reference: "QX7ZT2" },
      { vendor: "Indigo", reference: "qx7zt2" },
    ]);
  });

  it("seals rows from before in place as the app's own role, again in a rotation, and back to the clear for a roll-back", async () => {
    await owner.query(
      "INSERT INTO conversation_messages (conversation_id, channel, direction, body, offer, status) VALUES ($1, 'telegram', 'out', 'kept before sealing began', $2::jsonb, 'sent')",
      [
        conversationId,
        JSON.stringify({
          kind: "checkout",
          label: "a pram for Asha",
          pick: 1,
          picks: [],
        }),
      ]
    );
    await owner.query(
      "INSERT INTO work_drafts (user_id, provider, conversation_id, \"to\", cc, subject, body, expires_at) VALUES ($1, 'google', $2, ARRAY['neha@acme.example'], ARRAY[]::text[], 'Kept before', 'Words kept before.', now() + interval '1 day')",
      [userId, conversationId]
    );
    const before = await owner.query<{ value: string }>(
      `SELECT row_to_json(m)::text AS value FROM (SELECT body, offer FROM conversation_messages WHERE body = 'kept before sealing began') m
       UNION ALL SELECT row_to_json(d)::text FROM (SELECT "to", subject, body FROM work_drafts WHERE subject = 'Kept before') d
       UNION ALL SELECT facts::text FROM filed_items WHERE source_id = 'pg-mail-0'`
    );
    expect(before.rows).toHaveLength(3);
    const keys = fieldKeysOf(testKey, undefined);
    const passes = await sealFieldsAtRest(database(), { keys, batch: 2 });
    // The filed item's facts, the message's words and offer, the draft's recipient, subject and words.
    expect(passes.reduce((sum, pass) => sum + pass.sealed, 0)).toBe(6);
    expect(
      (await fieldsStanding(database(), keys)).every(
        (field) => field.current === field.rows && field.clear === 0
      )
    ).toBe(true);
    const [hashed] = await owner
      .query<{ hash: string | null }>(
        "SELECT reference_hash AS hash FROM filed_items WHERE source_id = 'pg-mail-0'"
      )
      .then((result) => result.rows);
    expect(hashed?.hash).toBe(lookupHashOf("filed_items.reference", "qx7zt2"));

    const rotation = await sealFieldsAtRest(database(), {
      keys: fieldKeysOf(newKey, testKey),
    });
    expect(rotation.reduce((sum, pass) => sum + pass.sealed, 0)).toBe(0);
    expect(rotation.reduce((sum, pass) => sum + pass.resealed, 0)).toBe(14);
    vi.stubEnv("SECRET_ENCRYPTION_KEY", newKey);
    const [kept] = await database()
      .select({ offer: conversationMessages.offer })
      .from(conversationMessages)
      .where(eq(conversationMessages.status, "sent"));
    expect(kept?.offer?.label).toBe("a pram for Asha");

    const opened = await openFieldsAtRest(database(), {
      keys: fieldKeysOf(newKey, undefined),
    });
    expect(opened.every((pass) => pass.unreadable + pass.raced === 0)).toBe(
      true
    );
    const after = await owner.query<{ value: string }>(
      `SELECT row_to_json(m)::text AS value FROM (SELECT body, offer FROM conversation_messages WHERE body = 'kept before sealing began') m
       UNION ALL SELECT row_to_json(d)::text FROM (SELECT "to", subject, body FROM work_drafts WHERE subject = 'Kept before') d
       UNION ALL SELECT facts::text FROM filed_items WHERE source_id = 'pg-mail-0'`
    );
    // Byte for byte what the release before kept, so it can read its own rows again.
    expect(after.rows).toEqual(before.rows);
  });
});
