/**
 * The cap through the real tools on real SQL (MEM-CAP; memory I5): the framework's own save meets
 * the named cap, and a full document then offers what could go, oldest guess first and never a
 * rule, a health fact, a line others lean on or one with a day; a correction cannot make a line the
 * framework refuses the document over; and each refusal is counted. The framework's refusals are
 * pinned by their words at the version we run, since the save reads them.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { MemoryToolsContext } from "eve/memory";
import { fileMemory, inMemory } from "eve/memory/file";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as Database from "@db";
import { longestNote, profileMemoryCap } from "@core/memory/cap";
import { memoryEntries } from "@core/rights/memory";
import { provisionChannelIdentity } from "@db/services/messaging";
import {
  readMemoryDocument,
  writeMemoryDocument,
} from "@db/services/memory-documents";
import { ensureScope } from "@db/services/scope";
import * as Trace from "@agent/lib/messaging/trace";
import {
  ownedFileMemory,
  preserveProfileMemoryCancellation,
} from "@agent/lib/profile-memory";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);
const key = "profile-memory-cap-key";
let workspaceId = "";

const signal = new AbortController().signal;

/** A document as the framework writes one, from these lines numbered in order. */
function documentOf(lines: readonly string[]) {
  return `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(lines.length - 1)} -->\n${lines
    .map((line, index) => `${String(index)}: ${line}\n`)
    .join("")}`;
}

/**
 * Whether the framework reads a document back, which it refuses whole over one bad line: its own
 * save reads the document first, and throws on one it refuses.
 */
async function frameworkReads(content: string) {
  const backend = inMemory();
  await backend.write({ key, content, expectedVersion: null, signal });
  const tools = await fileMemory({ backend }).tools?.(
    // SAFETY: the framework's tools read only the scope key and the slot.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tools context in part.
    { memory: { scope: { key }, slot: "profile" } } as never
  );
  try {
    await tools?.save_memory?.execute({ text: "a check" }, toolContextFor());
    return true;
  } catch {
    return false;
  }
}

function toolsContext(): MemoryToolsContext {
  return {
    abortSignal: signal,
    channel: { kind: "channel:eve", metadata: {} },
    memory: {
      scope: { key, namespace: "profile-memory-v1", value: workspaceId },
      slot: "profile",
    },
    session: {
      auth: {
        current: {
          attributes: { workspaceId, market: "dev" },
          authenticator: "messaging",
          principalId: "better-auth:cap-person",
          principalType: "user",
        },
        initiator: null,
      },
      id: "session",
    },
  };
}

async function profileTools() {
  const provider = preserveProfileMemoryCancellation(ownedFileMemory());
  const tools = await provider.tools(toolsContext());
  if (!tools) throw new Error("No memory tools.");
  return tools;
}

const context = () => toolContextFor({ auth: toolsContext().session.auth });

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "cap-person",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "cap-person@channel.invalid",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  await ensureScope(scope);
  workspaceId = scope.workspaceId;
});

afterAll(async () => {
  await client.close();
});

describe("the framework's own refusals, in its words at the version we run", () => {
  it("refuses a save past the cap, a line past its bytes and a document past its bytes", async () => {
    const save = async (maxCharacters: number, texts: readonly string[]) => {
      const tools = await fileMemory({
        backend: inMemory(),
        maxCharacters,
      }).tools?.(
        // SAFETY: the framework's tools read only the scope key and the slot.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tools context in part.
        { memory: { scope: { key }, slot: "profile" } } as never
      );
      for (const text of texts) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each save sees the last.
        await tools?.save_memory?.execute({ text }, toolContextFor());
      }
    };
    const lines = Array.from(
      { length: 200 },
      (_, index) => `prefers aisle seats on long flights, note ${String(index)}`
    );
    await expect(save(profileMemoryCap, lines)).rejects.toThrow(
      /^Memory would exceed the configured 4,000-character limit/u
    );
    await expect(save(profileMemoryCap, ["x".repeat(2049)])).rejects.toThrow(
      /^Memory text exceeds the 2,048-byte limit/u
    );
    await expect(
      save(
        1_000_000,
        Array.from(
          { length: 40 },
          (_, index) => `${"y".repeat(2000)}${String(index)}`
        )
      )
    ).rejects.toThrow(/^Memory document would exceed the 65,536-byte limit/u);
  });
});

