/**
 * The switch from the local embedder to OpenAI's on a database as v0.26.0 leaves it (ruling L5 of
 * round l12). v0.26.0 kept each wording's vector under the local model's name,
 * `qwen3-embedding-0.6b-q8_0`; the hosted adapter's vectors are new rows under
 * `text-embedding-3-large` beside them. Proved here, with what the first turns do counted:
 *
 * - the first turn after the switch embeds every wording again, lazily, inside its own recall, and
 *   still ranks; the next turn embeds only its question;
 * - the old model's rows are never compared with the new model's question, though planted so that
 *   they would win if they were;
 * - forgetting a line, everything, or the person removes their vectors of every model, the old
 *   ones included.
 *
 * Real SQL on PGlite with the tree's schema, the real memory search, the real hosted adapter on a
 * fake fetch for both vendors, the real `forgetWhatTheyAsked`; stood in: the composition. Made-up
 * people and lines.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ConversationRef } from "@core/ports/channel";
import type { SearchModels } from "@core/ports/memory-search";
import { wordingKey } from "@core/memory-search/text";
import { memoryEntries } from "@core/rights/memory";
import * as schema from "@db/schema";
import { memoryVectors } from "@db/schema/memory-vectors";
import { memoryDocuments } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { dbVectorIndex } from "@db/services/memory-vectors";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  createHostedEmbedder,
  createHostedReranker,
} from "@adapters/memory-search/openai-openrouter/port";
import { applyTreeSchema } from "../helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  models?: SearchModels | undefined;
}
const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@agent/lib/compute/snapshot", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forgetWorkspacesAbout: () => Promise.resolve(undefined),
}));
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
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
      channel: {
        unsendMany: (_conversation: ConversationRef, ids: readonly string[]) =>
          Promise.resolve({ unsent: ids.length, kept: 0 }),
      },
    }),
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
  },
}));

const { relevantLines } = await import("@agent/lib/memory/search");
const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");

const client = new PGlite();
const database = drizzle(client);

/** The local embedder's name on v0.26.0, as its rows carry it. */
const oldModel = "qwen3-embedding-0.6b-q8_0";
const newModel = "text-embedding-3-large";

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

const document = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
  "0: Prefers window seats on flights",
  "1: Lives in Indiranagar, Bangalore",
  "2: Kavya is my sister, she lives in Pune [was 2026-09-01: Kavya is my sister, she lives in Mysore]",
  "",
].join("\n");

/** Every wording of every line: current ones and the older ones kept as history. */
const wordings = memoryEntries(document).flatMap((entry) =>
  [entry.text].concat(entry.earlier.map(({ text }) => text))
);

const width = 8;
function axis(at: number) {
  const out = Array.from({ length: width }, () => 0);
  out[at] = 1;
  return out;
}

/** The made-up OpenAI: the Bangalore line and any question about living somewhere share axis 0. */
function hostedVector(text: string) {
  if (text.includes("Bangalore") || /where do I live/u.test(text)) {
    return axis(0);
  }
  if (text.includes("window")) return axis(1);
  return axis(2 + (text.length % 5));
}

const bodySchema = z.looseObject({
  input: z.array(z.string()).optional(),
  documents: z.array(z.string()).optional(),
});

/** The hosted pair as the gate hands it to a search: by default with no reranker (L11b, LM9). */
function hostedVendors({ rerank = false } = {}) {
  const calls = { documents: 0, queries: 0, reranks: 0, texts: 0 };
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const body = bodySchema.parse(JSON.parse(z.string().parse(init?.body)));
    if (url.endsWith("/v1/embeddings")) {
      const texts = body.input ?? [];
      const asked =
        texts.length === 1 && /where do I live/u.test(texts[0] ?? "");
      if (asked) calls.queries += 1;
      else {
        calls.documents += 1;
        calls.texts += texts.length;
      }
      return Promise.resolve(
        Response.json({
          data: texts.map((text, index) => ({
            index,
            embedding: hostedVector(text),
          })),
          usage: { prompt_tokens: texts.length * 8 },
        })
      );
    }
    calls.reranks += 1;
    const documents = body.documents ?? [];
    return Promise.resolve(
      Response.json({
        provider: "PrimeIntellect",
        results: documents.map((text, index) => ({
          index,
          relevance_score: text.includes("Bangalore") ? 0.9 : 0.1,
        })),
        usage: { total_tokens: 40, cost: 0.000008 },
      })
    );
  };
  const env = {
    OPENAI_API_KEY: ["sk", "test", "x".repeat(24)].join("-"),
    OPENROUTER_API_KEY: ["sk", "or", "test", "x".repeat(24)].join("-"),
  };
  return {
    calls,
    models: {
      embedder: createHostedEmbedder({ env, fetch }),
      reranker: rerank ? createHostedReranker({ env, fetch }) : undefined,
    } satisfies SearchModels,
  };
}

async function seedPerson(chat: number) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  const { ensureScope } = await import("@db/services/scope");
  await ensureScope(scope);
  return {
    userId: identity.userId,
    conversationId,
    workspaceId: scope.workspaceId,
    chat,
  };
}

