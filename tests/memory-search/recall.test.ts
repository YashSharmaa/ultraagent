/**
 * Memory search in a turn's recall and after a write (MS item 5; decisions WMS2, WMS5 to WMS7):
 * on at `internal` and off at every other status (FD1), a ranking only where the local models
 * answered within the budget, today's recall when they did not, and a write's new lines indexed
 * after the save with a replaced line folded into the new one. Real SQL on PGlite and the real
 * search; stood in: the composition, whose local models are made up and answer by word overlap.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { recallText } from "@core/memory/recall";
import { wordsOf } from "@core/memory-search/text";
import type { MemorySearchModels } from "@core/ports/memory-search";
import { memoryEntries } from "@core/rights/memory";
import * as schema from "@db/schema";
import { memoryVectors } from "@db/schema/memory-vectors";
import { workspaces } from "@db/schema/workspaces";
import {
  readMemoryDocument,
  writeMemoryDocument,
} from "@db/services/memory-documents";
import { dbVectorIndex } from "@db/services/memory-vectors";
import { applyTreeSchema } from "../helpers/living-world";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import { buildTurnContext, rankedLinesNote } from "@tests/helpers/turn-notes";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  models?: MemorySearchModels | undefined;
  /** What the quick-decision chain says to "does the later line end the earlier one". */
  replaces: boolean;
  embedCalls: number;
  decideCalls: number;
}
const state = vi.hoisted((): Hoisted => ({
  replaces: false,
  embedCalls: 0,
  decideCalls: 0,
}));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        const internal = { ...plane.markets.us, status: "internal" };
        return {
          plane: { ...plane, markets: { ...plane.markets, us: internal } },
        };
      },
    },
    stackFor: () => ({
      memorySearch: { models: () => Promise.resolve(state.models) },
      llm: {
        decide: () => {
          state.decideCalls += 1;
          return Promise.resolve({
            answers: [
              {
                id: "replaces",
                value: state.replaces,
                probability: state.replaces ? 0.95 : 0.05,
              },
            ],
          });
        },
      },
    }),
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  },
}));

const {
  relevantLines,
  afterMemoryWrite,
  beginRanking,
  profileMemoryKey,
  warmMemorySearch,
} = await import("@agent/lib/memory/search");

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  const id = randomUUID();
  const statements: readonly string[] = await generateMigration(
    generateDrizzleJson(schema, id),
    generateDrizzleJson({ ...schema, memoryVectors }, id)
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) await client.exec(statement);
  /* oxlint-enable eslint/no-await-in-loop */
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});

/** Word buckets: lines that share words are near. */
function vector(text: string) {
  const out = new Float32Array(64);
  for (const word of wordsOf(text)) {
    let hash = 0;
    for (const unit of word)
      hash = (hash * 31 + (unit.codePointAt(0) ?? 0)) % 64;
    out[hash] = (out[hash] ?? 0) + 1;
  }
  return out;
}

/** A made-up embedder: a vector of word buckets, so lines that share words are near. */
function bucketModels(options: { readonly fails?: boolean } = {}) {
  return {
    embedder: {
      model: "bucket-embedder",
      embed: (texts: readonly string[]) => {
        state.embedCalls += 1;
        return options.fails === true
          ? Promise.reject(new Error("connection refused"))
          : Promise.resolve(texts.map(vector));
      },
    },
    reranker: {
      model: "bucket-reranker",
      rerank: (query: string, documents: readonly string[]) => {
        const asked = new Set(wordsOf(query));
        return Promise.resolve(
          documents.map(
            (text) => wordsOf(text).filter((word) => asked.has(word)).length
          )
        );
      },
    },
  } satisfies MemorySearchModels;
}

const document = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->",
  "0: Is vegetarian and avoids eggs",
  "1: Works as a product designer at a fintech in Bangalore",
  "2: Sister Kavya lives in Pune",
  "3: [rule] anything about the Goa trip goes to my partner first",
  "",
].join("\n");

const founder = { market: "us", subjectHash: "f".repeat(32) };
const tester = { market: "in", subjectHash: "t".repeat(32) };

