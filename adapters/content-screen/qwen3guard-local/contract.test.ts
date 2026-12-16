import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { qwen3GuardLocalDefinition } from "./definition";

describeAdapterContract("qwen3guard-local", {
  definition: qwen3GuardLocalDefinition,
  env: { LOCAL_GUARD_URL: "http://127.0.0.1:61401" },
  contentScreen: {
    mode: "policy",
    threshold: 0.3,
    maxChars: 2000,
    timeoutMs: 4000,
    model: "qwen3guard-gen-4b",
  },
  expectedHost: "127.0.0.1:61401",
  respond: () =>
    Response.json({
      content: "Safety: Safe\nCategories: None",
      completion_probabilities: [],
    }),
  async exercise(port, ctl) {
    await port.screen({ text: "x", source: "web_page" }, ctl);
  },
});
