/**
 * Migration 0073 on rows of the old shape (C3A1, C3A3): a database taken to 0072, given the rows a
 * founder's bot keeps today, then taken on. A reply's words go once told or past 2 days, and
 * nothing else of any filing; an untold reply from the last 2 days keeps them for the sweep to say.
 * A waitlist row of the old shape keeps everything it had and reads NULL in the new columns, which
 * the notice command reads as "no way to reach yet". Also from nothing, as a fresh install runs it.
 */
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

const journalSchema = z.looseObject({
  entries: z.array(z.looseObject({ idx: z.number(), tag: z.string() })),
});

const folders: string[] = [];

/** The migrations folder as main had it before 0073: every file, and a journal that stops at 0072. */
function foldersUpTo0072() {
  const folder = mkdtempSync(join(tmpdir(), "migrations-0072-"));
  folders.push(folder);
  cpSync("db/migrations", folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = journalSchema.parse(
    JSON.parse(readFileSync(journalPath, "utf8"))
  );
  const kept = journal.entries.filter((entry) => entry.idx <= 72);
  expect(kept.at(-1)?.tag).toBe("0072_held_reads_and_stable_workstreams");
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: kept }));
  return folder;
}

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

const dayMs = 24 * 60 * 60 * 1000;

async function rows(database: ReturnType<typeof drizzle>, query: string) {
  const result = await database.execute(sql.raw(query));
  return z.array(z.record(z.string(), z.json())).parse(result.rows);
}

