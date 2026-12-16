import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openaiImageDefinition } from "./definition";

/** The smallest PNG there is: one transparent pixel. */
const onePixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describeAdapterContract("openai-image", {
  definition: openaiImageDefinition,
  env: { OPENAI_API_KEY: "contract-test-key" },
  expectedHost: "api.openai.com",
  respond: () =>
    Response.json({
      data: [{ b64_json: onePixel }],
      usage: { input_tokens: 20, output_tokens: 1000 },
    }),
  exercise: async (port, ctl) => {
    const picture = await port.generate(
      { prompt: "a lighthouse at dusk", aspect: "square", quality: "draft" },
      ctl
    );
    if (picture.bytes.byteLength === 0) throw new Error("No picture.");
  },
});
