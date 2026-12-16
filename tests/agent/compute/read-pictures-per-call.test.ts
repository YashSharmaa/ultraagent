/**
 * A code agent looks at what it draws with `read_file`, and every picture it looked at would ride
 * on every later model call (FL21). Only the newest few go; an older one becomes a line with its
 * path, which the agent can open again. Pictures from any other tool are left as they were.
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

const picture = (toolName: string, index: number) => ({
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId: `c${String(index)}`,
      toolName,
      output: {
        type: "content",
        value: [
          {
            type: "text",
            text: `Image /workspace/out/chart-${String(index)}.png (image/png, 10 bytes).`,
          },
          {
            type: "file-data",
            data: "iVBORw0KGgo=",
            mediaType: "image/png",
            filename: `chart-${String(index)}.png`,
          },
        ],
      },
    },
  ],
});

const pictures = (call: RouteCall) =>
  JSON.stringify(call.prompt).match(/"file-data"/gu)?.length ?? 0;

describe("pictures a code agent read, on each model call", () => {
  it("keeps the newest four and names the older ones by path", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({
      prompt: [
        { role: "user", content: [{ type: "text", text: "Draw it." }] },
        ...Array.from({ length: 6 }, (_unused, index) =>
          picture("read_file", index)
        ),
      ],
    });
    const [call] = seen;
    if (!call) throw new Error("no call");
    expect(pictures(call)).toBe(4);
    const text = JSON.stringify(call.prompt);
    expect(text).toContain(
      "A picture shown earlier (/workspace/out/chart-0.png)"
    );
    expect(text).toContain(
      "A picture shown earlier (/workspace/out/chart-1.png)"
    );
    expect(text).not.toContain(
      "A picture shown earlier (/workspace/out/chart-2.png)"
    );
  });

  it("leaves pictures from every other tool as they were", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({
      prompt: [
        { role: "user", content: [{ type: "text", text: "Look." }] },
        ...Array.from({ length: 6 }, (_unused, index) =>
          picture("browser_snapshot", index)
        ),
      ],
    });
    const [call] = seen;
    if (!call) throw new Error("no call");
    expect(pictures(call)).toBe(6);
  });
});
