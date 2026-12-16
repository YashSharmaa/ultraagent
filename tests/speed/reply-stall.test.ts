/**
 * BU-7 (decision EVA3, known issue SXR43): a long ask with no depth word ("explain the whole history
 * of the Roman empire") ended about 15 seconds in with "Something broke on my side and I didn't
 * finish that", after its answer had started: the reply route's whole budget (`routeDeadlines.reply`,
 * 15 s) cut a healthy stream. Now, once the first output has come on that route, an attempt ends
 * only on a stall (`stallMs`, no part for that long) or at the route's output cap, never on the
 * budget; before the first output everything is as it was, and a silent attempt still fails over.
 *
 * The real route model on a fake vendor, with the reply route's own deadlines, on fake timers so a
 * 40-second stream takes no 40 seconds. Made-up words only. No network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { routeDeadlines } from "@config/settings";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { LlmUnavailableError } from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";

/** A part in the shape a vendor adapter hands over: plain data with its type. */
type WirePart = RoutePart & Readonly<Record<string, JsonValue>>;

type Step =
  | { readonly kind: "part"; readonly part: WirePart }
  | { readonly kind: "wait"; readonly ms: number };

const part = (value: WirePart): Step => ({ kind: "part", part: value });
const wait = (ms: number): Step => ({ kind: "wait", ms });
const say = (delta: string): Step =>
  part({ type: "text-delta", id: "t", delta });
const finish = part({
  type: "finish",
  finishReason: { unified: "stop" },
  usage: { inputTokens: { total: 900 }, outputTokens: { total: 400 } },
});

/** A text part of these deltas and pauses, then the vendor's finish. */
const answer = (...steps: readonly Step[]): Step[] => [
  part({ type: "text-start", id: "t" }),
  ...steps,
  part({ type: "text-end", id: "t" }),
  finish,
];

/** A word every `everyMs`, `count` times: a healthy stream that is still writing. */
function steady(count: number, everyMs: number) {
  return Array.from({ length: count }, (_, index) => [
    wait(everyMs),
    say(`w${String(index)} `),
  ]).flat();
}

/** A vendor's stream, one part at a time, with the pauses a real one has. */
function timedStream(steps: readonly Step[], signal: AbortSignal | undefined) {
  const queue = [...steps];
  return new ReadableStream<RoutePart>({
    async pull(controller) {
      for (;;) {
        const step = queue.shift();
        if (step === undefined) {
          controller.close();
          return;
        }
        if (step.kind === "wait") {
          // oxlint-disable-next-line eslint/no-await-in-loop -- A stream's parts come one at a time.
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, step.ms);
            signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new Error("Aborted."));
            });
          });
          continue;
        }
        controller.enqueue(step.part);
        return;
      }
    },
  });
}

/** The reply route's own spec on a fake vendor, with a model behind it to fail over to. */
const replySpec = (deadlines: Readonly<Record<string, number>>) =>
  llmRouteSpecSchema.parse({
    model: "fake",
    fallbacks: ["fake-behind"],
    toolChoice: "none",
    ...deadlines,
  });

