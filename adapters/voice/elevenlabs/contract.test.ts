import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { elevenlabsVoiceDefinition } from "./definition";

describeAdapterContract("elevenlabs-voice", {
  definition: elevenlabsVoiceDefinition,
  env: {
    ELEVENLABS_API_KEY: "contract-test-key",
    ELEVENLABS_VOICE_ID: "ContractTestVoice01",
    // The default must be on the stock list, and ElevenLabs must call it premade (SNC1).
    ELEVENLABS_STOCK_VOICES: "ContractTestVoice01,ContractTestVoice02",
    ELEVENLABS_TRANSCRIBE: "on",
  },
  expectedHost: "api.elevenlabs.io",
  respond: (request) => {
    if (request.url.includes("/v1/speech-to-text")) {
      return Response.json({ text: "hello", language_code: "en", words: [] });
    }
    if (request.method === "GET" && request.url.includes("/v1/voices/")) {
      return Response.json({
        voice_id: "ContractTestVoice01",
        category: "premade",
      });
    }
    return new Response(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0]), {
      headers: { "content-type": "audio/ogg" },
    });
  },
  exercise: async (port, ctl) => {
    await port.transcribe(
      { audio: { bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/ogg" } },
      ctl
    );
    await port.speak({ text: "Your table is at eight." }, ctl);
  },
});
