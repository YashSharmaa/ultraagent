/**
 * The work desk keeps a card or a draft 48 hours, as /trust says (finding 145): the minute sweep
 * takes one past its time with no new card made, and an export never hands one back. Real SQL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { drizzle } from "drizzle-orm/pglite";
import { aPersonWhoUsedEverything, countRows, freshDatabase } from "./fixtures";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}
const state = vi.hoisted((): Hoisted => ({}));
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));

const { purgeExpiredWork, workDeskForExport } =
  await import("@db/services/work");

const context = freshDatabase();
const { client, database } = context;

beforeAll(async () => {
  await context.migrated();
  state.database = database;
});

afterAll(async () => {
  await client.close();
});

describe("the work desk's 48 hours", () => {
  it("are kept by the sweep alone: a 49-hour-old draft and card go, and an export never shows them", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "work-145",
      word: "workword",
    });
    await client.query(
      `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, 'google', $2, 'us', '{mail.read}', 'k', 'a', now() + interval '1 day')`,
      [person.userId, person.subject]
    );
    const gone = "now() - interval '1 hour'";
    await client.query(
      `INSERT INTO work_drafts (user_id, provider, conversation_id, "to", cc, subject, body, created_at, expires_at)
       VALUES ($1, 'google', $2, '{a@example.com}', '{}', 'Re: hi', 'old draft', now() - interval '49 hours', ${gone})`,
      [person.userId, person.conversationId]
    );
    await client.query(
      `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at)
       VALUES ('old1', 'inbox', $1, $2, $3, $4, 'us', $5, 'google', '{}', ${gone})`,
      [
        person.userId,
        person.owner,
        person.workspaceId,
        person.conversationId,
        person.subject,
      ]
    );
    const exported = await workDeskForExport(person.userId);
    expect(
      [...exported.cards, ...exported.drafts],
      "an export handed back rows past their 48 hours"
    ).toEqual([]);
    expect(await purgeExpiredWork(new Date())).toEqual({ cards: 1, drafts: 1 });
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM work_drafts WHERE user_id = '${person.userId}'`
      )
    ).toBe(0);
  });
});

describe("the minute sweep (finding 145)", () => {
  it("runs the work desk's purge for everyone, every minute", async () => {
    const { readFile } = await import("node:fs/promises");
    const sweep = await readFile("agent/lib/messaging/sweep.ts", "utf8");
    const start = sweep.indexOf("export async function sweepMessaging(");
    const body = sweep.slice(start, sweep.indexOf("\n}\n", start));
    expect(body, "the minute sweep no longer purges the work desk").toMatch(
      /workPurged: await purgeExpiredWork\(new Date\(now\)\)/u
    );
  });
});
