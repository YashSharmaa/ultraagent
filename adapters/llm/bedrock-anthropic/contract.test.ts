/**
 * The shared adapter contract, against canned vendor bytes in the real format: Bedrock's
 * binary event stream. How the adapter behaves lives in tests/, against a real HTTP server.
 *
 * The contract cannot name one expected host, because the retention check goes to the
 * control plane and a model call to the runtime endpoint. `tests/` pins each of them.
 */
import { bedrockStreamBytes, messageBody } from "@tests/helpers/fake-claude";
import {
  describeAdapterContract,
  wireSentinels,
} from "@tests/helpers/adapter-contract";
import type { AdapterContractOptions } from "@tests/helpers/adapter-contract";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import {
  bedrockAnthropicAuDefinition,
  bedrockAnthropicDefinition,
  bedrockAnthropicEuDefinition,
  bedrockAnthropicUkDefinition,
} from "./definition";
import { testQuestion } from "@tests/helpers/questions";

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the holder of a real stack can look inside.
  return model as RouteLanguageModel;
}

function options(
  model: string,
  region: string
): Omit<AdapterContractOptions<"llm">, "definition"> {
  return {
    env: {
      AWS_ACCESS_KEY_ID: "contract-test-key-id",
      AWS_SECRET_ACCESS_KEY: "contract-test-secret",
      AWS_REGION: region,
    },
    routeFor: () => ({
      model,
      reasoning: "low",
      contextWindowTokens: 1_000_000,
    }),
    respond: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/data-retention") {
        return Response.json({ mode: "none" });
      }
      return pathname.endsWith("invoke-with-response-stream")
        ? new Response(bedrockStreamBytes(model, "fine"), {
            headers: { "content-type": "application/vnd.amazon.eventstream" },
          })
        : Response.json(
            messageBody(
              model,
              request.body.includes("output_config") ? '{"q":true}' : "fine"
            )
          );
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
  };
}

describeAdapterContract("bedrock-anthropic", {
  definition: bedrockAnthropicDefinition,
  ...options("global.anthropic.claude-sonnet-5-5", "us-east-1"),
});

describeAdapterContract("bedrock-anthropic-eu", {
  definition: bedrockAnthropicEuDefinition,
  ...options("eu.anthropic.claude-sonnet-5-5", "eu-central-1"),
});

describeAdapterContract("bedrock-anthropic-uk", {
  definition: bedrockAnthropicUkDefinition,
  ...options("anthropic.claude-opus-5-5", "eu-west-2"),
});

describeAdapterContract("bedrock-anthropic-au", {
  definition: bedrockAnthropicAuDefinition,
  ...options("au.anthropic.claude-sonnet-5-5", "ap-southeast-2"),
});
