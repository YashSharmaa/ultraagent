/**
 * The shared adapter contract, against canned vendor bytes in the real format. Azure
 * speaks the same Responses stream as OpenAI. How the adapter behaves lives in tests/.
 */
import { z } from "zod";
import { textStreamEvents } from "@tests/helpers/fake-openai";
import {
  describeAdapterContract,
  wireSentinels,
} from "@tests/helpers/adapter-contract";
import type { AdapterContractOptions } from "@tests/helpers/adapter-contract";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import {
  azureOpenaiAuDefinition,
  azureOpenaiDefinition,
  azureOpenaiEuDefinition,
} from "./definition";
import { testQuestion } from "@tests/helpers/questions";

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

const wantsStream = z.looseObject({ stream: z.boolean().optional() });

function options(
  model: string
): Omit<AdapterContractOptions<"llm">, "definition"> {
  return {
    env: {
      AZURE_OPENAI_API_KEY: "contract-test-key",
      AZURE_OPENAI_ENDPOINT: "https://contract-test.openai.azure.com",
    },
    expectedHost: "contract-test.openai.azure.com",
    routeFor: () => ({
      model,
      reasoning: "low",
      contextWindowTokens: 1_050_000,
    }),
    respond: (request) =>
      wantsStream.parse(JSON.parse(request.body)).stream
        ? new Response(textStreamEvents(model, "fine").join(""), {
            headers: { "content-type": "text/event-stream" },
          })
        : Response.json({
            id: "resp_fake",
            created_at: 1_793_796_392,
            model,
            output: [
              {
                id: "msg_fake",
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "output_text",
                    text: request.body.includes("json_schema")
                      ? '{"q":true}'
                      : "fine",
                    annotations: [],
                  },
                ],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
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
          azure: {
            safetyIdentifier: wireSentinels.correlationHash,
            user: wireSentinels.phone,
            metadata: { email: wireSentinels.email },
          },
        },
      });
      await stream.pipeTo(new WritableStream());
    },
  };
}

describeAdapterContract("azure-openai", {
  definition: azureOpenaiDefinition,
  ...options("gpt-6.1-terra"),
});

describeAdapterContract("azure-openai-eu", {
  definition: azureOpenaiEuDefinition,
  ...options("gpt-6.1-terra"),
});

describeAdapterContract("azure-openai-au", {
  definition: azureOpenaiAuDefinition,
  ...options("gpt-5.6-sol"),
});