async function run(
  streams: Readonly<Record<string, readonly Step[]>>,
  deadlines: Readonly<Record<string, number>> = routeDeadlines.reply,
  caller: {
    /** How long the fake clock runs for. */
    readonly advanceMs?: number;
    /** The caller's own deadline, from the start. */
    readonly deadlineInMs?: number;
    /** When the caller aborts, from the start. */
    readonly abortAtMs?: number;
  } = {}
) {
  const abort = new AbortController();
  if (caller.abortAtMs !== undefined) {
    setTimeout(() => {
      abort.abort(new Error("The caller went."));
    }, caller.abortAtMs);
  }
  const opened: string[] = [];
  const runtime: RouteRuntime = {
    vendor: {
      open: (modelId: string) => ({
        specificationVersion: "v3",
        provider: "fake",
        modelId,
        supportedUrls: {},
        doStream: (options: { readonly abortSignal?: AbortSignal }) => {
          opened.push(modelId);
          return Promise.resolve({
            stream: timedStream(streams[modelId] ?? [], options.abortSignal),
          });
        },
        doGenerate: () => Promise.reject(new Error("This route streams.")),
      }),
      prepare: ({ call }) => ({ call, degraded: [] }),
      bindingOptions: () => ({}),
    },
    market: "us",
    route: "reply",
    spec: replySpec(deadlines),
    words: seedPrompts,
    toolsSpec: () => llmRouteSpecSchema.parse({ model: "fake" }),
    now: () => Date.now(),
    deadlineAt:
      caller.deadlineInMs === undefined
        ? undefined
        : Date.now() + caller.deadlineInMs,
    observe: () => undefined,
    account: () => undefined,
  };
  const startedAt = Date.now();
  const read = (async () => {
    try {
      const result = await createRouteModel(runtime).doStream({
        prompt: [
          { role: "user", content: [{ type: "text", text: "made up" }] },
        ],
        abortSignal: abort.signal,
      });
      const reader = result.stream.getReader();
      let said = "";
      /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "error") throw new Error("The stream broke.");
        if (value.type === "text-delta" && "delta" in value) {
          said += String(value.delta);
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return { said, endedAt: Date.now() - startedAt };
    } catch (error) {
      return {
        error: error instanceof Error ? error : new Error("Not an error."),
        endedAt: Date.now() - startedAt,
      };
    }
  })();
  await vi.advanceTimersByTimeAsync(caller.advanceMs ?? 120_000);
  return { ...(await read), opened };
}

const words = (count: number) =>
  Array.from({ length: count }, (_, index) => `w${String(index)} `).join("");

describe("a reply still writing past the route's budget (BU-7, EVA3)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("finishes a 40-second stream of steady words whole, on the one model", async () => {
    const result = await run({ fake: answer(...steady(400, 100)) });
    expect(result).toMatchObject({ said: words(400), opened: ["fake"] });
    expect(result.endedAt).toBeGreaterThanOrEqual(40_000);
  });

  it("guard: without a stall setting, the budget still cuts that stream, as it did live", async () => {
    const { stallMs: _stall, ...withoutStall } = routeDeadlines.reply;
    const result = await run(
      { fake: answer(...steady(400, 100)) },
      withoutStall
    );
    expect(result).toHaveProperty("error");
    expect(result.endedAt).toBeLessThanOrEqual(
      routeDeadlines.reply.budgetMs + 1000
    );
  });

  it("ends a stream that stalls once it has begun, a stall's length after its last word", async () => {
    const result = await run({
      fake: answer(...steady(200, 100), wait(600_000), say("never")),
      "fake-behind": answer(say("Never asked.")),
    });
    expect(result).toHaveProperty("error");
    if (!("error" in result)) return;
    expect(result.error).toBeInstanceOf(LlmUnavailableError);
    // 20 s of words, past the budget, then `stallMs` of silence, with a second's slack; the budget
    // is spent, so nothing behind it is asked, and the person gets the existing line.
    expect(result.endedAt).toBeGreaterThanOrEqual(
      20_000 + routeDeadlines.reply.stallMs
    );
    expect(result.endedAt).toBeLessThanOrEqual(
      20_000 + routeDeadlines.reply.stallMs + 1000
    );
    expect(result.opened).toEqual(["fake"]);
  });

  it("still fails a silent attempt over to the model behind at its first-output wait", async () => {
    const result = await run({
      fake: answer(wait(600_000), say("too late")),
      "fake-behind": answer(say("From the one behind.")),
    });
    expect(result).toMatchObject({
      said: "From the one behind.",
      opened: ["fake", "fake-behind"],
    });
    expect(result.endedAt).toBeGreaterThanOrEqual(
      routeDeadlines.reply.firstOutputMs
    );
  });

  it("still ends at the budget where neither model says anything", async () => {
    const result = await run({
      fake: answer(wait(600_000), say("never")),
      "fake-behind": answer(wait(600_000), say("never")),
    });
    expect(result).toHaveProperty("error");
    expect(result.endedAt).toBeLessThanOrEqual(
      routeDeadlines.reply.budgetMs + 1000
    );
  });
});

