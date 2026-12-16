/**
 * The egress recorder behind the provider scorecard (decision LS9): it counts each parameter a call
 * carried, `require_parameters` on calls with tools, the pin and the precision filter, cache
 * breakpoints and any that asked to live past five minutes, and the cached and written tokens an
 * answer reported, whole or streamed, and passes every byte on as it came.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { wireRecorder } from "../provider-wire";

const usage = {
  prompt_tokens: 1000,
  completion_tokens: 5,
  prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 300 },
};

function post(body: JsonObject) {
  return [
    "https://openrouter.ai/api/v1/chat/completions",
    { method: "POST", body: JSON.stringify(body) },
  ] as const;
}

describe("the egress recorder", () => {
  it("counts what calls carried, and what their answers read and wrote, whole or streamed", async () => {
    const recorder = wireRecorder((_target, init) => {
      const streamed = z
        .string()
        .catch("")
        .parse(init?.body)
        .includes('"stream":true');
      return Promise.resolve(
        streamed
          ? new Response(
              `data: ${JSON.stringify({ choices: [] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`,
              { headers: { "content-type": "text/event-stream" } }
            )
          : Response.json({ choices: [], usage })
      );
    });
    const whole = await recorder.fetch(
      ...post({
        model: "z-ai/glm-5.3",
        max_tokens: 100,
        reasoning_effort: "low",
        tools: [{ type: "function" }],
        tool_choice: "auto",
        provider: {
          zdr: true,
          only: ["z-ai"],
          quantizations: ["fp8"],
          require_parameters: true,
        },
      })
    );
    expect(await whole.json()).toEqual({ choices: [], usage });
    const stream = await recorder.fetch(
      ...post({
        model: "anthropic/claude-haiku-5.5",
        stream: true,
        max_tokens: 50,
        cache_control: { type: "ephemeral", ttl: "1h" },
        provider: { zdr: true, only: ["google-vertex"] },
      })
    );
    // The stream reaches its reader whole: the copy is the recorder's own.
    expect(await stream.text()).toContain("[DONE]");
    expect(await recorder.tally()).toEqual({
      calls: 2,
      parameters: {
        max_tokens: 2,
        reasoning_effort: 1,
        tools: 1,
        tool_choice: 1,
      },
      withTools: 1,
      requireParameters: 1,
      pinned: 2,
      precisionFiltered: 1,
      cacheBreakpoints: 1,
      cacheLongLived: 1,
      promptTokens: 2000,
      cachedTokens: 1200,
      cacheWriteTokens: 600,
    });
  });

  it("counts nothing from a body it cannot read, and passes a failed answer on untouched", async () => {
    const recorder = wireRecorder(() =>
      Promise.resolve(new Response("down", { status: 503 }))
    );
    const answer = await recorder.fetch("https://openrouter.ai/x", {
      method: "POST",
      body: new Uint8Array([1, 2, 3]),
    });
    expect(answer.status).toBe(503);
    expect((await recorder.tally()).calls).toBe(0);
  });
});
