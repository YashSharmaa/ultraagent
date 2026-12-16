/**
 * The shared adapter contract, against canned answers in OpenRouter's own shapes. How the adapter
 * behaves lives in tests/, against a fake fetch that records every body.
 */
import { z } from "zod";
import {
  describeAdapterContract,
  wireSentinels,
} from "@tests/helpers/adapter-contract";
import { chatCompletion, chatStream } from "@tests/helpers/fake-openrouter";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { openrouterDefinition } from "./definition";
import { testQuestion } from "@tests/helpers/questions";

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

const wantsStream = z.looseObject({ stream: z.boolean().optional() });
const model = "anthropic/claude-sonnet-5.5";

describeAdapterContract("openrouter", {
  definition: openrouterDefinition,
  env: { OPENROUTER_API_KEY: "contract-test-key" },
  expectedHost: "openrouter.ai",
  // Zero retention and no data collection stay exactly as declared; beside them only the model's
  // own routing, which narrows where a call may go and never widens it (decisions LS6 and BM2).
  requiredParamBeside: {
    provider: {
      keys: ["only", "allow_fallbacks", "quantizations", "require_parameters"],
      reason:
        "The model's pin, OpenRouter's fallback between the endpoints inside it, its precisions and require_parameters on a call with tools: filters on the endpoints zero retention already allows",
    },
  },
  routeFor: () => ({
    model,
    reasoning: "low",
    contextWindowTokens: 1_000_000,
  }),
  respond: (request) =>
    wantsStream.parse(JSON.parse(request.body)).stream
      ? new Response(chatStream(model, "fine"), {
          headers: { "content-type": "text/event-stream" },
        })
      : Response.json(
          chatCompletion(
            model,
            request.body.includes("response_format") ? '{"q":true}' : "fine"
          )
        ),
  exercise: async (port, ctl) => {
    await port.decide(
      {
        route: "triage",
        input: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        questions: [
          testQuestion({ id: "q", kind: "predicate", prompt: "Is it?" }),
        ],
      },
      ctl
    );
    await port.complete(
      {
        route: "reply",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
      ctl
    );
    const binding = await port.runtimeModel({ route: "reply" }, ctl);
    const { stream } = await driven(binding.model).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      // What a framework adds for a model it thinks is OpenAI's. None of it may reach the vendor.
      headers: { "x-user": wireSentinels.userId },
      providerOptions: {
        openai: {
          user: wireSentinels.phone,
          safetyIdentifier: wireSentinels.correlationHash,
          metadata: { email: wireSentinels.email },
          promptCacheKey: wireSentinels.turnKey,
        },
      },
    });
    await stream.pipeTo(new WritableStream());
  },
});
