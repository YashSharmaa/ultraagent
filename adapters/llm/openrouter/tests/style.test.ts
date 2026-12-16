/**
 * The chat-style layer on the wire (KC10): a Claude model on a chat route gets the note as the last
 * system line, after the product prompt; today's model, a summary-free route that is not chat, and
 * a structured answer get nothing, byte for byte. A fake fetch records every body; made-up keys.
 * The note's words are the registry's (`wire-note/chat-style`, registry batch 6, PRG191), byte for
 * byte the ones this layer held (`tests/registry/adapter-texts.test.ts`).
 */
import { fixtureText } from "@tests/helpers/registered-text";
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmRoute, LlmRouteSpec } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { withChatStyle } from "@core/ports/llm-route/model";
import { chatCompletion, recordingFetch } from "@tests/helpers/fake-openrouter";
import type { RecordedRequest } from "@tests/helpers/fake-openrouter";
import { openrouterDefinition } from "../definition";
import { createOpenrouterPort } from "../port";
import { takesChatStyle } from "../style";

/** The note's words, as the deployed seed has them. */
const claudeChatStyle = seedPrompts.text("wire-note/chat-style").text;

const sonnet = "anthropic/claude-sonnet-5.5";
const terra = "openai/gpt-6.1-terra";

const spec = (model: string): LlmRouteSpec => ({
  model,
  contextWindowTokens: 1_000_000,
  maxOutputTokens: 2500,
  budgetMs: 3000,
});

function setUp(model: string) {
  const recorder = recordingFetch((request: RecordedRequest) =>
    Response.json(
      chatCompletion(z.string().parse(request.body.model), "Sure.", {
        prompt_tokens: 100,
        completion_tokens: 5,
        cost: 0.0001,
      })
    )
  );
  const deps: AdapterDeps = {
    env: { OPENROUTER_API_KEY: "made-up-openrouter-key" },
    fetch: recorder.fetch,
    now: Date.now,
    routeFor: (_route: LlmRoute) => spec(model),
    prompts: () => Promise.resolve(seedPrompts),
  };
  return {
    requests: recorder.requests,
    port: createOpenrouterPort(openrouterDefinition.handling, deps),
  };
}

const ctl = (): Ctl => ({ market: "us", signal: new AbortController().signal });

const asked = [
  {
    role: "system" as const,
    content: [
      {
        type: "text" as const,
        text: fixtureText("style", "You are the product. Plain text."),
      },
    ],
  },
  {
    role: "user" as const,
    content: [{ type: "text" as const, text: "what's the score?" }],
  },
];

const systemLines = (request: RecordedRequest | undefined) =>
  z
    .array(z.looseObject({ role: z.string(), content: z.unknown() }))
    .parse(request?.body.messages ?? [])
    .filter((message) => message.role === "system")
    .map((message) => JSON.stringify(message.content));

describe("the chat-style layer for Claude through OpenRouter (KC10)", () => {
  it("adds the note as the last system line on a reply to a Claude model", async () => {
    const { port, requests } = setUp(sonnet);
    await port.complete({ route: "reply", messages: asked }, ctl());
    const lines = systemLines(requests[0]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("You are the product.");
    expect(lines[1]).toContain("Never use markdown");
    expect(lines[1]).toContain("Never write your plan");
    expect(lines[1]).toBe(JSON.stringify(claudeChatStyle));
  });

  it("adds nothing for today's reply model, so its prompt is unchanged", async () => {
    const { port, requests } = setUp(terra);
    await port.complete({ route: "reply", messages: asked }, ctl());
    const lines = systemLines(requests[0]);
    expect(lines).toHaveLength(1);
    expect(lines.join("")).not.toContain("Never use markdown");
  });

  it("adds nothing on a route that does not write to a person as chat", async () => {
    const { port, requests } = setUp(sonnet);
    await port.complete({ route: "memory", messages: asked }, ctl());
    expect(systemLines(requests[0])).toHaveLength(1);
  });

  it("is for Claude's ids only, and keeps off a summary and a structured answer", () => {
    expect(takesChatStyle(sonnet)).toBe(true);
    expect(takesChatStyle("anthropic/claude-opus-5.5")).toBe(true);
    expect(takesChatStyle(terra)).toBe(false);
    const vendor = { takesChatStyle };
    const call = { prompt: [{ role: "system", content: "Prompt." }] };
    // SAFETY: only `takesChatStyle` is read from the vendor here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A vendor as far as the layer reads it.
    const runtime = { route: "reply", vendor, words: seedPrompts } as never;
    expect(withChatStyle(runtime, sonnet, call, true)).toBe(call);
    expect(
      withChatStyle(
        runtime,
        sonnet,
        { ...call, responseFormat: { type: "json" } },
        false
      ).prompt
    ).toHaveLength(1);
    expect(withChatStyle(runtime, sonnet, call, false).prompt).toHaveLength(2);
    expect(withChatStyle(runtime, sonnet, call, false).prompt[1]).toEqual({
      role: "system",
      content: claudeChatStyle,
    });
  });
});
