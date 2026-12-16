/**
 * HEDGE's $0 proof (routing-latency R6, orchestration area 7, browser-agent item 2; decision SS3),
 * on the shipped routes: `reply` and `coordinator` hedge at 2.5 s, `deep` and `browserWorker` at
 * 3.5 s, through the real OpenAI adapter and the real route model, against a vendor that withholds
 * its headers on seeded calls, as F7's forced hang did. Every injected hang must cost at most the
 * hedge delay plus 1 s; extra calls stay within the injected share plus 1 point; a tool call never
 * reaches the framework twice; and the copy is metered as `hedge`, with how it ended.
 */
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { openaiRoutes } from "@config/models";
import type { LlmRoute } from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps, CallUsage } from "@core/ports/common";
import { openaiDefinition } from "@adapters/llm/openai/definition";
import { createOpenaiPort } from "@adapters/llm/openai/port";
import type {
  ModelCallOptions,
  ResponsesModel,
  StreamPart,
} from "@adapters/llm/openai/runtime-model";
import { textStreamEvents, toolStreamEvents } from "@tests/helpers/fake-openai";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

/** What one call is, by its index: answered at once, or one of three kinds of trouble. */
type Case = "healthy" | "hang" | "late" | "race";

/**
 * - hang: the first try gets no headers at all, and the copy answers at once (F7's hang).
 * - late: the first try's headers come 300 ms after the copy went, and the copy hangs, so the first
 *   try wins and the copy is stopped.
 * - race: both answer, the copy first, so the first try is stopped mid-way: the case where a tool
 *   could run twice if the loser's stream ever reached anyone.
 */
const lateByMs = 300;
const raceByMs = 150;

interface Seen {
  readonly route: string;
  readonly index: number;
  readonly order: number;
}

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const routes = ["reply", "coordinator", "deep", "browserWorker"] as const;
type HedgedRoute = (typeof routes)[number];
const callsPerRoute = 40;

function isHedgedRoute(route: string): route is HedgedRoute {
  return routes.some((each) => each === route);
}

/** A seeded schedule: on each route, 3 hangs, 1 late answer and 1 race among 40 calls. */
function scheduleFor(route: (typeof routes)[number]) {
  const random = seeded(20_261_112 + routes.indexOf(route));
  const indices = Array.from({ length: callsPerRoute }, (_, index) => index);
  for (let at = indices.length - 1; at > 0; at -= 1) {
    const swap = Math.floor(random() * (at + 1));
    [indices[at], indices[swap]] = [indices[swap] ?? 0, indices[at] ?? 0];
  }
  const cases = new Map<number, Case>();
  for (const [order, index] of indices.slice(0, 5).entries()) {
    cases.set(index, order < 3 ? "hang" : order === 3 ? "late" : "race");
  }
  return (index: number): Case => cases.get(index) ?? "healthy";
}

const hedgeMs = (route: HedgedRoute) => {
  const delay = openaiRoutes[route].hedgeAfterMs;
  if (delay === undefined) throw new Error(`${route} has no hedge.`);
  return delay;
};

let server: Server;
let origin = "";
const open = new Set<ServerResponse>();
const seen: Seen[] = [];
const toolRoutes: ReadonlySet<string> = new Set([
  "coordinator",
  "deep",
  "browserWorker",
]);

