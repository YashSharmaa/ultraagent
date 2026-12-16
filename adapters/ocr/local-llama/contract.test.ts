import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localOcrDefinition } from "./definition";

describeAdapterContract("local-llama-ocr", {
  definition: localOcrDefinition,
  env: { OCR_LOCAL_URL: "http://127.0.0.1:61504" },
  expectedHost: "127.0.0.1:61504",
  respond: () => Response.json({ choices: [{ message: { content: "x" } }] }),
  async exercise(port) {
    await port.read(
      { bytes: new Uint8Array([1]), mimeType: "image/png" },
      "text"
    );
  },
});