// The fixer's own open note (EVA3): once started, nothing but the stall timer and the output cap
// bounded a reply, so a vendor sending a token every 9.9 s could hold it for hours. `ceilingMs`
// (EVA8) ends a started attempt that long after its start, as a stall ends it.
describe("a started reply's ceiling (EVA8)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const { ceilingMs } = routeDeadlines.reply;
  /** Its first part at once, then one every 9 s, each just short of a stall. */
  const trickle = () => answer(say("start "), ...steady(200, 9000));

  it("ends a stream trickling one part every 9 s at the ceiling, with nothing behind asked", async () => {
    const result = await run(
      { fake: trickle(), "fake-behind": answer(say("Never asked.")) },
      routeDeadlines.reply,
      { advanceMs: 600_000 }
    );
    expect(result).toHaveProperty("error");
    if (!("error" in result)) return;
    expect(result.error).toBeInstanceOf(LlmUnavailableError);
    expect(result.endedAt).toBeGreaterThanOrEqual(ceilingMs);
    expect(result.endedAt).toBeLessThanOrEqual(ceilingMs + 1000);
    expect(result.opened).toEqual(["fake"]);
  });

  it("guard: without the ceiling, the same trickle runs past it", async () => {
    const { ceilingMs: _ceiling, ...withoutCeiling } = routeDeadlines.reply;
    const result = await run(
      { fake: answer(say("start "), ...steady(20, 9000)) },
      withoutCeiling,
      { advanceMs: 600_000 }
    );
    expect(result).toMatchObject({
      said: `start ${words(20)}`,
      opened: ["fake"],
    });
    expect(result.endedAt).toBeGreaterThan(ceilingMs + 1000);
  });

  it("finishes a healthy 40-second stream whole, and a whole reply at 20 parts a second", async () => {
    const short = await run({ fake: answer(...steady(400, 100)) });
    expect(short).toMatchObject({ said: words(400), opened: ["fake"] });
    // The setting's own arithmetic: 2,500 parts at 20 a second, after an 8 s first output.
    const long = await run(
      { fake: answer(wait(7000), say("start "), ...steady(2500, 50)) },
      routeDeadlines.reply,
      { advanceMs: 300_000 }
    );
    expect(long).toMatchObject({
      said: `start ${words(2500)}`,
      opened: ["fake"],
    });
    expect(long.endedAt).toBeGreaterThanOrEqual(132_000);
    expect(long.endedAt).toBeLessThan(ceilingMs);
  });

  it("ends at the caller's own deadline where that comes sooner", async () => {
    const result = await run({ fake: trickle() }, routeDeadlines.reply, {
      advanceMs: 600_000,
      deadlineInMs: 40_000,
    });
    expect(result).toHaveProperty("error");
    expect(result.endedAt).toBeGreaterThanOrEqual(40_000);
    expect(result.endedAt).toBeLessThanOrEqual(41_000);
  });

  it("ends at the caller's own abort where that comes sooner", async () => {
    const result = await run({ fake: trickle() }, routeDeadlines.reply, {
      advanceMs: 600_000,
      abortAtMs: 30_000,
    });
    expect(result).toHaveProperty("error");
    expect(result.endedAt).toBeGreaterThanOrEqual(30_000);
    expect(result.endedAt).toBeLessThanOrEqual(31_000);
  });

  it("is on the slow reply route too", () => {
    expect(routeDeadlines.slowReply.ceilingMs).toBe(ceilingMs);
  });
});
