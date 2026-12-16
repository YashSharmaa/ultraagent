/**
 * A line kept on a turn whose message read as health carries its `[health]` tag, though the word
 * list misses it (MEM-HEALTH-TYPED's reading in BG3-M's tag; decisions TQ3, TM5 and B3X3). Through
 * the real save tool and the real consent path on real SQL; the decision layer is the one boundary
 * faked, and the gate's own reading of the line is the one the tag reads, so no second call is
 * made. Before the integration the tag read the list alone: the two "(was not)" cases failed.
 * Made-up words.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { MemoryToolsContext } from "eve/memory";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { memoryEntries } from "@core/rights/memory";
import { provisionChannelIdentity } from "@db/services/messaging";
import { readMemoryDocument } from "@db/services/memory-documents";
import { ensureScope } from "@db/services/scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedRegistry } from "@tests/helpers/prompts";

const client = new PGlite();
const database = drizzle(client);
const signal = new AbortController().signal;

/** What the decision layer answers when a line to keep is asked about, and how often it was. */
interface Vendor {
  chance: number | undefined;
  fails: boolean;
  calls: number;
}

const vendor = vi.hoisted((): Vendor => ({
  chance: undefined,
  fails: false,
  calls: 0,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    stackFor: () => ({
      llm: {
        decide: () => {
          vendor.calls += 1;
          if (vendor.fails) {
            return Promise.reject(new Error("The vendor is down."));
          }
          return Promise.resolve({
            answers:
              vendor.chance === undefined
                ? []
                : [
                    {
                      id: "health_fact",
                      value: vendor.chance >= 0.5,
                      probability: vendor.chance,
                    },
                  ],
            usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
            asked: "one_judgment",
          });
        },
      },
    }),
    ledger: { record: () => Promise.resolve() },
  },
}));

const { ownedFileMemory, preserveProfileMemoryCancellation } =
  await import("@agent/lib/profile-memory");

let userId = "";
let turns = 0;

/** A person's turn in a chat, with what their message read for health, if anything did. */
function aTurn(health?: "yes" | "no" | "unread") {
  turns += 1;
  return {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId: randomUUID(),
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `health-tag-turn-${String(turns)}`,
      inboundId: BigInt(turns),
      subjectHash: "feedfacefeedface",
      health,
    }),
    initiator: null,
  };
}

/** Keeps one line on its own turn, in a document of its own, and reads back what was kept. */
async function keptOn(auth: ReturnType<typeof aTurn>, text: string) {
  const key = `health-tag-${randomUUID()}`;
  const context: MemoryToolsContext = {
    abortSignal: signal,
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
  await tools?.save_memory?.execute({ text }, toolContextFor({ auth }));
  const row = await readMemoryDocument(database, key);
  const [entry] = memoryEntries(row?.content ?? "");
  if (entry?.text !== text) throw new Error("The line was not kept.");
  return entry.health === true;
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "health-tag-person",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "health-tag-person@channel.invalid",
  });
  userId = identity.userId;
  await ensureScope(accessScopeForUser(`better-auth:${userId}`));
});

beforeEach(() => {
  vendor.chance = undefined;
  vendor.fails = false;
  vendor.calls = 0;
});

afterAll(async () => {
  await client.close();
});

describe("a line kept on a turn, and its [health] tag", () => {
  it("is tagged where the message read as health and the list misses it, on the message's yes where the line's own read says nothing (was not)", async () => {
    expect(await keptOn(aTurn("yes"), "Sugar patient")).toBe(true);
    // Each line is read on its own since OA-1 (ruling E5), once, and the tag reads that verdict.
    expect(vendor.calls).toBe(1);
  });

  it("is tagged where the line's own reading said yes, on that one reading (was not)", async () => {
    vendor.chance = 0.9;
    expect(await keptOn(aTurn("unread"), "मुझे डायबिटीज़ है")).toBe(true);
    // The consent path read the line once, and the tag read that same verdict.
    expect(vendor.calls).toBe(1);
  });

  it("is not tagged where the message read no", async () => {
    expect(await keptOn(aTurn("no"), "Prefers window seats")).toBe(false);
    expect(vendor.calls).toBe(0);
  });

  it("is not tagged where the line's reading failed: that asks them, and says nothing of health", async () => {
    vendor.fails = true;
    expect(await keptOn(aTurn("unread"), "Lives in Pune")).toBe(false);
    expect(vendor.calls).toBe(1);
  });

  it("reads the list alone on a path that read no message of theirs, as it always did", async () => {
    vendor.chance = 0.99;
    expect(await keptOn(aTurn(), "Sugar patient")).toBe(false);
    expect(await keptOn(aTurn(), "has type 2 diabetes")).toBe(true);
    expect(vendor.calls).toBe(0);
  });
});
