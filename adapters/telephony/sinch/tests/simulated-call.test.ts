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
import { createSinchTelephony } from "../port";
import { FakeSinch, sinchEnv } from "./fake";

const now = Date.parse("2026-11-14T18:00:00Z");

describe("a simulated Sinch call", () => {
  it("connects the call agent's SIP leg and the called party in one conference, streams audio, and hangs up cleanly", async () => {
    const fake = new FakeSinch();
    const wire = recordingFetch(fake.respond);
    const port = createSinchTelephony(testDeps(sinchEnv, wire.fetch, now));
    const placed = await port.dial(
      {
        to: "+14155550123",
        connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
        ringSeconds: 30,
        maxSeconds: 600,
        disclosure: opening,
      },
      testCtl()
    );
    const [agentLeg, calleeLeg] = fake.legs;
    if (agentLeg === undefined || calleeLeg === undefined)
      throw new Error("Two legs expected.");
    expect(agentLeg.body.destination).toEqual({
      type: "sip",
      endpoint: "agent@sip.agent.example.test",
    });
    expect(calleeLeg.body.destination).toEqual({
      type: "number",
      endpoint: "+14155550123",
    });
    expect(calleeLeg.body.conferenceId).toBe(agentLeg.body.conferenceId);
    expect(calleeLeg.body.greeting).toBe(opening);
    expect(placed.providerCallId).toBe(
      `${calleeLeg.callId}~${calleeLeg.body.conferenceId}`
    );

    // Both legs answer; the conference carries audio between the called party and the agent.
    agentLeg.result = "ANSWERED";
    calleeLeg.result = "ANSWERED";
    const agent = new FakeCallAgent();
    const leg = sipLeg(agent, "sinch", placed.providerCallId);
    fake.onKick = () => {
      leg.bye();
    };
    const sent = tone(8000, 8000);
    leg.sendFromCallee(sent);
    expect((await port.status(placed.providerCallId, testCtl())).status).toBe(
      "in_progress"
    );

    await port.hangUp(placed.providerCallId, testCtl());
    expect(fake.kicked).toEqual([calleeLeg.body.conferenceId]);
    expect(leg.up).toBe(false);
    expect((await port.status(placed.providerCallId, testCtl())).status).toBe(
      "completed"
    );
    const hook = fake.dice(calleeLeg, now);
    expect(port.verifyWebhook(hook, now)).toBe(true);
    expect(port.readStatus(hook)).toEqual({
      providerCallId: placed.providerCallId,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        { ...hook, rawBody: hook.rawBody.replace("ANSWERED", "BUSY") },
        now
      )
    ).toBe(false);
    expect(port.verifyWebhook(hook, now + 11 * 60_000)).toBe(false);

    expectCleanCall({
      agent,
      provider: "sinch",
      sent,
      calleeHeard: leg.heardByCallee(),
      lossy: true,
      disclosureHeard: calleeLeg.body.greeting,
      endedWith: ["remote_hangup"],
    });
  });

  it("ends the agent's leg when the called party's callout fails", async () => {
    const fake = new FakeSinch();
    let callouts = 0;
    const wire = recordingFetch((request) => {
      if (request.method === "POST") {
        callouts += 1;
        if (callouts === 2) return new Response("", { status: 503 });
      }
      return fake.respond(request);
    });
    const port = createSinchTelephony(testDeps(sinchEnv, wire.fetch, now));
    await expect(
      port.dial(
        {
          to: "+14155550123",
          connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
          ringSeconds: 30,
          maxSeconds: 60,
        },
        testCtl()
      )
    ).rejects.toMatchObject({ code: "telephony.status", retryable: true });
    expect(fake.kicked).toHaveLength(1);
  });
});
