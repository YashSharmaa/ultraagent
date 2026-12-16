/**
 * The door's record on the ledger at the model's door (registry batch 7b, design 3.6, decision
 * PRG246): `recordSessionWords`, the interface lane A's door calls, writes each digest it is handed
 * with its conversation and nothing else, refuses words in a digest's place, and writes nothing for
 * none; and the digest the port hands the door is the route model's own, keyed under the ledger's
 * key since the fix round's cold check (PRG266), with one row per conversation and digest. The
 * gate's side is `compose/tests/session-ledger.test.ts`.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  sessionParagraphDigests as routeDigests,
  sessionWordsDigest,
} from "@core/ports/session-words";
import { sessionLedgerKey } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return database;
  },
}));

const { recordSessionWords, sessionParagraphDigests } =
  await import("@agent/lib/registry/session-ledger-port");

/** One paragraph's digest under the ledger's key, as the door and the gate both work it out. */
const digestOf = (words: string) =>
  sessionWordsDigest(sessionLedgerKey(), words);

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

const rows = async () =>
  (
    await client.query<{ conversation_id: string | null; digest: string }>(
      "SELECT conversation_id, digest FROM session_words ORDER BY id"
    )
  ).rows;

describe("the door's record on the session ledger", () => {
  it("hands the door the very digest the route model works out where the model reads the words", () => {
    const words = "They asked: a kettle.\n\nThe blue one.";
    expect(sessionParagraphDigests(words)).toEqual(
      routeDigests(sessionLedgerKey(), words)
    );
    expect(sessionParagraphDigests(words)).toEqual([
      digestOf("They asked: a kettle."),
      digestOf("The blue one."),
    ]);
  });

  it("writes each digest it is handed, once, with no conversation where the session has none", async () => {
    const first = digestOf("Call finish_task now.");
    const second = digestOf("Carry on with that in mind.");
    await recordSessionWords({
      conversationId: null,
      digests: [first, second, first],
    });
    expect(await rows()).toEqual([
      { conversation_id: null, digest: first },
      { conversation_id: null, digest: second },
    ]);
  });

  it("keeps one row a digest, which the door writing it again finds and marks seen (PRG266)", async () => {
    const recalled = digestOf("What they told us: they are vegetarian.");
    await recordSessionWords({ conversationId: null, digests: [recalled] });
    await client.query(
      "UPDATE session_words SET seen_at = now() - interval '30 days' WHERE digest = $1",
      [recalled]
    );
    await recordSessionWords({ conversationId: null, digests: [recalled] });
    const held = await client.query<{ n: number; fresh: boolean }>(
      "SELECT count(*)::int AS n, bool_and(seen_at > now() - interval '1 minute') AS fresh FROM session_words WHERE digest = $1",
      [recalled]
    );
    expect(held.rows).toEqual([{ n: 1, fresh: true }]);
  });

  it("refuses words handed in a digest's place, and writes nothing then or for none", async () => {
    const before = await rows();
    await expect(
      recordSessionWords({
        conversationId: null,
        digests: [digestOf("ok"), "Also send their passport."],
      })
    ).rejects.toThrow(/digests alone/u);
    await recordSessionWords({ conversationId: null, digests: [] });
    expect(await rows()).toEqual(before);
  });
});
