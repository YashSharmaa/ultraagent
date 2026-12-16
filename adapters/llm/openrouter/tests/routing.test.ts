/**
 * Who may serve each model, and what the guard writes for it (decisions LS6 to LS8): every allowed
 * model is pinned; a call with tools to gpt-oss or GLM asks `require_parameters`, and one carrying a
 * parameter no pinned endpoint takes is refused before the network; Claude's calls carry the
 * five-minute cache breakpoint and never the hour; every request asks for routing metadata, which
 * is counted against the pin; and a 404 for a pin or parameters nothing serves ends the chain.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { LlmUnavailableError } from "@core/ports/llm";
import {
  chatCompletion,
  errorResponse,
  recordingFetch,
  streamResponse,
} from "@tests/helpers/fake-openrouter";
import { Charges } from "../charges";
import { openrouterDefinition } from "../definition";
import { allowedModels } from "../models";
import { providerSlugOf, routedModels, routingFor } from "../routing";
import { guardedFetch } from "../wire";

const chatUrl = "https://openrouter.ai/api/v1/chat/completions";
const tool = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the web.",
    parameters: { type: "object", properties: {} },
  },
};

function guard(answer?: () => Response) {
  const recorder = recordingFetch(
    answer ??
      ((request) =>
        Response.json(
          chatCompletion(
            z.string().catch("unknown").parse(request.body.model),
            "hi"
          )
        ))
  );
  const charges = new Charges();
  return {
    ...recorder,
    charges,
    send: (body: JsonObject, headers: Record<string, string> = {}) =>
      guardedFetch({
        handling: openrouterDefinition.handling,
        egress: recorder.fetch,
        charges,
      })(chatUrl, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
  };
}

const call = (model: string, extra: JsonObject = {}): JsonObject => ({
  model,
  messages: [{ role: "user", content: "hi" }],
  max_tokens: 100,
  stream: false,
  ...extra,
});

/** OpenRouter's routing metadata for one answer, served by `provider` at its `attempt`. */
function metadata(provider: string, attempt = 1) {
  return {
    openrouter_metadata: {
      requested: "z-ai/glm-5.3",
      strategy: "direct",
      region: "iad",
      summary: "",
      is_byok: false,
      attempt,
      endpoints: { available: [{ provider, selected: true }], total: 1 },
    },
  };
}

/** One chunk of a stream, as OpenRouter writes it. */
function chunk(rest: JsonObject) {
  return `data: ${JSON.stringify({ id: "gen-1", model: "z-ai/glm-5.3", ...rest })}\n\n`;
}

describe("the routing table (LS6)", () => {
  it("pins every model the adapter may send, and no other", () => {
    expect(routedModels().toSorted()).toEqual(allowedModels().toSorted());
    for (const model of allowedModels()) {
      expect(routingFor(model)?.only.length).toBeGreaterThan(0);
    }
    expect(routingFor("openrouter/auto")).toBeUndefined();
  });

  it("asks for every parameter only where an endpoint inside the pin drops tools or tool choice: gpt-oss and GLM", () => {
    const partial = allowedModels().filter(
      (model) => routingFor(model)?.partialTools === true
    );
    expect(partial.toSorted()).toEqual([
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "z-ai/glm-5.3",
      "z-ai/glm-5.3-flash",
    ]);
  });

  it("keeps Claude on its makers' clouds and GPT on Azure, with no precision filter there", () => {
    const claude = routingFor("anthropic/claude-sonnet-5.5");
    expect(claude?.only).toEqual(["amazon-bedrock", "google-vertex"]);
    expect(claude?.quantizations).toBeUndefined();
    expect(claude?.cachesWhenAsked).toBe(true);
    const terra = routingFor("openai/gpt-6.1-terra");
    expect(terra?.only).toEqual(["azure"]);
    expect(terra?.quantizations).toBeUndefined();
    expect(terra?.cachesWhenAsked).toBeUndefined();
  });

  it("leaves out a host's four-bit copy of a model made at eight bits, and keeps gpt-oss's own four bits", () => {
    expect(routingFor("z-ai/glm-5.3")?.quantizations).toEqual([
      "fp8",
      "bf16",
      "fp16",
      "fp32",
      "unknown",
    ]);
    expect(routingFor("openai/gpt-oss-120b")?.quantizations).toContain("fp4");
    expect(routingFor("openai/gpt-oss-120b")?.quantizations).not.toContain(
      "int4"
    );
    // Venice served gpt-oss-120b at int4 on 2026-11-13: 24 of its 25 endpoints are pinned.
    expect(routingFor("openai/gpt-oss-120b")?.endpoints).toEqual({
      listed: 25,
      pinned: 24,
    });
  });

  it("knows a provider's slug by the name its routing metadata gives it", () => {
    expect(providerSlugOf("Amazon Bedrock")).toBe("amazon-bedrock");
    expect(providerSlugOf("Google")).toBe("google-vertex");
    expect(providerSlugOf("Z.AI")).toBe("z-ai");
    expect(providerSlugOf("Somewhere New")).toBeUndefined();
  });
});

