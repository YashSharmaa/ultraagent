/**
 * A PDF they sent goes with every model call of the turn it came with, its own tool calls and
 * their results included, and not with a later turn's (decision H10). It went only with the turn's
 * first call: a model that called `check_bill` first then read a note that the file was no longer
 * attached, and asked them to send it again (the sim lane, 2026-11-11). Made-up file.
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

const invoice = {
  role: "user",
  content: [
    { type: "text", text: "check this invoice" },
    {
      type: "file",
      data: "JVBERi0xLjQK",
      mediaType: "application/pdf",
      filename: "invoice.pdf",
    },
  ],
};
const billCall = {
  role: "assistant",
  content: [
    {
      type: "tool-call",
      toolCallId: "c1",
      toolName: "check_bill",
      input: { lines: [], total: 42.5 },
    },
  ],
};
const billResult = {
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId: "c1",
      toolName: "check_bill",
      output: { type: "text", value: "Read the bill again." },
    },
  ],
};
const answer = {
  role: "assistant",
  content: [{ type: "text", text: "It comes to $42.50, due 12 November." }],
};

const carriesThePdf = (call: RouteCall | undefined) =>
  JSON.stringify(call?.prompt ?? []).includes('"mediaType":"application/pdf"');

describe("a PDF, across the calls of its turn", () => {
  it("goes with the turn's first call and with the step after its own tool call", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({ prompt: [invoice] });
    await model.doGenerate({
      prompt: [invoice, billCall, billResult],
    });
    expect(carriesThePdf(seen[0])).toBe(true);
    expect(carriesThePdf(seen[1])).toBe(true);
  });

  it("does not go with a later turn of theirs, nor with a call that ends on the answer", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({
      prompt: [
        invoice,
        billCall,
        billResult,
        answer,
        { role: "user", content: [{ type: "text", text: "thanks" }] },
      ],
    });
    await model.doGenerate({
      prompt: [invoice, billCall, billResult, answer],
    });
    expect(carriesThePdf(seen[0])).toBe(false);
    expect(JSON.stringify(seen[0]?.prompt)).toContain(
      "It is no longer attached here."
    );
    expect(carriesThePdf(seen[1])).toBe(false);
  });
});
