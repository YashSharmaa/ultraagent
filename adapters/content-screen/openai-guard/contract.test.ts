import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openaiGuardDefinition } from "./definition";

describeAdapterContract("openai-guard", {
  definition: openaiGuardDefinition,
  env: { OPENAI_API_KEY: "contract-test-key" },
  contentScreen: {
    mode: "policy",
    threshold: 0.3,
    maxChars: 2000,
    timeoutMs: 4000,
    model: "gpt-6-luna",
  },
  expectedHost: "api.openai.com",
  respond: () =>
    Response.json({
      status: "completed",
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: "Safety: Safe\nCategories: None" },
          ],
        },
      ],
    }),
  async exercise(port, ctl) {
    await port.screen({ text: "x", source: "web_page" }, ctl);
  },
});
