/**
 * Change 4(a) of the beta-one handover (fix-list F14, the p90's routing tail; decision BOB10): a
 * held chat reply that writes the work sentinel hands over to tools once its held text holds the
 * sentinel, instead of reading on to its finish. On a live bot 3 of 11 chat turns paid a
 * whole thrown-away attempt before the re-run, and the thrown-away attempts wrote up to 121 output
 * tokens (session reads, A10), all of it waited for today.
 *
 * Behind `handOverAtSentinel` on the route's request, which the agent sets from the market's
 * `chatSentinelHandOver` switch (off in the file, on at `internal` since EON1). With it off, the
 * route behaves exactly as before. With it on, the person gets the same re-run's words, sooner; the
 * thrown-away attempt is still read to its end, out of the way, so its usage reaches the ledger
 * exactly as it does today (attempt `sentinel`, `finished`, the vendor's own token counts).
 *
 * The real route model on a fake vendor. Made-up words only. No network.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { CallUsage } from "@core/ports/common";
import type { ModelObservation } from "@core/ports/llm";
import { workSentinel } from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";

/** A part in the shape a vendor adapter hands over: plain data with its type. */
type WirePart = RoutePart & Readonly<Record<string, JsonValue>>;

type Step =
  | { readonly kind: "part"; readonly part: WirePart }
  | { readonly kind: "wait"; readonly ms: number }
  | { readonly kind: "fail" };

const part = (value: WirePart): Step => ({ kind: "part", part: value });
const wait = (ms: number): Step => ({ kind: "wait", ms });

const finish = (output: number): Step =>
  part({
    type: "finish",
    finishReason: { unified: "stop" },
    usage: { inputTokens: { total: 900 }, outputTokens: { total: output } },
  });

/** A text delta, as a vendor streams one. */
const say = (delta: string): Step =>
  part({ type: "text-delta", id: "t", delta });

/** A text part of these deltas and pauses. */
const words = (...steps: readonly Step[]): Step[] => [
  part({ type: "text-start", id: "t" }),
  ...steps,
  part({ type: "text-end", id: "t" }),
];

/** A vendor's stream, one part at a time, with the pauses a real one has, and when each went. */
function timedStream(steps: readonly Step[], sentAt: Map<string, number>) {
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
          await new Promise((resolve) => {
            setTimeout(resolve, step.ms);
          });
          continue;
        }
        if (step.kind === "fail") {
          controller.error(new Error("The connection was reset."));
          return;
        }
        if (step.part.type === "finish")
          sentAt.set("finish", performance.now());
        controller.enqueue(step.part);
        return;
      }
    },
  });
}

/** The sentinel written first, then more words for a while before the vendor's finish. */
const sentinelThenMore = [
  ...words(
    say(workSentinel),
    wait(20),
    say(" and a few"),
    wait(150),
    say(" more words"),
    wait(150)
  ),
  finish(98),
];
const rerunWords = "Checking the calendar now.";
const rerun = [...words(say(rerunWords)), finish(12)];

async function run(
  streams: readonly (readonly Step[])[],
  handOverAtSentinel: boolean | undefined
) {
  const queue = [...streams];
  const opened: { at: number; sentAt: Map<string, number> }[] = [];
  const observed: { readonly type: string; readonly at: number }[] = [];
  const ledger: CallUsage[] = [];
  const runtime: RouteRuntime = {
    vendor: {
      open: () => ({
        specificationVersion: "v3",
        provider: "fake",
        modelId: "fake",
        supportedUrls: {},
        doStream: () => {
          const sentAt = new Map<string, number>();
          opened.push({ at: performance.now(), sentAt });
          return Promise.resolve({
            stream: timedStream(queue.shift() ?? [], sentAt),
          });
        },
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
    account: (usage) => {
      ledger.push(usage);
    },
    handOverAtSentinel,
  };
  const model = createRouteModel(runtime);
  const result = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "made up" }] }],
  });
  const reader = result.stream.getReader();
  let said = "";
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.type === "text-delta" && "delta" in value) {
      said += String(value.delta);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { opened, observed, ledger, said };
}

