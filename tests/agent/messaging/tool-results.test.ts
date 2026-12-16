/**
 * The turn's model holds any single tool result to the bound on its way to the vendor, and offers
 * the rest by `read_parked` only on a call that carries that tool (contract section 12, row 17).
 */
import { describe, expect, it, vi } from "vitest";
import { toolResultBound } from "@core/turn/tool-results";
import { takeTurnToolCounts } from "@agent/lib/messaging/tool-counts";
import { withToolResultsBounded } from "@agent/lib/messaging/tool-results";
import { unwrapRuntimeModel } from "@agent/lib/runtime-model";

const tags = vi.hoisted((): (readonly string[])[] => []);
vi.mock("@agent/lib/messaging/trace", () => ({
  recordTag: (turnKey: string, tag: string, value: string) => {
    tags.push([turnKey, tag, value]);
  },
}));

function recording() {
  const seen: unknown[] = [];
  const fake = {
    specificationVersion: "v4",
    provider: "openai.responses",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: (options: never) => {
      seen.push(options);
      return Promise.resolve({ content: [] });
    },
    doStream: (options: never) => {
      seen.push(options);
      return Promise.resolve({ stream: new ReadableStream() });
    },
  };
  return { model: unwrapRuntimeModel(fake), seen };
}

const huge = "z".repeat(toolResultBound.chars + 5000);
/** A call in the framework's shape, whose type is opaque to an app (`never`). */
const call = (tools: readonly string[]): never =>
  // SAFETY: these are the fields of a real call, and the wrapper parses what it reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's call type is opaque to an app.
  ({
    prompt: [
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "call-1",
            toolName: "gmail_read",
            output: { type: "text" as const, value: huge },
          },
        ],
      },
    ],
    tools: tools.map((name) => ({
      type: "function" as const,
      name,
      inputSchema: { type: "object" as const },
    })),
  }) as never;

describe("the bound on a tool result, on the wire", () => {
  it("cuts a result past it, and says it is parked where read_parked is offered", async () => {
    const { model, seen } = recording();
    await withToolResultsBounded(model, undefined).doGenerate(
      call(["read_parked", "web_fetch"])
    );
    const sent = JSON.stringify(seen[0]);
    expect(sent.length).toBeLessThan(huge.length);
    expect(sent).toContain("read_parked with ref");
    // Everything else about the call goes as it came.
    expect(seen[0]).toMatchObject({
      tools: [{ name: "read_parked" }, { name: "web_fetch" }],
    });
  });

  it("says the rest was left out on a call with no read_parked, streaming too", async () => {
    const { model, seen } = recording();
    await withToolResultsBounded(model, undefined).doStream(call([]));
    const sent = JSON.stringify(seen[0]);
    expect(sent).toContain("were left out");
    expect(sent).not.toContain("read_parked");
  });

  it("passes a call with nothing to cut through untouched", async () => {
    const { model, seen } = recording();
    const small = {
      prompt: [
        {
          role: "user" as const,
          content: [{ type: "text" as const, text: "hi" }],
        },
      ],
    };
    // SAFETY: a real call's one field this reads; the framework's call type is opaque (`never`).
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's call type is opaque to an app.
    await withToolResultsBounded(model, undefined).doGenerate(small as never);
    expect(seen[0]).toBe(small);
  });
});

describe("a parked result on its turn's row (TOOL-TURN-COUNTS, decision BY1)", () => {
  it("is counted once with its whole size, however many of the turn's calls cut it again", async () => {
    const { model } = recording();
    const bounded = withToolResultsBounded(model, "turn-parked");
    await bounded.doGenerate(call(["read_parked"]));
    await bounded.doStream(call(["read_parked"]));
    expect(takeTurnToolCounts("turn-parked")?.parkedSizes).toEqual([
      huge.length,
    ]);
    // Taken once: nothing is kept after the turn settles.
    expect(takeTurnToolCounts("turn-parked")).toBeUndefined();
    expect(tags).toContainEqual(["turn-parked", "tool_result_parked", "1"]);
  });

  it("is not gathered off a person's turn, or where nothing was cut", async () => {
    const { model } = recording();
    await withToolResultsBounded(model, undefined).doGenerate(call([]));
    await withToolResultsBounded(model, "turn-small").doGenerate(
      // SAFETY: a real call's one field this reads; the framework's call type is opaque (`never`).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's call type is opaque to an app.
      { prompt: [] } as never
    );
    expect(takeTurnToolCounts("turn-small")).toBeUndefined();
  });
});
