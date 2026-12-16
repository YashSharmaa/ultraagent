/**
 * The shared adapter contract, against canned vendor bytes in TypeSafe's format. How the guard
 * behaves lives in tests/.
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { typesafeJevGuardDefinition } from "./definition";

describeAdapterContract("typesafe-jev", {
  definition: typesafeJevGuardDefinition,
  env: { TYPESAFE_API_KEY: "contract-test-key" },
  contentScreen: {
    mode: "policy",
    threshold: 0.3,
    maxChars: 2000,
    timeoutMs: 4000,
    model: "qwen3guard-gen-4b",
  },
  expectedHost: "api.typesafe.ai",
  respond: () =>
    Response.json({
      model: "jev-1.14.0",
      answers: { steers_assistant: { type: "noul", noul: 0.02 } },
      usage: { input_tokens: 10, output_tokens: 1 },
    }),
  async exercise(port, ctl) {
    await port.screen({ text: "x", source: "web_page" }, ctl);
  },
});