/** The ledger, once every attempt has ended on it (the thrown-away one ends out of the way). */
async function settledLedger(ledger: readonly CallUsage[], rows: number) {
  for (let waited = 0; ledger.length < rows && waited < 2000; waited += 10) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Polling for a row written out of the way.
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  return ledger.map((row) => ({
    attempt: row.attempt,
    state: row.state,
    sentinel: row.sentinel,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    reason: row.reason,
  }));
}

const asToday = [
  {
    attempt: "sentinel",
    state: "finished",
    sentinel: "work",
    inputTokens: 900,
    outputTokens: 98,
    reason: undefined,
  },
  {
    attempt: "rerun",
    state: "finished",
    sentinel: undefined,
    inputTokens: 900,
    outputTokens: 12,
    reason: undefined,
  },
];

describe("a held chat reply that writes the work sentinel (change 4a)", () => {
  it("guard: with the hand-over off, the re-run is asked only after the thrown-away attempt finished, as today", async () => {
    const { opened, ledger, said } = await run(
      [sentinelThenMore, rerun],
      undefined
    );
    expect(said).toBe(rerunWords);
    expect(opened).toHaveLength(2);
    expect(opened[1]?.at ?? 0).toBeGreaterThanOrEqual(
      opened[0]?.sentAt.get("finish") ?? Number.POSITIVE_INFINITY
    );
    expect(await settledLedger(ledger, 2)).toEqual(asToday);
  });

  it("with the hand-over on, the re-run is asked once the sentinel is held, before the thrown-away attempt finishes", async () => {
    const { opened, ledger, said } = await run([sentinelThenMore, rerun], true);
    // The same words reach the framework, and only the re-run's.
    expect(said).toBe(rerunWords);
    expect(opened).toHaveLength(2);
    // Its usage is still on the ledger, exactly as today, read to its end out of the way.
    expect(await settledLedger(ledger, 2)).toEqual(
      expect.arrayContaining(asToday)
    );
    expect(ledger).toHaveLength(2);
    // And about 300 ms of the thrown-away attempt's writing was no longer waited for.
    const vendorFinished = opened[0]?.sentAt.get("finish");
    expect(vendorFinished).toBeDefined();
    expect(vendorFinished ?? 0).toBeGreaterThan((opened[1]?.at ?? 0) + 200);
  });

  it("with the hand-over on, the turn's marks keep their order: the first call ends before the re-run is asked", async () => {
    const { observed } = await run([sentinelThenMore, rerun], true);
    const requests = observed.filter(({ type }) => type === "request");
    const finishes = observed.filter(({ type }) => type === "finished");
    expect(requests).toHaveLength(2);
    expect(finishes).toHaveLength(2);
    expect(requests[1]?.at ?? 0).toBeGreaterThanOrEqual(finishes[0]?.at ?? 0);
    expect(
      observed.filter(({ type }) => type === "rerun_with_tools")
    ).toHaveLength(1);
  });

  it("with the hand-over on, a thrown-away attempt that breaks after the hand-over is on the ledger as abandoned, and the re-run's words still arrive", async () => {
    const { ledger, said } = await run(
      [
        [
          ...words(say(workSentinel), wait(20), say(" and more")),
          { kind: "fail" },
        ],
        rerun,
      ],
      true
    );
    expect(said).toBe(rerunWords);
    const rows = await settledLedger(ledger, 2);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ attempt: "first", state: "abandoned" }),
        expect.objectContaining({ attempt: "rerun", state: "finished" }),
      ])
    );
  });

  it("guard: a held reply with no sentinel is read to its end and goes out whole, with the hand-over on", async () => {
    const plain = "Yes, 3pm works.";
    const { opened, said } = await run(
      [[...words(say("Yes, 3pm "), wait(20), say("works.")), finish(5)]],
      true
    );
    expect(opened).toHaveLength(1);
    expect(said).toBe(plain);
  });

  it("guard: a held reply that claims it kept something still re-runs only once whole, with the hand-over on (the sentinel alone hands over early)", async () => {
    const kept = [
      ...words(
        say("Noted, I'll remember "),
        wait(100),
        say("Sam prefers mornings.")
      ),
      finish(9),
    ];
    const { opened } = await run([kept, rerun], true);
    expect(opened).toHaveLength(2);
    expect(opened[1]?.at ?? 0).toBeGreaterThanOrEqual(
      opened[0]?.sentAt.get("finish") ?? Number.POSITIVE_INFINITY
    );
  });
});