function authFor(me: Awaited<ReturnType<typeof seedPerson>>) {
  return {
    current: messagingAuth({
      userId: me.userId,
      channel: "telegram",
      conversationId: me.conversationId,
      conversation: { channel: "telegram", conversationId: String(me.chat) },
      market: "in",
      route: "tools",
      turnKey: `turn-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: "s".repeat(32),
    }),
    initiator: null,
  };
}

/**
 * A person as v0.26.0 leaves them: their document, and a vector for every wording under the local
 * model's name. Planted so that, if the old rows were ever compared with the new model's question,
 * "Prefers window seats" would win: its old vector lies on the question's axis.
 */
async function plantedAsV0260(chat: number) {
  const me = await seedPerson(chat);
  const key = `hosted-switch-${String(chat)}`;
  await writeMemoryDocument(database, {
    key,
    content: document,
    workspaceId: me.workspaceId,
    expectedVersion: null,
  });
  await dbVectorIndex(database).put(
    wordings.map((text) => ({
      subject: key,
      key: wordingKey(text),
      model: oldModel,
      vector: Float32Array.from(
        text.includes("window") ? axis(0) : axis(width - 1)
      ),
      firstSeen: "2026-11-16",
    }))
  );
  return { me, key };
}

async function rowsByModel(key: string) {
  const rows = await database
    .select({ model: memoryVectors.model, n: count() })
    .from(memoryVectors)
    .where(eq(memoryVectors.subjectRef, key))
    .groupBy(memoryVectors.model);
  return Object.fromEntries(rows.map((row) => [row.model, row.n]));
}

const founder = { market: "us", subjectHash: "f".repeat(32) };

describe("the first turns after the switch (ruling L5)", () => {
  it.each([
    ["with the reranker off, as shipped", false],
    ["with the reranker turned on", true],
  ])(
    "embed every wording again on the first turn, lazily, and rank it; then only the question (%s)",
    async (_name, rerank) => {
      const { me, key } = await plantedAsV0260(rerank ? 84_021 : 84_001);
      const hosted = hostedVendors({ rerank });
      state.models = hosted.models;
      expect(await rowsByModel(key)).toEqual({ [oldModel]: wordings.length });

      const ask = () =>
        relevantLines({
          key,
          entries: memoryEntries(document),
          message: "where do I live",
          workspaceId: me.workspaceId,
          subject: founder,
        });
      const first = await ask();
      // Ranked on the first turn, by the new model's vectors alone: the old rows would have put
      // line 0 first.
      expect(first?.[0]).toBe(1);
      // What the first turn did: one batch of every wording (4 of them, under 32 a call), one
      // question, and one rerank only where the reranker is on.
      expect(hosted.calls).toEqual({
        documents: 1,
        texts: wordings.length,
        queries: 1,
        reranks: rerank ? 1 : 0,
      });
      // The new rows sit beside the old ones; nothing old was rewritten or removed by the switch.
      expect(await rowsByModel(key)).toEqual({
        [oldModel]: wordings.length,
        [newModel]: wordings.length,
      });

      expect((await ask())?.[0]).toBe(1);
      expect(hosted.calls).toEqual({
        documents: 1,
        texts: wordings.length,
        queries: 2,
        reranks: rerank ? 2 : 0,
      });
    }
  );

  it("never compares an old row with the new model's question, even with no new rows to read", async () => {
    const { key } = await plantedAsV0260(84_002);
    const old = await dbVectorIndex(database).rows(key, newModel);
    expect(old).toEqual([]);
  });
});

describe("forgetting after the switch takes every model's vectors (ruling L5)", () => {
  async function switched(chat: number) {
    const planted = await plantedAsV0260(chat);
    state.models = hostedVendors().models;
    await relevantLines({
      key: planted.key,
      entries: memoryEntries(document),
      message: "where do I live",
      workspaceId: planted.me.workspaceId,
      subject: founder,
    });
    expect(await rowsByModel(planted.key)).toEqual({
      [oldModel]: wordings.length,
      [newModel]: wordings.length,
    });
    return planted;
  }

  it("a line: both wordings of it go, under both models, and the other lines stay under both", async () => {
    const { me, key } = await switched(84_011);
    await forgetWhatTheyAsked({
      key,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: ["Kavya"],
      indexes: [2],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
    });
    const kavya = new Set([
      wordingKey("Kavya is my sister, she lives in Pune"),
      wordingKey("Kavya is my sister, she lives in Mysore"),
    ]);
    const left = await database
      .select({ model: memoryVectors.model, key: memoryVectors.wordingKey })
      .from(memoryVectors)
      .where(eq(memoryVectors.subjectRef, key));
    expect(left.filter((row) => kavya.has(row.key))).toEqual([]);
    expect(await rowsByModel(key)).toEqual({ [oldModel]: 2, [newModel]: 2 });
  }, 60_000);

  it("everything they told us: no row of any model is left", async () => {
    const { me, key } = await switched(84_012);
    await forgetWhatTheyAsked({
      key,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: ["window seats", "Bangalore", "Kavya"],
      indexes: [0, 1, 2],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
    });
    expect(await rowsByModel(key)).toEqual({});
  }, 60_000);

  it("the person: their document's erasure takes every model's rows with it", async () => {
    const { key } = await switched(84_013);
    await database.delete(memoryDocuments).where(eq(memoryDocuments.key, key));
    expect(await rowsByModel(key)).toEqual({});
    const [stray] = await database
      .select({ n: count() })
      .from(memoryVectors)
      .where(
        and(
          eq(memoryVectors.subjectRef, key),
          eq(memoryVectors.model, oldModel)
        )
      );
    expect(stray?.n).toBe(0);
  });
});