describe("what the guard writes for a model's routing (LS6)", () => {
  it("asks a tool call to gpt-oss to be taken whole, pinned and at its own precision or finer", async () => {
    const wire = guard();
    await wire.send(call("openai/gpt-oss-120b", { tools: [tool] }));
    const provider = wire.requests[0]?.body.provider;
    expect(provider).toMatchObject({
      zdr: true,
      data_collection: "deny",
      require_parameters: true,
    });
    expect(provider).toMatchObject({
      only: routingFor("openai/gpt-oss-120b")?.only,
      quantizations: routingFor("openai/gpt-oss-120b")?.quantizations,
    });
  });

  it("asks no such thing of a call without tools, nor of a model whose pinned endpoints all take them", async () => {
    const wire = guard();
    await wire.send(call("openai/gpt-oss-120b"));
    await wire.send(call("deepseek/deepseek-v4-pro-0813", { tools: [tool] }));
    for (const request of wire.requests) {
      expect(request.body.provider).not.toHaveProperty("require_parameters");
    }
  });

  it("refuses, before the network, a call no pinned endpoint could take whole", async () => {
    const wire = guard();
    await expect(
      wire.send(
        call("openai/gpt-oss-120b", {
          tools: [tool],
          parallel_tool_calls: false,
        })
      )
    ).rejects.toMatchObject({ code: "openrouter.parameter_never_taken" });
    expect(wire.requests).toEqual([]);
    // Without tools the call does not ask for every parameter, so it goes as before.
    await wire.send(
      call("openai/gpt-oss-120b", { parallel_tool_calls: false })
    );
    expect(wire.requests).toHaveLength(1);
  });

  // Since BM3 it is this model's failure alone: the route's next model is tried, then the vendor
  // behind it, and never this model again.
  it("fails this model alone on a 404 for a pin or parameters nothing serves, with one request", async () => {
    const wire = guard(() =>
      errorResponse(
        404,
        "No endpoints found that can handle the requested parameters."
      )
    );
    const refused = await wire
      .send(call("z-ai/glm-5.3", { tools: [tool] }))
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(refused).toBeInstanceOf(LlmUnavailableError);
    expect(refused).toMatchObject({
      reason: "no_routed_endpoint",
      modelOnly: true,
    });
    expect(String(refused)).toContain('"z-ai/glm-5.3"');
    expect(wire.requests).toHaveLength(1);
  });
});

describe("Claude's cache breakpoint (LS7)", () => {
  it("is OpenRouter's automatic one at five minutes, on Claude's calls only", async () => {
    const wire = guard();
    await wire.send(call("anthropic/claude-haiku-5.5"));
    await wire.send(call("openai/gpt-6-luna"));
    await wire.send(call("z-ai/glm-5.3-flash"));
    expect(wire.requests.map((request) => request.body.cache_control)).toEqual([
      { type: "ephemeral", ttl: "5m" },
      undefined,
      undefined,
    ]);
  });

  it("refuses a caller's own breakpoint, an hour-long one included, before the network", async () => {
    const wire = guard();
    await expect(
      wire.send(
        call("anthropic/claude-haiku-5.5", {
          cache_control: { type: "ephemeral", ttl: "1h" },
        })
      )
    ).rejects.toMatchObject({ code: "openrouter.unexpected_field" });
    expect(wire.requests).toEqual([]);
  });
});

describe("routing metadata, counted against the pin (LS8)", () => {
  it("asks for it on every request, and still refuses a caller's own ask", async () => {
    const wire = guard();
    await wire.send(call("z-ai/glm-5.3"));
    expect(wire.requests[0]?.headers["x-openrouter-metadata"]).toBe("enabled");
    await expect(
      wire.send(call("z-ai/glm-5.3"), { "X-OpenRouter-Metadata": "enabled" })
    ).rejects.toMatchObject({ code: "openrouter.unexpected_header" });
    expect(wire.requests).toHaveLength(1);
  });

  it("counts each answer by its provider, outside the pin, unnamed and failed over", async () => {
    const answers = [
      metadata("Z.AI"),
      metadata("Amazon Bedrock", 2),
      // Neither is pinned for GLM 5.3: one on the list, one nobody has seen.
      metadata("Groq"),
      metadata("Somewhere New"),
    ];
    let next = 0;
    const wire = guard(() => {
      const extra = answers[next] ?? {};
      next += 1;
      return Response.json({
        ...chatCompletion("z-ai/glm-5.3", "hi"),
        ...extra,
      });
    });
    for (const _ of answers) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One call after another, as a route sends them.
      await wire.send(call("z-ai/glm-5.3"));
    }
    expect(wire.charges.routing()).toEqual({
      answered: 4,
      servedBy: { "Z.AI": 1, "Amazon Bedrock": 1, Groq: 1 },
      outsidePin: 1,
      unnamed: 1,
      failedOver: 1,
    });
  });

  it("reads it from a stream's last chunk as the bytes pass", async () => {
    const wire = guard(() =>
      streamResponse(
        [
          chunk({ choices: [{ index: 0, delta: { content: "hi" } }] }),
          chunk({
            choices: [],
            usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.000_01 },
            ...metadata("Novita"),
          }),
          "data: [DONE]\n\n",
        ].join("")
      )
    );
    const response = await wire.send(call("z-ai/glm-5.3", { stream: true }));
    await response.text();
    expect(wire.charges.routing()).toMatchObject({
      answered: 1,
      servedBy: { Novita: 1 },
      outsidePin: 0,
    });
  });
});
