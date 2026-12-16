import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openaiOcrDefinition } from "./definition";

describeAdapterContract("openai-ocr", {
  definition: openaiOcrDefinition,
  env: { OPENAI_API_KEY: "contract-test-key" },
  expectedHost: "api.openai.com",
  respond: () =>
    Response.json({
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Total 1,234.00" }],
        },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  async exercise(port, ctl) {
    for (const mode of ["text", "table"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One read after the other, as a picture is read.
      await port.read(
        { bytes: new Uint8Array([1]), mimeType: "image/png" },
        mode,
        {
          signal: ctl.signal,
          account: ctl.account,
          // The gate hands the market on, and the market's routes name the models (L12).
          market: ctl.market,
        }
      );
    }
  },
});
