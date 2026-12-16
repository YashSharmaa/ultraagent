/**
 * A plain save says it was saved (W10). In the acceptance run of 2026-11-20 a plain `save_memory`
 * came back with nothing, and the model told them "I couldn't confirm" three saves that were kept.
 * Through the real save tool on real SQL; made-up words.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { MemoryToolsContext } from "eve/memory";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { memoryEntries } from "@core/rights/memory";
import { provisionChannelIdentity } from "@db/services/messaging";
import { readMemoryDocument } from "@db/services/memory-documents";
import { ensureScope } from "@db/services/scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

// Nothing here reads as health, so the decision layer has nothing to say.
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        decide: () =>
          Promise.resolve({
            answers: [],
            usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
            asked: "one_judgment",
          }),
      },
    }),
    ledger: { record: () => Promise.resolve() },
  },
}));

const { ownedFileMemory, preserveProfileMemoryCancellation } =
  await import("@agent/lib/profile-memory");

let userId = "";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "save-result-person",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "save-result-person@channel.invalid",
  });
  userId = identity.userId;
  await ensureScope(accessScopeForUser(`better-auth:${userId}`));
});

afterAll(async () => {
  await client.close();
});

describe("a plain save (W10)", () => {
  it("comes back saved, so nobody is told it could not be confirmed", async () => {
    const auth = {
      current: messagingAuth({
        userId,
        channel: "simulator",
        conversationId: randomUUID(),
        conversation: { channel: "simulator", conversationId: "thread" },
        market: "dev",
        route: "tools",
        turnKey: "save-result-turn",
        inboundId: 1n,
        subjectHash: "feedfacefeedface",
      }),
      initiator: null,
    };
    const key = `save-result-${randomUUID()}`;
    const context: MemoryToolsContext = {
      abortSignal: new AbortController().signal,
      channel: { kind: "channel:eve", metadata: {} },
      memory: {
        scope: {
          key,
          namespace: "profile-memory-v1",
          value: accessScopeForUser(`better-auth:${userId}`).workspaceId,
        },
        slot: "profile",
      },
      session: { auth, id: "session" },
    };
    const tools =
      await preserveProfileMemoryCancellation(ownedFileMemory()).tools(context);
    const result = await tools?.save_memory?.execute(
      { text: "Their accountant is Kabir at Ledgerly." },
      toolContextFor({ auth })
    );
    expect(result).toEqual({ saved: "yes" });
    const row = await readMemoryDocument(database, key);
    expect(
      memoryEntries(row?.content ?? "").map((entry) => entry.text)
    ).toEqual(["Their accountant is Kabir at Ledgerly."]);
  });
});
