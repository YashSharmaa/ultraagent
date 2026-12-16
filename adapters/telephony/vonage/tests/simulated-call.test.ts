import { describe, expect, it } from "vitest";
import { bytesToPcm16, chunkPcm, pcm16ToBytes } from "@core/ports/call-media";
import {
  recordingFetch,
  testCtl,
  testDeps,
} from "@tests/helpers/telephony/contract";
import { expectCleanCall } from "@tests/helpers/telephony/expect-call";
import {
  FakeCallAgent,
  FakeSocket,
  concat,
  opening,
  tone,
} from "@tests/helpers/telephony/media";
import { vonageMediaBridge } from "../media";
import { createVonageTelephony } from "../port";
import { FakeVonage, vonageEnv } from "./fake";

const now = Date.parse("2026-11-14T18:00:00Z");

describe("a simulated Vonage call", () => {
  it("connects, streams audio to the voice seam both ways, and hangs up cleanly", async () => {
    const fake = new FakeVonage();
    const wire = recordingFetch(fake.respond);
    const port = createVonageTelephony(testDeps(vonageEnv, wire.fetch, now));
    const placed = await port.dial(
      {
        to: "+14155550123",
        connectTo: {
          kind: "stream",
          url: "wss://agent.example.test/media/vonage",
        },
        statusUrl: "https://agent.example.test/calls/vonage/status",
        ringSeconds: 30,
        maxSeconds: 600,
        disclosure: opening,
      },
      testCtl()
    );
    expect(placed.status).toBe("queued");
    const call = fake.calls.get(placed.providerCallId);
    if (call === undefined) throw new Error("The fake has no such call.");
    expect(call.body.to[0]?.number).toBe("14155550123");

    // Answered: Vonage runs the NCCO, the talk first, then the WebSocket connect.
    call.status = "answered";
    const [talk, connect] = call.body.ncco;
    expect(talk).toEqual({ action: "talk", text: opening });
    const endpoint = connect?.endpoint?.[0];
    expect(endpoint).toMatchObject({
      type: "websocket",
      uri: "wss://agent.example.test/media/vonage",
      "content-type": "audio/l16;rate=16000",
    });

    const agent = new FakeCallAgent();
    const socket = new FakeSocket();
    const bridge = vonageMediaBridge(socket, agent);
    bridge.onText(
      JSON.stringify({
        event: "websocket:connected",
        "content-type": "audio/l16;rate=16000",
      })
    );
    const sent = tone(16_000, 16_000);
    for (const frame of chunkPcm(sent, 320))
      bridge.onBinary(pcm16ToBytes(frame));
    expect((await port.status(placed.providerCallId, testCtl())).status).toBe(
      "in_progress"
    );

    // Our side hangs up through the API, as Vonage asks; Vonage then closes the socket.
    await port.hangUp(placed.providerCallId, testCtl());
    socket.close();
    bridge.onClose();
    const hook = fake.webhook(call, now);
    expect(port.verifyWebhook(hook, now)).toBe(true);
    expect(port.readStatus(hook)).toEqual({
      providerCallId: placed.providerCallId,
      status: "completed",
    });
    // A webhook whose body was altered after signing is refused.
    expect(
      port.verifyWebhook(
        { ...hook, rawBody: hook.rawBody.replace("completed", "busy") },
        now
      )
    ).toBe(false);
    // A replay ten minutes later is refused.
    expect(port.verifyWebhook(hook, now + 10 * 60_000)).toBe(false);

    const calleeHeard = concat(
      socket.binaries.map((bytes) => bytesToPcm16(bytes))
    );
    for (const bytes of socket.binaries) expect(bytes.byteLength).toBe(640);
    expectCleanCall({
      agent,
      provider: "vonage",
      sent,
      calleeHeard,
      lossy: false,
      disclosureHeard: talk?.text,
      endedWith: ["stream_closed"],
    });
  });

  it("refuses a target it cannot reach before sending anything", async () => {
    const wire = recordingFetch(new FakeVonage().respond);
    const port = createVonageTelephony(testDeps(vonageEnv, wire.fetch, now));
    await expect(
      port.dial(
        {
          to: "+14155550123",
          connectTo: { kind: "stream", url: "ws://plain.example.test" },
          ringSeconds: 30,
          maxSeconds: 60,
        },
        testCtl()
      )
    ).rejects.toMatchObject({ code: "telephony.bad_target" });
    expect(wire.requests).toHaveLength(0);
  });
});
