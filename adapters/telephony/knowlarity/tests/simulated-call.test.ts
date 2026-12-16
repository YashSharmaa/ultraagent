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
import { createKnowlarityTelephony } from "../port";
import { FakeKnowlarity, knowlarityEnv } from "./fake";

const now = Date.parse("2026-11-14T06:30:00Z");

describe("a simulated Knowlarity call", () => {
  it("rings the call agent's number, bridges the called party, streams audio to the voice seam, and ends cleanly from the agent's leg", async () => {
    const fake = new FakeKnowlarity();
    const wire = recordingFetch(fake.respond);
    const port = createKnowlarityTelephony(
      testDeps(knowlarityEnv, wire.fetch, now)
    );
    const placed = await port.dial(
      {
        to: "+919826000000",
        connectTo: { kind: "number", number: "+918039000000" },
        ringSeconds: 30,
        maxSeconds: 600,
        disclosure: opening,
      },
      testCtl("in")
    );
    const [call] = fake.calls;
    if (call === undefined) throw new Error("The fake has no call.");
    expect(placed).toEqual({ providerCallId: call.callId, status: "queued" });
    expect(call.body).toMatchObject({
      agent_number: "+918039000000",
      customer_number: "+919826000000",
    });

    // Knowlarity rings the first leg, the call agent's own number, which answers and speaks
    // the opening as the called party picks up.
    const agent = new FakeCallAgent();
    const leg = sipLeg(agent, "knowlarity", placed.providerCallId);
    const sent = tone(8000, 8000);
    leg.sendFromCallee(sent);

    // Knowlarity has no hang-up: the desk ends the agent's leg, and the bridge drops.
    await expect(
      port.hangUp(placed.providerCallId, testCtl("in"))
    ).rejects.toMatchObject({ code: "telephony.hangup_by_agent_leg" });
    agent.only().hangUp();
    expect(leg.byeFromAgent).toBe(true);
    expect(leg.up).toBe(false);
    const record = fake.record(call, "Connected");
    expect(port.verifyWebhook(record, now)).toBe(true);
    expect(port.readStatus(record)).toEqual({
      providerCallId: placed.providerCallId,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        {
          ...record,
          url: "https://agent.example.test/calls/knowlarity/status?token=guess",
        },
        now
      )
    ).toBe(false);
    expect(port.readStatus(fake.record(call, "Missed"))?.status).toBe(
      "no_answer"
    );
    expect(port.readStatus(fake.record(call, "Busy"))?.status).toBe("busy");

    expectCleanCall({
      agent,
      provider: "knowlarity",
      sent,
      calleeHeard: leg.heardByCallee(),
      lossy: true,
      endedWith: ["local_hangup"],
    });
  });

  it("takes only a number for the call agent's leg", async () => {
    const wire = recordingFetch(new FakeKnowlarity().respond);
    const port = createKnowlarityTelephony(
      testDeps(knowlarityEnv, wire.fetch, now)
    );
    await expect(
      port.dial(
        {
          to: "+919826000000",
          connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
          ringSeconds: 30,
          maxSeconds: 60,
        },
        testCtl("in")
      )
    ).rejects.toMatchObject({ code: "telephony.bad_target" });
    expect(wire.requests).toHaveLength(0);
  });
});
