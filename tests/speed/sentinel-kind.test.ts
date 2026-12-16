/**
 * SP-T (decision SPB3): a chat turn that re-ran with tools says which kind of hand-over set it off,
 * as a closed code on the `rerun_with_tools` observation: the work sentinel (`work`), a tools-off
 * reply that says it kept something (`kept`), or one that says it cannot make, send or do something
 * where the re-run has tools (`cannot`). The real route model on a fake vendor, streamed and not.
 * Made-up words only. No network.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { ModelObservation } from "@core/ports/llm";
import { workSentinel } from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";

type WirePart = RoutePart & Readonly<Record<string, JsonValue>>;

const finish = (output: number): WirePart => ({
  type: "finish",
  finishReason: { unified: "stop" },
  usage: { inputTokens: { total: 900 }, outputTokens: { total: output } },
});

/** A whole reply as a vendor streams it. */
function streamOf(text: string) {
  const parts: WirePart[] = [
    { type: "text-start", id: "t" },
    { type: "text-delta", id: "t", delta: text },
    { type: "text-end", id: "t" },
    finish(9),
  ];
  return new ReadableStream<RoutePart>({
    start(controller) {
      for (const one of parts) controller.enqueue(one);
      controller.close();
    },
  });
}

const rerunWords = "Checking now.";

function runtimeFor(
  replies: readonly string[],
  observed: ModelObservation[]
): RouteRuntime {
  const queue = [...replies];
  return {
    vendor: {
      open: () => ({
        specificationVersion: "v3",
        provider: "fake",
        modelId: "fake",
        supportedUrls: {},
        doStream: () =>
          Promise.resolve({ stream: streamOf(queue.shift() ?? rerunWords) }),
        doGenerate: () =>
          Promise.resolve({
            content: [{ type: "text", text: queue.shift() ?? rerunWords }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 900 },
              outputTokens: { total: 9 },
            },
            warnings: [],
          }),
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
      observed.push(observation);
    },
    account: () => undefined,
  };
}

const prompt = [
  {
    role: "user" as const,
    content: [{ type: "text" as const, text: "made up" }],
  },
];

async function streamed(first: string) {
  const observed: ModelObservation[] = [];
  const model = createRouteModel(runtimeFor([first, rerunWords], observed));
  const result = await model.doStream({ prompt });
  const reader = result.stream.getReader();
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return observed;
}

async function generated(first: string) {
  const observed: ModelObservation[] = [];
  const model = createRouteModel(runtimeFor([first, rerunWords], observed));
  await model.doGenerate({ prompt });
  return observed;
}

const kindsOf = (observed: readonly ModelObservation[]) =>
  observed.flatMap((observation) =>
    observation.type === "rerun_with_tools" ? [observation.sentinel] : []
  );

describe("why a chat turn re-ran with tools (SP-T)", () => {
  it("the work sentinel is work", async () => {
    expect(kindsOf(await streamed(workSentinel))).toEqual(["work"]);
    expect(kindsOf(await generated(workSentinel))).toEqual(["work"]);
  });

  it("a tools-off reply that says it kept something is kept", async () => {
    expect(
      kindsOf(await streamed("Noted, I'll remember Sam prefers mornings."))
    ).toEqual(["kept"]);
  });

  it("a tools-off reply that says it cannot send something is cannot", async () => {
    expect(
      kindsOf(await streamed("I can't send a GIF directly from here, sorry."))
    ).toEqual(["cannot"]);
    expect(
      kindsOf(await generated("I can't send a GIF directly from here, sorry."))
    ).toEqual(["cannot"]);
  });

  it("guard: a plain reply re-runs nothing and names nothing", async () => {
    expect(kindsOf(await streamed("Yes, 3pm works."))).toEqual([]);
  });
});
