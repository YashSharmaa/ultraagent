/**
 * A turn's search cap, on real SQL: calls side by side share it, and a repeat is not sent twice
 * (contract section 12, row 26). The tool keys each query by a keyed hash; this test's key is plain.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planQueries, queryKey, searchCaps } from "@core/research/search-plan";
import { conversationTurns } from "../schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "../services/messaging";
import { reserveTurnSearches } from "../services/searches";

const client = new PGlite();
const database = drizzle(client);
const keyOf = (query: string) => `h-${queryKey(query).replaceAll(" ", "-")}`;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "person-search",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "person-search@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-search",
    userId: identity.userId,
    market: "dev",
  });
  await database
    .insert(conversationTurns)
    .values({ turnKey: "turn-s", conversationId, market: "dev", stages: {} });
});

afterAll(async () => {
  await client.close();
});

const call = (queries: readonly string[]) =>
  reserveTurnSearches(database, "turn-s", (sentBefore) =>
    planQueries({
      queries,
      sentBefore,
      left: searchCaps.perTurn - sentBefore.length,
      keyOf,
    }).send.map(keyOf)
  );

describe("a turn's search cap", () => {
  it("holds across calls side by side, and sends a repeat once", async () => {
    const granted = await Promise.all([
      call(["oslo fares", "bergen fares", "oslo  fares"]),
      call(["tromso fares", "oslo fares"]),
      call(["stavanger fares", "alesund fares", "bodo fares"]),
      call(["narvik fares", "kirkenes fares"]),
    ]);
    const all = granted.flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(searchCaps.perTurn);
    expect(await call(["one more"])).toEqual([]);
    const [row] = await database
      .select({ tags: conversationTurns.tags })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, "turn-s"));
    expect(
      Object.keys(row?.tags ?? {}).filter((key) => key.startsWith("search:"))
    ).toHaveLength(searchCaps.perTurn);
  });

  it("notes nothing for a turn with no row", async () => {
    expect(
      await reserveTurnSearches(database, "no-such-turn", () => ["h-x"])
    ).toEqual(["h-x"]);
  });
});