describe("a save that meets the cap (MEM-CAP)", () => {
  const seeded = [
    "[rule] [relies 1] any invoice over $5,000 goes to my accountant first",
    "Meera is my accountant",
    "[health] मेरी बेटी को मूंगफली से एलर्जी है",
    "Allergic to shellfish",
    "in Lisbon until spring [until 2027-03-01]",
    "[inferred] seems to like short answers",
    ...Array.from(
      { length: 80 },
      (_, index) =>
        `prefers window seats on long flights, and quiet hotels, note ${String(index)}`
    ),
    "[inferred] seems to like seeing the options before choosing",
  ];

  it("keeps nothing, offers what could go, oldest guess first and never a protected line, and is counted", async () => {
    await writeMemoryDocument(database, {
      key,
      content: documentOf(seeded),
      workspaceId,
      expectedVersion: null,
    });
    const counted = vi.spyOn(Trace, "traceMetric");
    const tools = await profileTools();
    const said = z
      .looseObject({
        saved: z.literal(false),
        full: z.literal(true),
        could_go: z.array(z.string()),
      })
      .parse(
        await tools.save_memory?.execute({ text: "Likes figs" }, context())
      );
    expect(said.could_go).toEqual([
      "5: seems to like short answers",
      "86: seems to like seeing the options before choosing",
      "6: prefers window seats on long flights, and quiet hotels, note 0",
    ]);
    expect(counted).toHaveBeenCalledWith("memory.save_refused", 1, {
      result: "cap",
      market: undefined,
    });
    // Nothing went, and nothing was added.
    const row = await readMemoryDocument(database, key);
    expect(row?.content).toBe(documentOf(seeded));
    counted.mockRestore();
  });

  it("says plainly when everything left is theirs to drop by name", async () => {
    const protectedOnly = [
      "[rule] [relies 1] any invoice over $5,000 goes to my accountant first",
      "Meera is my accountant",
      ...Array.from(
        { length: 70 },
        (_, index) =>
          `[rule] invoices from supplier number ${String(index)} go to Meera first`
      ),
    ];
    const row = await readMemoryDocument(database, key);
    await writeMemoryDocument(database, {
      key,
      content: documentOf(protectedOnly),
      workspaceId,
      expectedVersion: row?.version ?? null,
    });
    const tools = await profileTools();
    const said = z
      .looseObject({
        saved: z.literal(false),
        full: z.literal(true),
        note: z.string(),
      })
      .parse(
        await tools.save_memory?.execute({ text: "Likes figs" }, context())
      );
    expect(said.note).toMatch(/go only when they say/u);
    expect(said).not.toHaveProperty("could_go");
  });

  it("refuses a note too long for a line, and counts it", async () => {
    const row = await readMemoryDocument(database, key);
    await writeMemoryDocument(database, {
      key,
      content: documentOf(["Meera is my accountant"]),
      workspaceId,
      expectedVersion: row?.version ?? null,
    });
    const counted = vi.spyOn(Trace, "traceMetric");
    const tools = await profileTools();
    expect(
      await tools.save_memory?.execute({ text: "म".repeat(700) }, context())
    ).toMatchObject({ saved: false });
    expect(counted).toHaveBeenCalledWith("memory.save_refused", 1, {
      result: "line",
      market: undefined,
    });
    counted.mockRestore();
  });
});

describe("a correction, bounded", () => {
  it("takes at most 500 characters", async () => {
    const tools = await profileTools();
    const schema = z
      .custom<z.ZodType>((value) => value instanceof z.ZodType)
      .parse(tools.correct_memory?.inputSchema);
    expect(
      schema.safeParse({ index: 0, text: "x".repeat(longestNote) }).success
    ).toBe(true);
    expect(schema.safeParse({ index: 0, text: "x".repeat(2199) }).success).toBe(
      false
    );
  });

  it("leaves a document the framework still reads when one too long reaches it anyway", async () => {
    const lines = ["Meera is my accountant", "Lives in Indiranagar, Bangalore"];
    const row = await readMemoryDocument(database, key);
    await writeMemoryDocument(database, {
      key,
      content: documentOf(lines),
      workspaceId,
      expectedVersion: row?.version ?? null,
    });
    const tools = await profileTools();
    const said = await tools.correct_memory?.execute(
      { index: 1, text: "x".repeat(2199) },
      context()
    );
    expect(z.looseObject({ note: z.string() }).parse(said).note).toMatch(
      /too long/u
    );
    const after = await readMemoryDocument(database, key);
    expect(after?.content).toBe(documentOf(lines));
    expect(await frameworkReads(after?.content ?? "")).toBe(true);
    // The longest it takes, in the widest script, is written and read back.
    await tools.correct_memory?.execute(
      { index: 1, text: "😀".repeat(longestNote / 2) },
      context()
    );
    const widest = await readMemoryDocument(database, key);
    expect(memoryEntries(widest?.content ?? "")[1]?.text).toBe(
      "😀".repeat(longestNote / 2)
    );
    expect(await frameworkReads(widest?.content ?? "")).toBe(true);
  });
});
