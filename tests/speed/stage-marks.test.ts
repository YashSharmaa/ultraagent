/**
 * What a turn's row can say about its own model calls (fix-list F14's diagnosis; decision BOB5).
 *
 * A reading by hand of a live bot (2026-11-19) put the chat route's p90 in `turn_start`
 * (9.5 s) and `request_build` (1.2 s), spans the speed lane never showed. Both are built from marks
 * that recur on a turn with more than one model call: the framework's `model.started` comes once a
 * step (`eve_model_started`), and the route reports `request`, `first_text` and `finished` once an
 * attempt, a held reply's re-run with tools included (`model_request`, `model_first_text`,
 * `model_finished`). `recordStage` writes each with the later write winning (`recordTurnProgress`,
 * `stages`), so on a turn that re-ran or called a tool:
 *
 * - `eve_turn_started` to `eve_model_started` holds the whole first step and the tool, not the
 *   turn's start;
 * - `eve_model_started` to `model_request` holds the first, thrown-away attempt.
 *
 * So the readings' tail is the re-run and tool turns (3 of 11 chat turns carried
 * `rerun_with_tools`), not a slow start. The first two cases below show today's behaviour and pass;
 * the third is what phase B must add, so a reader can split a turn's time by call, and fails today.
 *
 * Real SQL on PGlite, the real `recordStage` and the real route model on a fake vendor. Made up.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { ModelObservation } from "@core/ports/llm";
import { workSentinel } from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
} from "@db/services/messaging";
import { applyTreeSchema } from "@tests/helpers/living-world";

/**
 * Set once BOB5's first-write marks were built (`recordStage` in `agent/lib/messaging/trace.ts`,
 * and the four `first_*` names in `core/telemetry/labels.ts`; phase B1, 2026-11-19). The cold
 * verifier sets it back on a tree without them and watches the "fails today" case fail.
 */
const firstWriteMarksBuilt = true;

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));

const { recordStage } = await import("@agent/lib/messaging/trace");

vi.setConfig({ testTimeout: 30_000 });

const client = new PGlite();
const database = drizzle(client);
let turns = 0;

async function aTurn() {
  turns += 1;
  const externalId = `marks-${String(turns)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  const turnKey = `turn-marks-${String(turns)}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "us",
    stages: { webhook: 1000 },
    tags: {},
  });
  return turnKey;
}

/** The row's stages once the fire-and-forget writes have landed. */
async function stagesOnceWritten(turnKey: string, stage: string, at: number) {
  await vi.waitFor(async () => {
    const row = await readConversationTurn(database, turnKey);
    expect(row?.stages[stage]).toBe(at);
  });
  return (await readConversationTurn(database, turnKey))?.stages ?? {};
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
});

afterAll(async () => {
  await client.close();
});

const finish = {
  type: "finish",
  finishReason: { unified: "stop" },
  usage: {
    inputTokens: { total: 900 },
    outputTokens: { total: 20 },
  },
};
const words = (text: string) => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
];

function streamOf(parts: readonly object[], waitMs: number) {
  return new ReadableStream<RoutePart>({
    async start(controller) {
      await new Promise((resolve) => {
        setTimeout(resolve, waitMs);
      });
      for (const part of parts) {
        // SAFETY: each is a part in the shape a vendor adapter hands over.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Fixtures in the wire's shape.
        controller.enqueue(part as RoutePart);
      }
      controller.close();
    },
  });
}

describe("the marks of a turn with more than one model call, today", () => {
  it("a held chat reply that hands over to tools reports a second request after its first finished", async () => {
    const streams = [
      [...words(workSentinel), finish],
      [...words("Checking the calendar now."), finish],
    ];
    const observed: { readonly type: string; readonly at: number }[] = [];
    const runtime: RouteRuntime = {
      vendor: {
        open: () => ({
          specificationVersion: "v3",
          provider: "fake",
          modelId: "fake",
          supportedUrls: {},
          doStream: () =>
            Promise.resolve({ stream: streamOf(streams.shift() ?? [], 40) }),
          doGenerate: () => Promise.reject(new Error("This route streams.")),
        }),
        prepare: ({ call }) => ({ call, degraded: [] }),
        bindingOptions: () => ({}),
      },
      market: "us",
      route: "reply",
      spec: llmRouteSpecSchema.parse({ model: "fake", toolChoice: "none" }),
      // The registry's words for the route's own notes (registry batch 6, PRG190).
      words: seedPrompts,
      toolsSpec: () => llmRouteSpecSchema.parse({ model: "fake" }),
      now: () => performance.now(),
      observe: (observation: ModelObservation) => {
        observed.push({ type: observation.type, at: observation.at });
      },
    };
    const opened = await createRouteModel(runtime).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "made up" }] }],
    });
    const reader = opened.stream.getReader();
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const requests = observed.filter(({ type }) => type === "request");
    const finishes = observed.filter(({ type }) => type === "finished");
    expect(requests).toHaveLength(2);
    expect(finishes).toHaveLength(2);
    // The second request comes after the first attempt's whole held reply: that time sits inside
    // `eve_model_started` to `model_request` once the later write wins.
    expect(requests[1]?.at ?? 0).toBeGreaterThanOrEqual(finishes[0]?.at ?? 0);
  });

  it("a mark written twice keeps the later time on the row", async () => {
    const turnKey = await aTurn();
    recordStage(turnKey, "eve_model_started", 2000);
    await stagesOnceWritten(turnKey, "eve_model_started", 2000);
    recordStage(turnKey, "eve_model_started", 7000);
    const stages = await stagesOnceWritten(turnKey, "eve_model_started", 7000);
    expect(stages.eve_model_started).toBe(7000);
  });
});

describe("what phase B must add so a reader can split a turn's time by call", () => {
  it.skipIf(!firstWriteMarksBuilt)(
    "fails today: the row keeps when the turn's first model step started and its first call was asked, beside the last",
    async () => {
      const turnKey = await aTurn();
      // A chat turn: the held reply, then the re-run with tools, then a second step after a tool.
      recordStage(turnKey, "eve_turn_started", 1500);
      recordStage(turnKey, "eve_model_started", 1520);
      recordStage(turnKey, "model_request", 1530);
      recordStage(turnKey, "model_first_text", 3200);
      recordStage(turnKey, "model_finished", 3900);
      await stagesOnceWritten(turnKey, "model_finished", 3900);
      recordStage(turnKey, "model_request", 3910);
      recordStage(turnKey, "eve_model_started", 6400);
      recordStage(turnKey, "model_request", 6410);
      recordStage(turnKey, "model_first_text", 8000);
      recordStage(turnKey, "model_finished", 8600);
      const stages = await stagesOnceWritten(turnKey, "model_finished", 8600);
      // The later writes keep their meaning, so every reader of today's names reads as before.
      expect(stages.eve_model_started).toBe(6400);
      expect(stages.model_request).toBe(6410);
      // And the first call's own marks are there too, so its start, its first token and the time
      // the re-run and the tool took can be read apart.
      expect({
        eve_model_started: stages.first_eve_model_started,
        model_request: stages.first_model_request,
        model_first_text: stages.first_model_first_text,
        model_finished: stages.first_model_finished,
      }).toEqual({
        eve_model_started: 1520,
        model_request: 1530,
        model_first_text: 3200,
        model_finished: 3900,
      });
    }
  );
});
