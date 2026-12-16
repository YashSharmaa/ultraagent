/**
 * The shared adapter contract, against canned vendor bytes in the real format. How the
 * adapter behaves lives in tests/, against a real HTTP server.
 */
import { z } from "zod";
import { messageBody, messagesStreamBytes } from "@tests/helpers/fake-claude";
import {
  describeAdapterContract,
  wireSentinels,
} from "@tests/helpers/adapter-contract";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { anthropicDefinition } from "./definition";
import { testQuestion } from "@tests/helpers/questions";

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

const wantsStream = z.looseObject({ stream: z.boolean().optional() });
const model = "claude-sonnet-5-5";

describeAdapterContract("anthropic", {
  definition: anthropicDefinition,
  env: { ANTHROPIC_API_KEY: "contract-test-key" },
  expectedHost: "api.anthropic.com",
  routeFor: () => ({
    model,
    reasoning: "low",
    contextWindowTokens: 1_000_000,
  }),
  respond: (request) =>
    wantsStream.parse(JSON.parse(request.body)).stream
      ? new Response(messagesStreamBytes(model, "fine"), {
          headers: { "content-type": "text/event-stream" },
        })
      : Response.json(
          messageBody(
            model,
            request.body.includes("output_config") ? '{"q":true}' : "fine"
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
      // What the framework adds. None of it may reach the vendor.
      headers: { "x-user": wireSentinels.userId },
      providerOptions: {
        anthropic: { metadata: { userId: wireSentinels.correlationHash } },
      },
    });
    await stream.pipeTo(new WritableStream());
  },
});