function answer(response: ServerResponse, route: string, model: string) {
  const events = toolRoutes.has(route)
    ? toolStreamEvents(model, "lookup", "{}")
    : textStreamEvents(model, "an answer");
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

beforeAll(async () => {
  const schedules = new Map(routes.map((route) => [route, scheduleFor(route)]));
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const model = z
        .object({ model: z.string() })
        .catch({ model: "unknown" })
        .parse(JSON.parse(raw)).model;
      const marker = /hedge-case-(\w+)-(\d+)/u.exec(raw);
      const route = marker?.[1] ?? "";
      const index = Number(marker?.[2] ?? "-1");
      const order = seen.filter(
        (one) => one.route === route && one.index === index
      ).length;
      seen.push({ route, index, order });
      if (!isHedgedRoute(route)) {
        response.writeHead(400);
        response.end();
        return;
      }
      const which = schedules.get(route)?.(index) ?? "healthy";
      const first = order === 0;
      const delay = hedgeMs(route);
      open.add(response);
      if (which === "healthy" || (which === "hang" && !first)) {
        answer(response, route, model);
        return;
      }
      if (which === "hang" || (which === "late" && !first)) return;
      // A first try that is slow to start, but answers.
      const after = which === "late" ? delay + lateByMs : delay + raceByMs;
      if (!first) {
        answer(response, route, model);
        return;
      }
      setTimeout(() => {
        if (!response.destroyed) answer(response, route, model);
      }, after);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  origin = `http://127.0.0.1:${String(port)}`;
});

afterAll(async () => {
  for (const response of open) response.destroy();
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
});

function portFor() {
  const deps: AdapterDeps = {
    env: { OPENAI_API_KEY: "test-key" },
    fetch: (input, init) => {
      const original = new URL(input instanceof Request ? input.url : input);
      return fetch(`${origin}${original.pathname}${original.search}`, init);
    },
    now: Date.now,
    routeFor: (route: LlmRoute) => openaiRoutes[route],
  };
  return createOpenaiPort(handling, deps);
}

const lookupTool: NonNullable<ModelCallOptions["tools"]>[number] = {
  type: "function",
  name: "lookup",
  description: "Look something up.",
  inputSchema: { type: "object", properties: {} },
};

async function oneCall(
  route: (typeof routes)[number],
  index: number,
  accounts: CallUsage[]
) {
  const binding = await portFor().runtimeModel(
    { route },
    {
      market: "us",
      signal: new AbortController().signal,
      account: (usage) => {
        accounts.push(usage);
      },
    }
  );
  // SAFETY: This test holds the adapter's own port, whose handle is this adapter's model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
  const model = binding.model as ResponsesModel;
  const started = Date.now();
  const { stream } = await model.doStream({
    prompt: [
      { role: "system", content: "Be brief." },
      {
        role: "user",
        content: [
          { type: "text", text: `hedge-case-${route}-${String(index)}` },
        ],
      },
    ],
    tools: [lookupTool],
    toolChoice: { type: "auto" },
  });
  const parts: StreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return { parts, elapsedMs: Date.now() - started };
}

describe("a hedge on every route but the shared one", () => {
  it("is set at the healthy first-byte p99 on chat and F7's safe value where workers think, and never on memory", () => {
    expect(openaiRoutes.reply.hedgeAfterMs).toBe(2500);
    expect(openaiRoutes.coordinator.hedgeAfterMs).toBe(2500);
    expect(openaiRoutes.deep.hedgeAfterMs).toBe(3500);
    expect(openaiRoutes.browserWorker.hedgeAfterMs).toBe(3500);
    expect(openaiRoutes.browserWorker.fallbacks).toEqual(["gpt-6.2-sol"]);
    // Eight other callers share `memory`: background jobs and the trap line (routing review 2B).
    expect(openaiRoutes.memory.hedgeAfterMs).toBeUndefined();
  });

  it("costs each injected hang at most its delay plus 1 s, adds no calls beyond the trouble, and runs no tool twice", async () => {
    const accounts = new Map<string, CallUsage[]>(
      routes.map((route) => [route, []])
    );
    // One route at a time, its calls at once: more connections than this machine's listen backlog
    // (128) would be refused at the socket, which is the harness's limit and not the vendor's.
    const results = [];
    for (const route of routes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One route's calls at a time, on purpose.
      const done = await Promise.all(
        Array.from({ length: callsPerRoute }, async (_, index) => ({
          route,
          index,
          case: scheduleFor(route)(index),
          ...(await oneCall(route, index, accounts.get(route) ?? [])),
        }))
      );
      results.push(...done);
    }
    // Let the stopped copies report before the ledger is read.
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    for (const route of routes) {
      const mine = results.filter((result) => result.route === route);
      const delay = hedgeMs(route);
      const hung = mine.filter(
        (result) => result.case === "hang" || result.case === "race"
      );
      const healthy = mine.filter((result) => result.case === "healthy");
      expect(hung).toHaveLength(4);
      expect(hung.filter((result) => result.elapsedMs > delay + 1000)).toEqual(
        []
      );
      expect(healthy.filter((result) => result.elapsedMs >= delay)).toEqual([]);
      // One answer reached the caller: one tool call on a tools route, words on `reply`.
      expect(
        mine.map(
          (result) =>
            result.parts.filter((part) => part.type === "tool-call").length
        )
      ).toEqual(mine.map(() => (toolRoutes.has(route) ? 1 : 0)));
      const requests = seen.filter((one) => one.route === route).length;
      const injected = mine.filter(
        (result) => result.case !== "healthy"
      ).length;
      const extraShare = (requests - mine.length) / mine.length;
      expect(extraShare).toBeLessThanOrEqual(injected / mine.length + 0.01);
      // The ledger can tell a hedge from a retry, and says how each copy ended.
      const ledger = accounts.get(route) ?? [];
      const copies = ledger.filter((usage) => usage.attempt === "hedge");
      expect(copies).toHaveLength(injected);
      expect(ledger.some((usage) => usage.attempt === "retry")).toBe(false);
      const outcomes = copies
        .map((usage) => usage.hedge ?? "none")
        .toSorted((left, right) => left.localeCompare(right));
      expect(outcomes).toEqual(["lost", "won", "won", "won", "won"]);
      // Every try that had headers says when, which each route's delay is re-set from.
      const timed = ledger.filter(
        (usage) => usage.responseStartAt !== undefined
      );
      expect(timed.length).toBeGreaterThanOrEqual(mine.length);
    }
  }, 60_000);
});
