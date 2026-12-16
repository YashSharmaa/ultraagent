import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { fixtureText } from "@tests/helpers/registered-text";
import { elevenlabsCallAgentDefinition } from "./definition";

describeAdapterContract("elevenlabs-call-agent", {
  definition: elevenlabsCallAgentDefinition,
  env: {
    ELEVENLABS_API_KEY: "test-key",
    ELEVENLABS_AGENT_ID: "agent_1",
    ELEVENLABS_PHONE_NUMBER_ID: "phnum_1",
    CALL_TOOL_SECRET: "tool-secret",
    ELEVENLABS_WEBHOOK_SECRET: "hook-secret",
  },
  expectedHost: "api.elevenlabs.io",
  respond: () =>
    Response.json({
      success: true,
      message: "ok",
      conversation_id: "conv_1",
      callSid: "CA1",
    }),
  async exercise(port, ctl) {
    await port.start(
      {
        to: "+912240001234",
        via: "twilio",
        // The registry's words, as `callBrief` hands them (registry batch 6, PRG190).
        opening: fixtureText(
          "case-call-opening",
          "Hi, this is an AI assistant calling to book a table."
        ),
        instructions: fixtureText("case-call-brief", "Book a table."),
        language: "en",
        maxSeconds: 300,
        callRef: "ref_1",
      },
      ctl
    );
  },
});
