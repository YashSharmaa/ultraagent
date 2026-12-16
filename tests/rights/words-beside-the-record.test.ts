/**
 * What a model writes in the same response as a tool that answers from the record. Written in one
 * breath with the call, it would reach a person before the tool had even run, so it has to be
 * gone before the framework sees it. The same thing on a real server is in the e2e.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";
import { recordToolNames } from "@core/rights/record-tools";

const spec = llmRouteSpecSchema.parse({ model: "fake" });

const finish = {
  type: "finish",
  finishReason: { unified: "tool-calls" },
  usage: {
    inputTokens: { total: 1 },
    outputTokens: { total: 1 },
  },
};

const words = (text: string) => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
];

const toolCall = (toolName: string) => [
  { type: "tool-input-start", id: "c", toolName },
  { type: "tool-input-end", id: "c" },
  { type: "tool-call", toolCallId: "c", toolName, input: "{}" },
];

function streamOf(parts: readonly object[]) {
  return new ReadableStream<RoutePart>({
    start(controller) {
      for (const part of parts) {
        // SAFETY: each is a part in the shape a vendor adapter hands over.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Fixtures in the wire's shape.
        controller.enqueue(part as RoutePart);
      }
      controller.close();
    },
  });
}

function runtimeFor(model: {
  readonly stream?: readonly object[];
  readonly generated?: readonly object[];
}): RouteRuntime {
  const inner = {
    specificationVersion: "v3",
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doStream: () => Promise.resolve({ stream: streamOf(model.stream ?? []) }),
    doGenerate: () =>
      Promise.resolve({
        content: model.generated ?? [],
        finishReason: { unified: "stop" },
        usage: finish.usage,
      }),
  };
  // SAFETY: a fake vendor at the route's edge, answering with what the test says.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One fake vendor's model.
  const open = () => inner as never;
  return {
    vendor: {
      open,
      prepare: ({ call }) => ({ call, degraded: [] }),
      bindingOptions: () => ({}),
    },
    market: "us",
    spec,
    // The registry's words for the route's own notes (registry batch 6, PRG190).
    words: seedPrompts,
    toolsSpec: () => spec,
    now: Date.now,
  };
}

async function read(stream: ReadableStream<RoutePart>) {
  const parts: RoutePart[] = [];
  const reader = stream.getReader();
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

const offered = (name: string) => ({
  prompt: [],
  tools: [{ type: "function", name }],
});

const types = (parts: readonly RoutePart[]) => parts.map(({ type }) => type);

const claim = "I bought you flowers and paid your rent.";

describe("a streamed response", () => {
  it.each(recordToolNames)(
    "that calls %s says nothing else, and the call still goes through",
    async (tool) => {
      const model = createRouteModel(
        runtimeFor({ stream: [...words(claim), ...toolCall(tool), finish] })
      );
      const { stream } = await model.doStream(offered(tool));
      const parts = await read(stream);
      expect(JSON.stringify(parts)).not.toContain("flowers");
      expect(types(parts)).toEqual(
        expect.arrayContaining(["tool-input-start", "tool-call", "finish"])
      );
      expect(types(parts).filter((type) => type.startsWith("text"))).toEqual(
        []
      );
    }
  );

  it("loses its words wherever in the response they are, and whatever else it calls", async () => {
    const model = createRouteModel(
      runtimeFor({
        stream: [
          ...toolCall("web_search"),
          ...words(claim),
          ...toolCall("what_did_you_do"),
          finish,
        ],
      })
    );
    const { stream } = await model.doStream(offered("what_did_you_do"));
    const parts = await read(stream);
    expect(JSON.stringify(parts)).not.toContain("flowers");
    expect(parts.filter(({ type }) => type === "tool-call")).toHaveLength(2);
  });

  it("keeps its words, in order, when it calls something else", async () => {
    const model = createRouteModel(
      runtimeFor({
        stream: [...words("Let me check."), ...toolCall("web_search"), finish],
      })
    );
    const { stream } = await model.doStream(offered("what_did_you_do"));
    const parts = await read(stream);
    expect(JSON.stringify(parts)).toContain("Let me check.");
    expect(types(parts)).toEqual([
      "text-start",
      "text-delta",
      "text-end",
      "tool-input-start",
      "tool-input-end",
      "tool-call",
      "finish",
    ]);
  });

  it("keeps a plain answer whole, when it calls nothing", async () => {
    const model = createRouteModel(
      runtimeFor({ stream: [...words("The weather is fine."), finish] })
    );
    const { stream } = await model.doStream(offered("what_did_you_do"));
    expect(JSON.stringify(await read(stream))).toContain("weather is fine");
  });

  it("is not held at all where no such tool is on offer, which is a worker and a web chat", async () => {
    const parts = [...words("hello"), finish];
    const model = createRouteModel(runtimeFor({ stream: parts }));
    const { stream } = await model.doStream(offered("web_search"));
    const reader = stream.getReader();
    const first = await reader.read();
    expect(first.value?.type).toBe("text-start");
    await reader.cancel();
  });
});

describe("a response that did not stream", () => {
  it("loses its words too when it calls one", async () => {
    const model = createRouteModel(
      runtimeFor({
        generated: [
          { type: "text", text: claim },
          {
            type: "tool-call",
            toolCallId: "c",
            toolName: "what_did_you_do",
            input: "{}",
          },
        ],
      })
    );
    const { content } = await model.doGenerate(offered("what_did_you_do"));
    expect(JSON.stringify(content)).not.toContain("flowers");
    expect(types(content)).toEqual(["tool-call"]);
  });

  it("keeps them otherwise", async () => {
    const model = createRouteModel(
      runtimeFor({ generated: [{ type: "text", text: "All well." }] })
    );
    const { content } = await model.doGenerate(offered("what_did_you_do"));
    expect(JSON.stringify(content)).toContain("All well.");
  });
});