describe("migration 0073 on rows kept before it", () => {
  it("strips the words of replies told or past 2 days, and nothing else", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await migrate(database, { migrationsFolder: foldersUpTo0072() });
    await database.execute(
      sql`INSERT INTO "user" (id, name, email) VALUES ('u1', 'Ana', 'u1@example.test')`
    );
    const now = Date.now();
    const filed = [
      // A reply already told under the old rule: its words go.
      ["told", "reply", now - 60_000, now - 30_000],
      // A reply nobody was told, from 3 days ago: past the edge, its words go.
      ["old_untold", "reply", now - 3 * dayMs, null],
      // A reply from an hour ago, held by quiet hours: kept for the sweep to say whole.
      ["recent_untold", "reply", now - 60 * 60_000, null],
      // Not replies: a `words` key here is not a reply's, and the migration never reads it.
      ["order", "order", now - 3 * dayMs, now - 3 * dayMs],
      ["other", "other", now - 60_000, null],
    ] as const;
    for (const [source, kind, createdAt, notifiedAt] of filed) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- A handful of rows, in order. */
      await database.execute(sql`
        INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at, notified_at, created_at)
        VALUES ('u1', ${kind}, ${source},
          ${JSON.stringify({ title: `Reply ${source}`, sender: "Ana Host", subject: "Arriving late", words: `words of ${source}` })}::jsonb,
          ${new Date(createdAt)}, ${new Date(now + 30 * dayMs)},
          ${notifiedAt === null ? null : new Date(notifiedAt)}, ${new Date(createdAt)})
      `);
    }
    await database.execute(sql`
      INSERT INTO waitlist_entries (number_hash, sealed_number, country, market, consent_wording, consented_at, expires_at)
      VALUES ('old-hash', 'sealed', 'PE', 'pe', '0123456789abcdef', now(), now() + interval '300 days')
    `);

    await migrate(database, { migrationsFolder: "db/migrations" });

    const after = await rows(
      database,
      "SELECT source_id, facts FROM filed_items ORDER BY source_id"
    );
    const factsOf = (source: string) =>
      after.find((row) => row.source_id === source)?.facts;
    const kept = {
      title: "Reply told",
      sender: "Ana Host",
      subject: "Arriving late",
    };
    expect(factsOf("told")).toEqual(kept);
    expect(factsOf("old_untold")).toEqual({
      ...kept,
      title: "Reply old_untold",
    });
    expect(factsOf("recent_untold")).toEqual({
      ...kept,
      title: "Reply recent_untold",
      words: "words of recent_untold",
    });
    expect(factsOf("order")).toMatchObject({ words: "words of order" });
    expect(factsOf("other")).toMatchObject({ words: "words of other" });

    const [old] = await rows(
      database,
      "SELECT number_hash, sealed_number, market, channel, sealed_address, chat_hash, notice_claimed_at FROM waitlist_entries"
    );
    expect(old).toEqual({
      number_hash: "old-hash",
      sealed_number: "sealed",
      market: "pe",
      channel: null,
      sealed_address: null,
      chat_hash: null,
      notice_claimed_at: null,
    });
    await pglite.close();
  });

  // C3V3 (cold verifier c4): a reply whose old "Want the gist?" line already went out under
  // `proactive:filed:<id>`, but whose mark as told never landed (a crash between the two), reads
  // untold. Under the new key it would be sent a second time, now with its words; it is marked told
  // instead, and its words go as a told reply's do. A line that failed before it went is no line.
  it("marks told, and strips, a reply whose old line already went out", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await migrate(database, { migrationsFolder: foldersUpTo0072() });
    await database.execute(
      sql`INSERT INTO "user" (id, name, email) VALUES ('u1', 'Ana', 'u1@example.test')`
    );
    const now = Date.now();
    for (const source of ["went", "failed", "never"]) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Three rows, in order. */
      await database.execute(sql`
        INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at, notified_at, created_at)
        VALUES ('u1', 'reply', ${source},
          ${JSON.stringify({ title: `Reply ${source}`, sender: "Ana Host", subject: "Arriving late", words: `words of ${source}` })}::jsonb,
          ${new Date(now - 60 * 60_000)}, ${new Date(now + 30 * dayMs)}, NULL, ${new Date(now - 60 * 60_000)})
      `);
    }
    const [conversation] = await rows(
      database,
      "INSERT INTO conversations (channel, provider_conversation_id, user_id, market) VALUES ('telegram', 'chat-1', 'u1', 'au') RETURNING id"
    );
    const lineOf = (source: string, status: string) =>
      database.execute(sql`
        INSERT INTO conversation_messages (conversation_id, channel, direction, body, idempotency_key, status)
        SELECT ${z.string().parse(conversation?.id)}::uuid, 'telegram', 'out', 'Ana Host replied. Want the gist?',
          'proactive:filed:' || id::text, ${status}
        FROM filed_items WHERE source_id = ${source}
      `);
    await lineOf("went", "sent");
    await lineOf("failed", "failed");

    await migrate(database, { migrationsFolder: "db/migrations" });

    const after = await rows(
      database,
      "SELECT source_id, facts, notified_at IS NOT NULL AS told FROM filed_items ORDER BY source_id"
    );
    const of = (source: string) =>
      after.find((row) => row.source_id === source);
    expect(of("went")).toMatchObject({ told: true });
    expect(of("went")?.facts).not.toHaveProperty("words");
    for (const source of ["failed", "never"]) {
      expect(of(source)).toMatchObject({
        told: false,
        facts: { words: `words of ${source}` },
      });
    }
    await pglite.close();
  });

  it("from nothing, refuses a chat hold with no chat to find it by", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await migrate(database, { migrationsFolder: "db/migrations" });
    const insert = (
      channel: string,
      address: string | null,
      chat: string | null
    ) =>
      database.execute(sql`
        INSERT INTO waitlist_entries (number_hash, sealed_number, country, market, consent_wording, consented_at, expires_at, channel, sealed_address, chat_hash)
        VALUES (${`h-${channel}-${String(address)}-${String(chat)}`}, 'sealed', 'PE', 'pe', '0123456789abcdef', now(), now() + interval '300 days', ${channel}, ${address}, ${chat})
      `);
    await expect(insert("telegram", null, "chat")).rejects.toMatchObject({
      cause: { constraint: "waitlist_entries_address_check" },
    });
    await expect(
      insert("telegram", "sealed-address", null)
    ).rejects.toMatchObject({
      cause: { constraint: "waitlist_entries_chat_check" },
    });
    await expect(insert("imessage", null, "chat")).rejects.toMatchObject({
      cause: { constraint: "waitlist_entries_address_check" },
    });
    await expect(insert("sms", "sealed-address", "chat")).rejects.toMatchObject(
      { cause: { constraint: "waitlist_entries_channel_check" } }
    );
    await insert("telegram", "sealed-address", "chat");
    await insert("imessage", "sealed-address", "chat");
    expect(
      await rows(database, "SELECT count(*)::int AS n FROM waitlist_entries")
    ).toEqual([{ n: 2 }]);
    await pglite.close();
  });
});
