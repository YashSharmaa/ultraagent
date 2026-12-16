import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openaiTranscribeDefinition } from "./definition";

describeAdapterContract("openai-transcribe", {
  definition: openaiTranscribeDefinition,
  env: { OPENAI_API_KEY: "contract-test-key" },
  expectedHost: "api.openai.com",
  routeFor: () => ({ model: "contract-test-transcriber" }),
  respond: () => Response.json({ text: "hello", languages: [{ code: "en" }] }),
  // Speech goes over the composition's socket to the Realtime API, not over fetch, so its wire
  // format and what it carries are checked against a fake socket in `tests/voice.test.ts`.
  exercise: async (port, ctl) => {
    await port.transcribe(
      { audio: { bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/mp4" } },
      ctl
    );
  },
});