async function seeded(content = document) {
  const key = `recall-${randomUUID()}`;
  await writeMemoryDocument(database, {
    key,
    content,
    expectedVersion: null,
  });
  return key;
}

describe("a turn's recall (MS item 5, WMS7)", () => {
  it("lists the lines that answer the message first, at internal, and the full document still goes", async () => {
    state.models = bucketModels();
    const key = await seeded();
    const entries = memoryEntries(document);
    const lines = await relevantLines({
      key,
      entries,
      message: "where does my sister Kavya live",
      workspaceId: undefined,
      subject: founder,
    });
    expect(lines?.[0]).toBe(2);
    // The ranking goes in the turn's note, and the document still goes whole, the same whatever
    // the message (SP-R, SPB1).
    const notes = buildTurnContext({
      now: Date.now(),
      route: "chat",
      disclosedThisTurn: false,
      unansweredEarlier: false,
      rankedLines: lines,
    });
    expect(notes).toContain(rankedLinesNote(lines ?? []));
    const text = recallText(seedPrompts, entries).text;
    expect(text).not.toContain("Most relevant to this message");
    for (const entry of entries) expect(text).toContain(entry.text);
    // The turn's sync indexed every line on the way.
    expect(await dbVectorIndex(database).count(key)).toBe(4);
  });

  it("asks for the message's vector beside the sync's own embeds, once, and ranks as before (BFC3)", async () => {
    const calls: { role: string; texts: number; start: number; end: number }[] =
      [];
    const slow = bucketModels();
    state.models = {
      ...slow,
      embedder: {
        model: slow.embedder.model,
        embed: async (texts: readonly string[], role: string) => {
          const start = performance.now();
          await new Promise((resolve) => {
            setTimeout(resolve, 150);
          });
          const out = await slow.embedder.embed(texts);
          calls.push({
            role,
            texts: texts.length,
            start,
            end: performance.now(),
          });
          return out;
        },
      },
    };
    // A document none of whose lines has a vector yet: the sync embeds all four first.
    const key = await seeded();
    const lines = await relevantLines({
      key,
      entries: memoryEntries(document),
      message: "where does my sister Kavya live",
      workspaceId: undefined,
      subject: founder,
    });
    expect(lines?.[0]).toBe(2);
    const queries = calls.filter(({ role }) => role === "query");
    const documents = calls.filter(({ role }) => role === "document");
    expect(queries).toHaveLength(1);
    expect(documents.map(({ texts }) => texts)).toEqual([4]);
    // The question was on its way before the lines' vectors came back, not after.
    expect(queries[0]?.start ?? Infinity).toBeLessThan(documents[0]?.end ?? 0);
  });

  it("opens the way to its model as a message comes in, only where a search could run (BFC4)", async () => {
    const bucket = bucketModels();
    let warmed = 0;
    state.models = {
      ...bucket,
      embedder: {
        ...bucket.embedder,
        warm: () => {
          warmed += 1;
          return Promise.resolve();
        },
      },
    };
    state.embedCalls = 0;
    warmMemorySearch(tester);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(warmed).toBe(0);
    warmMemorySearch(founder);
    await vi.waitFor(() => {
      expect(warmed).toBe(1);
    });
    // It embeds nothing: no words of theirs go with it.
    expect(state.embedCalls).toBe(0);
    // A market with no model it may use has nothing to open, and nothing fails.
    state.models = undefined;
    warmMemorySearch(founder);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(warmed).toBe(1);
  });

  it("is off for a tester: no ranking and no model call", async () => {
    state.models = bucketModels();
    state.embedCalls = 0;
    const key = await seeded();
    expect(
      await relevantLines({
        key,
        entries: memoryEntries(document),
        message: "where does my sister Kavya live",
        workspaceId: undefined,
        subject: tester,
      })
    ).toBeUndefined();
    expect(state.embedCalls).toBe(0);
  });

  it("reads as today when the model host is down or the market has no models", async () => {
    const key = await seeded();
    const input = {
      key,
      entries: memoryEntries(document),
      message: "where does my sister Kavya live",
      workspaceId: undefined,
      subject: founder,
    };
    state.models = bucketModels({ fails: true });
    expect(await relevantLines(input)).toBeUndefined();
    state.models = undefined;
    expect(await relevantLines(input)).toBeUndefined();
    expect(recallText(seedPrompts, input.entries).text).not.toContain(
      "Most relevant"
    );
  });

  it("never names a line the document does not hold", async () => {
    expect(rankedLinesNote([2, 2])).toContain("best first: 2.");
    // The ranking for a turn reads the document by its owner's key and names only its own lines.
    state.models = bucketModels();
    const workspaceId = `personal:${randomUUID().replaceAll("-", "")}`;
    await database.insert(workspaces).values({ id: workspaceId });
    await writeMemoryDocument(database, {
      key: profileMemoryKey(workspaceId),
      workspaceId,
      content: document,
      expectedVersion: null,
    });
    const lines = await beginRanking({
      workspaceId,
      subject: founder,
      message: () => Promise.resolve("where does my sister Kavya live"),
    }).settled();
    expect(lines?.[0]).toBe(2);
    const held = new Set(memoryEntries(document).map(({ index }) => index));
    for (const at of lines ?? []) expect(held.has(at)).toBe(true);
  });
});

