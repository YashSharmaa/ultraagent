/**
 * Taking back their say on health facts takes out every line recall treats as one (finding 3 of
 * the cold audit): a line kept with the `[health]` tag goes even where the word list would not
 * read it, as recall's health section reads it. A plain line stays. Real SQL (PGlite) and the
 * real `withdrawHealthConsent`; only the ledger is stood in.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { drizzle } from "drizzle-orm/pglite";
import { readsAsHealthFact } from "@core/safety/health";
import { provisionChannelIdentity } from "@db/services/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { freshDatabase } from "./fixtures";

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

vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
}));

const { withdrawHealthConsent } = await import("@agent/lib/rights/desk");

const { client, database, migrated } = freshDatabase();
let workspaceId = "";
let userId = "";
const tagged = "Has psoriasis on both elbows";

beforeAll(async () => {
  await migrated();
  state.database = database;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "health-withdrawal-1",
    market: "us",
    method: "channel_sender",
    syntheticEmail: "health-withdrawal-1@messaging.invalid",
  });
  userId = identity.userId;
  ({ workspaceId } = accessScopeForUser(`better-auth:${userId}`));
});

afterAll(async () => {
  await client.close();
});

describe("withdrawing health consent", () => {
  it("removes a [health]-tagged line the word list misses, a listed one, and keeps a plain one", async () => {
    // The point of the case: the list alone would keep this line.
    expect(readsAsHealthFact(tagged)).toBe(false);
    await client.query(
      `INSERT INTO memory_documents (key, content, workspace_id) VALUES ($1, $2, $3)`,
      [
        "memory-health-withdrawal",
        [
          `1: [health] ${tagged}`,
          "2: takes metformin every morning",
          "3: likes window seats",
        ].join("\n"),
        workspaceId,
      ]
    );
    const reply = await withdrawHealthConsent(
      {
        userId,
        workspaceId,
        subject: "subject-health-withdrawal",
        channel: "telegram",
        market: "us",
        conversation: { channel: "telegram", conversationId: "1" },
      },
      "natural_language"
    );
    expect(reply, "a tagged line the list misses was kept").toContain(
      "I removed 2"
    );
    const { rows } = await client.query<{ content: string }>(
      `SELECT content FROM memory_documents WHERE key = 'memory-health-withdrawal'`
    );
    const content = rows[0]?.content ?? "";
    expect(content).not.toContain("psoriasis");
    expect(content).not.toContain("metformin");
    expect(content).toContain("window seats");
  });
});
