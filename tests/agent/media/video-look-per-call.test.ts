/**
 * A video's close look shows up to a dozen stills (B3, decision MVQ5). Only the newest look keeps
 * them on later model calls; an older look's become one line saying to look again, and its words,
 * with the times it cited, stay.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RouteCall, RouteRuntime } from "@core/ports/llm-route/model";

const spec = llmRouteSpecSchema.parse({ model: "fake" });

function capturing() {
  const seen: RouteCall[] = [];
  const inner = {
    specificationVersion: "v3",
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: (call: RouteCall) => {
      seen.push(call);
      return Promise.resolve({
        content: [{ type: "text", text: "ok" }],
        finishReason: { unified: "stop" },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      });
    },
  };
  const runtime: RouteRuntime = {
    vendor: {
      // SAFETY: a fake vendor at the route's edge, answering with what the test says.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One fake vendor's model.
      open: () => inner as never,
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
  return { seen, model: createRouteModel(runtime) };
}

const look = (index: number, stills: number) => ({
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId: `look${String(index)}`,
      toolName: "look_at_video",
      output: {
        type: "content",
        value: [
          { type: "text", text: `{"stills":["3:4${String(index)}"]}` },
          ...Array.from({ length: stills }, (_unused, at) => ({
            type: "file",
            data: { type: "data", data: "/9j/4AAQ" },
            mediaType: "image/jpeg",
            filename: `still-${String(index)}-${String(at)}.detail-high.jpg`,
          })),
        ],
      },
    },
  ],
});

const stills = (call: RouteCall) =>
  JSON.stringify(call.prompt).match(/"type":"file"/gu)?.length ?? 0;

describe("a video's stills on later model calls (MVQ5)", () => {
  it("keeps every still of the newest look, even a dozen", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({
      prompt: [
        { role: "user", content: [{ type: "text", text: "When?" }] },
        look(1, 12),
      ],
    });
    const [call] = seen;
    if (!call) throw new Error("no call");
    expect(stills(call)).toBe(12);
  });

  it("drops an older look's stills to one line, and keeps its words", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({
      prompt: [
        { role: "user", content: [{ type: "text", text: "When?" }] },
        look(1, 6),
        { role: "user", content: [{ type: "text", text: "And the price?" }] },
        look(2, 3),
      ],
    });
    const [call] = seen;
    if (!call) throw new Error("no call");
    expect(stills(call)).toBe(3);
    const text = JSON.stringify(call.prompt);
    expect(text).toContain("Stills from an earlier look at a video");
    expect(text.match(/Stills from an earlier look/gu)).toHaveLength(1);
    expect(text).toContain("3:41");
    expect(text).toContain("still-2-0.detail-high.jpg");
    expect(text).not.toContain("still-1-0.detail-high.jpg");
  });
});
