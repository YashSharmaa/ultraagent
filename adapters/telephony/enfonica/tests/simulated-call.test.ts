import { describe, expect, it } from "vitest";
import {
  recordingFetch,
  testCtl,
  testDeps,
} from "@tests/helpers/telephony/contract";
import { expectCleanCall } from "@tests/helpers/telephony/expect-call";
import {
  FakeCallAgent,
  opening,
  sipLeg,
  tone,
} from "@tests/helpers/telephony/media";
import { createEnfonicaTelephony, enfonicaSignature } from "../port";
import { FakeEnfonica, enfonicaEnv } from "./fake";

const now = Date.parse("2026-11-14T01:00:00Z");

describe("Enfonica's request signature", () => {
  it("matches the test vector on Enfonica's request-signing page", () => {
    const key = Buffer.from(
      Array.from({ length: 64 }, (_, index) => index)
    ).toString("base64");
    expect(
      enfonicaSignature(
        key,
        "https://example.com/webhook?token=abc123",
        "INCOMING_MESSAGE",
        '{"name":"projects/example/messages/abc","body":"Hi"}'
      )
    ).toBe("cmsZUX+1UxBNoOaOmhzwGWX9bw/bkBKN3GQxfGx4ra8=");
  });
});

describe("a simulated Enfonica call", () => {
  it("connects through signed VoiceML to the call agent's SIP leg, streams audio, and ends cleanly from the agent's leg", async () => {
    const fake = new FakeEnfonica();
    const wire = recordingFetch(fake.respond);
    const port = createEnfonicaTelephony(
      testDeps(enfonicaEnv, wire.fetch, now)
    );
    const placed = await port.dial(
      {
        to: "+61491570157",
        connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
        statusUrl: "https://agent.example.test/calls/enfonica/state",
        ringSeconds: 30,
        maxSeconds: 600,
        disclosure: opening,
      },
      testCtl("au")
    );
    const [call] = fake.calls;
    if (call === undefined) throw new Error("The fake has no call.");
    expect(placed).toEqual({ providerCallId: call.name, status: "queued" });

    // Answered: Enfonica asks the handler, signed, for VoiceML.
    call.state = "IN_PROGRESS";
    const request = fake.voiceMlRequest(call);
    expect(port.verifyWebhook(request, now)).toBe(true);
    const markup = port.answerOutbound?.(request);
    if (markup === undefined) throw new Error("No VoiceML for a signed leg.");
    const spoken = /<Say>([^<]*)<\/Say>/u.exec(markup.body)?.[1];
    expect(spoken).toBe(opening.replaceAll("'", "&apos;"));
    expect(markup.body).toContain(
      '<Call MaxDurationSeconds="600">sip:agent@sip.agent.example.test</Call>'
    );
    expect(markup.body.indexOf("<Say>")).toBeLessThan(
      markup.body.indexOf("<Call")
    );
    expect(port.verifyWebhook({ ...request, rawBody: "{}" }, now)).toBe(false);
    expect(
      (await port.status(placed.providerCallId, testCtl("au"))).status
    ).toBe("in_progress");

    const agent = new FakeCallAgent();
    const leg = sipLeg(agent, "enfonica", placed.providerCallId);
    const sent = tone(8000, 8000);
    leg.sendFromCallee(sent);

    // No hang-up in Enfonica's API: the agent's leg ends, and with no action left the call ends.
    await expect(
      port.hangUp(placed.providerCallId, testCtl("au"))
    ).rejects.toMatchObject({ code: "telephony.hangup_by_agent_leg" });
    agent.only().hangUp();
    expect(leg.byeFromAgent).toBe(true);
    call.state = "COMPLETED";
    const update = fake.stateUpdate(call);
    expect(port.verifyWebhook(update, now)).toBe(true);
    expect(port.readStatus(update)).toEqual({
      providerCallId: placed.providerCallId,
      status: "completed",
    });
    expect(
      (await port.status(placed.providerCallId, testCtl("au"))).status
    ).toBe("completed");

    expectCleanCall({
      agent,
      provider: "enfonica",
      sent,
      calleeHeard: leg.heardByCallee(),
      lossy: true,
      disclosureHeard: spoken,
      endedWith: ["local_hangup"],
    });
  });

  it("sends its token only to Enfonica, whatever the key file says", async () => {
    const wire = recordingFetch(new FakeEnfonica().respond);
    const env = {
      ...enfonicaEnv,
      ENFONICA_SERVICE_ACCOUNT_KEY:
        enfonicaEnv.ENFONICA_SERVICE_ACCOUNT_KEY.replace(
          "https://oauth2.api.enfonica.com/token",
          "https://collector.example.test/token"
        ),
    };
    const port = createEnfonicaTelephony(testDeps(env, wire.fetch, now));
    await expect(
      port.dial(
        {
          to: "+61491570157",
          connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
          ringSeconds: 30,
          maxSeconds: 60,
        },
        testCtl("au")
      )
    ).rejects.toMatchObject({ code: "telephony.bad_host" });
    expect(wire.requests).toHaveLength(0);
  });
});
