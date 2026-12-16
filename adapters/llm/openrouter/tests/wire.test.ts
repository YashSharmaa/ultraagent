/**
 * The wire guard on its own (decisions ORA2, ORA3 and ORA5): what it writes on every body, what it
 * refuses before the network is touched, and what it makes of OpenRouter's refusals. A fake fetch
 * records every request that got through.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { LlmUnavailableError } from "@core/ports/llm";
import { PortError } from "@core/ports/common";
import {
  chatCompletion,
  errorResponse,
  recordingFetch,
} from "@tests/helpers/fake-openrouter";
import { Charges } from "../charges";
import { openrouterDefinition } from "../definition";
import { assertNotFailedMidStream, guardedFetch } from "../wire";

const chatUrl = "https://openrouter.ai/api/v1/chat/completions";
const model = "anthropic/claude-sonnet-5.5";

function guard(
  answer: () => Response = () => Response.json(chatCompletion(model, "hi"))
) {
  const recorder = recordingFetch(answer);
  const charges = new Charges();
  return {
    ...recorder,
    charges,
    send: guardedFetch({
      handling: openrouterDefinition.handling,
      egress: recorder.fetch,
      charges,
    }),
  };
}

function postText(text: string, url = chatUrl, method = "POST") {
  return [
    url,
    {
      method,
      headers: { "content-type": "application/json" },
      body: text,
    },
  ] as const;
}

function post(body: JsonObject, url = chatUrl, method = "POST") {
  return postText(JSON.stringify(body), url, method);
}

const chat = {
  model,
  messages: [{ role: "user", content: "hi" }],
  max_tokens: 100,
  stream: false,
};

describe("zero data retention on every request (ORA2)", () => {
  it("writes the declaration's provider preferences on the body that goes out", async () => {
    const wire = guard();
    await wire.send(...post(chat));
    expect(wire.requests).toHaveLength(1);
    // The declaration's two, exactly, and beside them only Claude's pin to its makers' clouds (LS6),
    // with OpenRouter's fallback between the endpoints inside it (BM2).
    expect(wire.requests[0]?.body.provider).toEqual({
      zdr: true,
      data_collection: "deny",
      only: ["amazon-bedrock", "google-vertex"],
      allow_fallbacks: true,
    });
    // The declaration asks for exactly these, under retention and training both.
    const { training, retention } = openrouterDefinition.handling;
    expect(training.requiredParams).toEqual(retention.zdr.requiredParams);
    expect(retention.zdr.requiredParams).toEqual({
      provider: { zdr: true, data_collection: "deny" },
    });
  });

  it("keeps everything else in the body as it was, apart from Claude's five-minute cache breakpoint", async () => {
    const wire = guard();
    await wire.send(...post(chat));
    const {
      provider: _provider,
      cache_control: cacheControl,
      ...rest
    } = wire.requests[0]?.body ?? {};
    expect(rest).toEqual(chat);
    expect(cacheControl).toEqual({ type: "ephemeral", ttl: "5m" });
  });

  it.each([
    ["preferences that would allow retention", { zdr: false }],
    [
      "the same preferences, set above the guard",
      { zdr: true, data_collection: "deny" },
    ],
    ["a provider order", { order: ["anthropic"] }],
  ])("refuses %s, before the network", async (_name, provider) => {
    const wire = guard();
    await expect(
      wire.send(...post({ ...chat, provider }))
    ).rejects.toMatchObject({
      code: "openrouter.provider_preset",
    });
    expect(wire.requests).toEqual([]);
  });

  it.each(["user", "metadata", "safety_identifier", "session_id", "trace"])(
    'refuses a request carrying "%s", before the network',
    async (field) => {
      const wire = guard();
      await expect(
        wire.send(...post({ ...chat, [field]: { id: "someone" } }))
      ).rejects.toMatchObject({ code: "openrouter.identity_field" });
      expect(wire.requests).toEqual([]);
    }
  );

  it.each([
    "models",
    "route",
    "plugins",
    "prompt_cache_key",
    "service_tier",
    "reasoning",
    "usage",
    "transforms",
    "debug",
  ])(
    'refuses a field it never sends, "%s", before the network',
    async (field) => {
      const wire = guard();
      await expect(
        wire.send(...post({ ...chat, [field]: ["x"] }))
      ).rejects.toMatchObject({ code: "openrouter.unexpected_field" });
      expect(wire.requests).toEqual([]);
    }
  );

  it.each([
    ["the completions endpoint", "https://openrouter.ai/api/v1/completions"],
    ["the responses endpoint", "https://openrouter.ai/api/v1/responses"],
    ["another host", "https://openrouter.example/api/v1/chat/completions"],
    ["a query string", `${chatUrl}?debug=1`],
  ])("refuses %s, before the network", async (_name, url) => {
    const wire = guard();
    await expect(wire.send(...post(chat, url))).rejects.toMatchObject({
      code: "openrouter.unexpected_path",
    });
    expect(wire.requests).toEqual([]);
  });

  it("refuses anything but a POST", async () => {
    const wire = guard();
    await expect(
      wire.send(...post(chat, chatUrl, "PUT"))
    ).rejects.toMatchObject({
      code: "openrouter.unexpected_path",
    });
    expect(wire.requests).toEqual([]);
  });

  it.each([
    ["text that is not JSON", "not json"],
    ["a list", "[1, 2]"],
    ["a body with no model", JSON.stringify({ messages: [] })],
  ])("refuses %s, before the network", async (_name, body) => {
    const wire = guard();
    await expect(wire.send(...postText(body))).rejects.toMatchObject({
      code: "openrouter.unreadable_request",
    });
    expect(wire.requests).toEqual([]);
  });

  it("refuses a body it cannot read as text", async () => {
    const wire = guard();
    await expect(
      wire.send(chatUrl, { method: "POST", body: new Uint8Array([123, 125]) })
    ).rejects.toBeInstanceOf(PortError);
    expect(wire.requests).toEqual([]);
  });
});

describe("only models on the allow-list (ORA3)", () => {
  it.each([
    "anthropic/claude-sonnet-5.5:free",
    "anthropic/claude-sonnet-5.5:floor",
    "anthropic/claude-sonnet-5.5:nitro",
    "anthropic/claude-sonnet-5.5:online",
    "anthropic/claude-sonnet-5.5:extended",
    "anthropic/claude-sonnet-5.5:batch",
    "anthropic/claude-sonnet-5.5:thinking",
    "openrouter/auto",
    "openrouter/free",
    "google/gemini-4-carbon",
    "anthropic/claude-fable-5.2",
    "made-up/model",
  ])('refuses "%s", before the network', async (refused) => {
    const wire = guard();
    await expect(
      wire.send(...post({ ...chat, model: refused }))
    ).rejects.toMatchObject({ code: "openrouter.model_refused" });
    expect(wire.requests).toEqual([]);
  });
});

describe("OpenRouter's refusals (ORA5)", () => {
  const sent = async (answer: Response) => {
    const wire = guard(() => answer);
    return wire.send(...post(chat));
  };

  it("reads a refused key as an account failure: auth", async () => {
    await expect(
      sent(errorResponse(401, "No auth credentials found"))
    ).rejects.toMatchObject({
      reason: "auth",
      code: "llm.billing",
    });
    await expect(
      sent(errorResponse(403, "Key is disabled"))
    ).rejects.toMatchObject({
      reason: "auth",
    });
  });

  it("reads a key OpenRouter has blocked as a key problem, not as a refusal", async () => {
    await expect(
      sent(errorResponse(403, "This API key has been blocked"))
    ).rejects.toMatchObject({ reason: "auth" });
  });

  it("reads a guardrail's block as a refusal", async () => {
    await expect(
      sent(
        errorResponse(
          403,
          "Request blocked: prompt injection patterns detected"
        )
      )
    ).rejects.toMatchObject({ reason: "refused", retryable: false });
  });

  it("reads a request the moderation flagged as a refusal, which goes nowhere else", async () => {
    const error = await sent(
      errorResponse(
        403,
        `${model} requires moderation on Google. Your input was flagged for "violence". No credits were charged.`
      )
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(LlmUnavailableError);
    expect(error).toMatchObject({ reason: "refused", retryable: false });
  });

  it("reads no credit as billing, from a 402 or from the words", async () => {
    await expect(
      sent(
        errorResponse(
          402,
          "Insufficient credits. Add more using https://openrouter.ai/credits"
        )
      )
    ).rejects.toMatchObject({ reason: "billing" });
    await expect(
      sent(
        errorResponse(
          429,
          "This request requires more credits, or fewer max_tokens."
        )
      )
    ).rejects.toMatchObject({ reason: "billing" });
  });

  it.each([
    [
      404,
      "No endpoints available matching your guardrail restrictions and data policy.",
    ],
    [
      404,
      "No endpoints found matching your data policy (Zero data retention). Configure: https://openrouter.ai/settings/privacy",
    ],
    [503, "No endpoints available matching your data policy"],
  ])(
    "names the model when no private endpoint serves it (%i), and fails that model alone (BM3)",
    async (status, message) => {
      const error = await sent(errorResponse(status, message)).catch(
        (cause: unknown) => cause
      );
      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(error).toMatchObject({
        reason: "no_private_endpoint",
        modelOnly: true,
      });
      expect(String(error)).toContain(`"${model}"`);
      expect(String(error)).toContain("zero-retention");
    }
  );

  it("hands any other failure back as it came, for the route to judge", async () => {
    const notFound = await sent(
      errorResponse(404, "No endpoints found for model")
    );
    expect(notFound.status).toBe(404);
    const down = await sent(errorResponse(502, "Provider returned error"));
    expect(down.status).toBe(502);
    const limited = await sent(errorResponse(429, "Rate limit exceeded"));
    expect(limited.status).toBe(429);
  });

  it("notes what a whole answer cost before handing it back", async () => {
    const wire = guard(() =>
      Response.json(
        chatCompletion(model, "hi", {
          prompt_tokens: 1000,
          completion_tokens: 100,
          cost: 0.003,
        })
      )
    );
    await wire.send(...post(chat));
    const settled = wire.charges.settle({
      kind: "model",
      state: "finished",
      model,
      inputTokens: 1000,
      outputTokens: 100,
      providerResponseId: "gen-fake-whole",
    });
    expect(settled.costMicros).toBe(3000);
    expect(wire.charges.checks()).toEqual({
      compared: 1,
      matched: 1,
      above: 0,
      below: 0,
    });
  });
});

/** What the mid-stream check throws on a value, or nothing. */
function thrownBy(value: JsonValue) {
  try {
    assertNotFailedMidStream(value);
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("OpenRouter's error inside an answer it began (BV3)", () => {
  // Its documented mid-stream error, after a 200 has gone: the SDK reads it as an ordinary end.
  const failed = {
    id: "gen-fake-failed",
    provider: "Amazon Bedrock",
    model,
    object: "chat.completion.chunk",
    created: 1_794_560_000,
    error: { code: "server_error", message: "Provider disconnected" },
    choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
  };
  const refusal = "OpenRouter said the provider failed after its answer began";

  it("refuses the chunk that says so, as a provider that failed and nothing it said", () => {
    const thrown = thrownBy(failed);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: "MidStreamFailure", statusCode: 502 });
    expect(String(thrown)).toContain(refusal);
    expect(String(thrown)).not.toContain("disconnected");
    // Either half says it on its own.
    const { error: _said, ...endedInError } = failed;
    expect(() => {
      assertNotFailedMidStream(endedInError);
    }).toThrow(refusal);
    expect(() => {
      assertNotFailedMidStream({ ...failed, choices: [] });
    }).toThrow(refusal);
  });

  it("refuses a whole answer that ended in an error, and passes every ordinary chunk and answer", () => {
    const whole = chatCompletion(model, "half of a");
    expect(() => {
      assertNotFailedMidStream({
        ...whole,
        choices: whole.choices.map((choice) => ({
          ...choice,
          finish_reason: "error",
        })),
      });
    }).toThrow(refusal);
    const fine: readonly JsonValue[] = [
      whole,
      {
        ...failed,
        error: null,
        choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }],
      },
      {
        id: failed.id,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      },
      {
        id: "gen-usage",
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.0001 },
      },
      "[DONE]",
      null,
    ];
    for (const value of fine) expect(thrownBy(value)).toBeUndefined();
  });
});