describe("after a write (MS item 5, WMS2, WMS6)", () => {
  it("indexes the new line, and folds a line it replaces into it with the old wording as history", async () => {
    state.models = bucketModels();
    state.replaces = false;
    const before = [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
      "0: Lives in Indiranagar Bangalore",
      "1: Works as a product designer",
      "",
    ].join("\n");
    const key = await seeded(before);
    await afterMemoryWrite({
      key,
      content: before,
      workspaceId: undefined,
      subject: founder,
    });
    await vi.waitFor(async () => {
      expect(await dbVectorIndex(database).count(key)).toBe(2);
    });
    const after = `${before.replace("lastAllocatedIndex=1", "lastAllocatedIndex=2")}2: Lives in Sydney now, moved from Bangalore\n`;
    const read = await readMemoryDocument(database, key);
    await writeMemoryDocument(database, {
      key,
      content: after,
      expectedVersion: read?.version ?? null,
    });
    state.replaces = true;
    state.decideCalls = 0;
    await afterMemoryWrite({
      key,
      content: after,
      workspaceId: undefined,
      subject: founder,
    });
    // The line numbered 0 is gone as a line of its own. The fold keeps its words as history,
    // "[was <day>: Lives in Indiranagar Bangalore]", so a plain substring test met any day ending
    // in 0 (the gate, 2026-11-20; decision JF1): the line itself is what must be gone.
    await vi.waitFor(async () => {
      const content = (await readMemoryDocument(database, key))?.content ?? "";
      expect(content).not.toMatch(/^0: /mu);
      const entries = memoryEntries(content);
      expect(entries.map((entry) => entry.index)).not.toContain(0);
      expect(entries.map((entry) => entry.text)).not.toContain(
        "Lives in Indiranagar Bangalore"
      );
    });
    const folded = memoryEntries(
      (await readMemoryDocument(database, key))?.content ?? ""
    );
    const sydney = folded.find((entry) => entry.text.includes("Sydney"));
    expect(sydney?.earlier.map(({ text }) => text)).toEqual([
      "Lives in Indiranagar Bangalore",
    ]);
    expect(
      folded.find((entry) => entry.text.includes("designer"))
    ).toBeDefined();
    expect(state.decideCalls).toBeGreaterThan(0);
  });

  it("asks nothing and folds nothing for a tester, and keeps the save", async () => {
    state.models = bucketModels();
    state.embedCalls = 0;
    state.decideCalls = 0;
    const key = await seeded();
    await afterMemoryWrite({
      key,
      content: document,
      workspaceId: undefined,
      subject: tester,
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(state.embedCalls).toBe(0);
    expect(state.decideCalls).toBe(0);
    expect((await readMemoryDocument(database, key))?.content).toBe(document);
  });
});
