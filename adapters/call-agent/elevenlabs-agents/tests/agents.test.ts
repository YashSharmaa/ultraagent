import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fakeTelephony } from "@tests/helpers/fake-telephony";
import { fixtureText } from "@tests/helpers/registered-text";
import { elevenlabsCallAgentDefinition } from "../definition";
import { outboundPath, toolSpec } from "../port";

const env = {
  ELEVENLABS_API_KEY: "test-key",
  ELEVENLABS_AGENT_ID: "agent_1",
  ELEVENLABS_PHONE_NUMBER_ID: "phnum_1",
  CALL_TOOL_SECRET: "tool-secret",
  ELEVENLABS_WEBHOOK_SECRET: "hook-secret",
};
const request = {
  to: "+912240001234",
  via: "twilio" as const,
  // The registry's words, as `callBrief` hands them (registry batch 6, PRG190).
  opening: fixtureText(
    "case-call-opening",
    "Hi, this is Ada, an AI assistant calling on behalf of Priya."
  ),
  instructions: fixtureText("case-call-brief", "Book a table."),
  language: "en",
  maxSeconds: 300,
  callRef: "ref_1",
};

describe("ElevenLabs agents on the phone", () => {
  it("is off until the agent, its number and both secrets exist", () => {
    expect(
      elevenlabsCallAgentDefinition.availability({ ELEVENLABS_API_KEY: "k" })
    ).toMatchObject({
      available: false,
      missingEnv: [
        "ELEVENLABS_AGENT_ID",
        "ELEVENLABS_PHONE_NUMBER_ID",
        "CALL_TOOL_SECRET",
        "ELEVENLABS_WEBHOOK_SECRET",
      ],
    });
  });

  it("goes out through Twilio's and Exotel's own integrations and the SIP trunk for the rest", () => {
    expect(outboundPath("twilio")).toBe("/v1/convai/twilio/outbound-call");
    expect(outboundPath("exotel")).toBe("/v1/convai/exotel/outbound-call");
    for (const via of ["plivo", "telnyx", "sip-trunk"] as const) {
      expect(outboundPath(via)).toBe("/v1/convai/sip-trunk/outbound-call");
    }
  });

  it("starts a call with the opening, brief and language overridden, the call reference, and recording off", async () => {
    const fake = fakeTelephony(() =>
      Response.json({
        success: true,
        message: "ok",
        conversation_id: "conv_1",
        callSid: "CA1",
      })
    );
    const port = elevenlabsCallAgentDefinition.create(fake.deps(env));
    expect(await port.start(request, fake.ctl)).toEqual({
      conversationId: "conv_1",
      providerCallId: "CA1",
    });
    expect(fake.seen[0]?.url.href).toBe(
      "https://api.elevenlabs.io/v1/convai/twilio/outbound-call"
    );
    expect(fake.seen[0]?.json).toEqual({
      agent_id: "agent_1",
      agent_phone_number_id: "phnum_1",
      to_number: "+912240001234",
      conversation_initiation_client_data: {
        conversation_config_override: {
          agent: {
            first_message: request.opening.text,
            language: "en",
            prompt: { prompt: "Book a table." },
          },
          conversation: { max_duration_seconds: 300 },
        },
        dynamic_variables: { call_ref: "ref_1" },
      },
      call_recording_enabled: false,
      telephony_call_config: {
        ringing_timeout_secs: 40,
        twilio_call_recording_enabled: false,
      },
    });
  });

  it("will not start a call whose opening does not say it is an AI", async () => {
    const fake = fakeTelephony(() => Response.json({}));
    const port = elevenlabsCallAgentDefinition.create(fake.deps(env));
    await expect(
      port.start(
        {
          ...request,
          opening: fixtureText(
            "case-call-opening-no-ai",
            "Hi, this is Ada calling for Priya."
          ),
        },
        fake.ctl
      )
    ).rejects.toMatchObject({ code: "calls.no_opening" });
    expect(fake.seen).toEqual([]);
  });

  it("reads a conversation's turns and tool calls, and deletes it", async () => {
    const fake = fakeTelephony((seen) =>
      seen.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            status: "done",
            transcript: [
              { role: "agent", message: "Hi", time_in_call_secs: 0 },
              {
                role: "user",
                message: "8:30?",
                time_in_call_secs: 4,
                tool_calls: [
                  {
                    tool_name: "check_with_approval",
                    params_as_json: '{"action":"confirm_booking"}',
                  },
                ],
              },
            ],
            metadata: {
              call_duration_secs: 42,
              termination_reason: "end_call tool was called.",
            },
          })
    );
    const port = elevenlabsCallAgentDefinition.create(fake.deps(env));
    const conversation = await port.conversation("conv_1", fake.ctl);
    expect(conversation).toMatchObject({
      status: "done",
      durationSeconds: 42,
      turns: [
        { speaker: "agent", text: "Hi" },
        {
          speaker: "other",
          text: "8:30?",
          toolCalls: [
            {
              name: "check_with_approval",
              params: { action: "confirm_booking" },
            },
          ],
        },
      ],
    });
    await port.forget("conv_1", fake.ctl);
    expect(fake.seen[1]).toMatchObject({ method: "DELETE" });
    await expect(
      port.conversation("../agents", fake.ctl)
    ).rejects.toMatchObject({ code: "calls.bad_id" });
  });

  it("checks the tool's shared secret and the post-call signature with its 30-minute window", () => {
    const port = elevenlabsCallAgentDefinition.create(
      fakeTelephony(() => new Response()).deps(env)
    );
    const hook = {
      url: "https://x",
      method: "POST",
      headers: { "x-call-tool-secret": "tool-secret" },
      rawBody: "{}",
    };
    expect(port.verifyToolCall(hook)).toBe(true);
    expect(
      port.verifyToolCall({
        ...hook,
        headers: { "x-call-tool-secret": "tool-secreT" },
      })
    ).toBe(false);
    const now = 1_763_000_000_000;
    const t = String(now / 1000);
    const rawBody = '{"type":"post_call_transcription"}';
    const v0 = createHmac("sha256", "hook-secret")
      .update(`${t}.${rawBody}`)
      .digest("hex");
    const signed = {
      url: "https://x",
      method: "POST",
      headers: { "elevenlabs-signature": `t=${t},v0=${v0}` },
      rawBody,
    };
    expect(port.verifyPostCall(signed, now)).toBe(true);
    expect(port.verifyPostCall(signed, now + 31 * 60_000)).toBe(false);
    expect(port.verifyPostCall({ ...signed, rawBody: "{}" }, now)).toBe(false);
  });

  it("gives the setup script one tool that sends the call reference and the shared secret", () => {
    const spec = toolSpec("https://agent.example/calls/tool");
    expect(spec.tool_config.name).toBe("check_with_approval");
    expect(spec.tool_config.api_schema.request_body_schema.required).toEqual([
      "call_ref",
      "action",
    ]);
    expect(Object.keys(spec.tool_config.api_schema.request_headers)).toEqual([
      "x-call-tool-secret",
    ]);
  });
});
