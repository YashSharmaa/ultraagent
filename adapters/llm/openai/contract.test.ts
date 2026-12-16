/**
 * The shared adapter contract, against canned vendor bytes in the real format. The
 * behaviour of retries and the sentinel lives in tests/, against a real HTTP server.
 */
import { z } from "zod";
import { textStreamEvents } from "@tests/helpers/fake-openai";
import {
  describeAdapterContract,
  wireSentinels,
} from "@tests/helpers/adapter-contract";
import type { RuntimeModel } from "@core/ports/llm";
import { openaiDefinition } from "./definition";
import type { ResponsesModel } from "./runtime-model";
import { testQuestion } from "@tests/helpers/questions";

function responsesModel(model: RuntimeModel) {
  // SAFETY: This test holds the adapter's own port, whose handle is this adapter's model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
  return model as ResponsesModel;
}

const wantsStream = z.looseObject({ stream: z.boolean().optional() });

describeAdapterContract("openai", {
  definition: openaiDefinition,
  env: { OPENAI_API_KEY: "contract-test-key" },
  expectedHost: "api.openai.com",
  routeFor: () => ({
    model: "contract-test-model",
    reasoning: "low",
    contextWindowTokens: 1000,
  }),
  requiredParamExemptions: [
    {
      path: "/v1/decisions",
      reason:
        "Decisions keeps no application state and rejects `store` with a 400 unknown_parameter (ran 2026-11-04).",
    },
  ],
  respond: (request) => {
    if (new URL(request.url).pathname === "/v1/decisions") {
      return Response.json({
        answers: [{ type: "predicate", name: "q", probability: 1 }],
      });
    }
    if (wantsStream.parse(JSON.parse(request.body)).stream) {
      return new Response(
        textStreamEvents("contract-test-model", "fine").join(""),
        { headers: { "content-type": "text/event-stream" } }
      );
    }
    return Response.json({
      id: "resp_fake",
      created_at: 1_793_796_392,
      model: "contract-test-model",
      output: [
        {
          id: "msg_fake",
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "fine", annotations: [] }],
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  },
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
    const { stream } = await responsesModel(binding.model).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      // What the framework adds for a direct model. None of it may reach the vendor.
      headers: { "x-user": wireSentinels.userId },
      providerOptions: {
        openai: {
          safetyIdentifier: wireSentinels.correlationHash,
          user: wireSentinels.phone,
          metadata: { email: wireSentinels.email },
        },
      },
    });
    await stream.pipeTo(new WritableStream());
  },
});
