import { describe, expect, it } from "vitest";
import { z } from "zod";
import { chunkPcm } from "@core/ports/call-media";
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
import { ozonetelMediaBridge } from "../media";
import { createOzonetelTelephony } from "../port";
import { FakeOzonetel, ozonetelEnv } from "./fake";

// 12:00 in India.
const now = Date.parse("2026-11-14T06:30:00Z");
const request = {
  to: "+919876543210",
  connectTo: { kind: "stream", url: "wss://agent.example.test/media/ozonetel" },
  statusUrl: "https://agent.example.test/calls/ozonetel/status",
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: opening,
} as const;

describe("a simulated Ozonetel call", () => {
  it("connects to KooKoo's WebSocket, streams audio to the voice seam both ways, and hangs up cleanly", async () => {
    const fake = new FakeOzonetel();
    const wire = recordingFetch(fake.respond);
    const port = createOzonetelTelephony(
      testDeps(ozonetelEnv, wire.fetch, now)
    );
    const placed = await port.dial(request, testCtl("in"));
    const [call] = fake.calls;
    if (call === undefined) throw new Error("The fake has no call.");
    expect(placed.providerCallId).toBe(`${call.ucid}~9876543210`);
    expect(call.query.get("caller_id")).toBe("914000000000");

    // Answered: KooKoo runs the inline XML, the disclosure first, then the stream.
    const xml = call.query.get("extra_data") ?? "";
    const spoken = /<playtext>([^<]*)<\/playtext>/u.exec(xml)?.[1];
    expect(spoken).toBe(opening.replaceAll("'", "&apos;"));
    expect(xml).toContain(
      '<stream is_sip="true" url="wss://agent.example.test/media/ozonetel">524431</stream>'
    );
    expect(xml.indexOf("<playtext>")).toBeLessThan(xml.indexOf("<stream"));

    const agent = new FakeCallAgent();
    const socket = new FakeSocket();
    const bridge = ozonetelMediaBridge(socket, agent);
    bridge.onText(
      JSON.stringify({
        event: "start",
        type: "text",
        ucid: call.ucid,
        did: "914000000000",
        call_id: "919876543210",
        x_account: "serv_del",
        x_headers: "{}",
        media: {
          encoding: "PCM",
          sampleRate: 8000,
          channels: 1,
          bitsPerSample: 16,
        },
      })
    );
    // The first packet says 16 kHz with 160 frames, and the docs say to drop it.
    bridge.onText(
      JSON.stringify({
        event: "media",
        type: "media",
        ucid: call.ucid,
        data: {
          samples: Array.from({ length: 160 }, () => 999),
          bitsPerSample: 16,
          sampleRate: 16_000,
          channelCount: 1,
          numberOfFrames: 160,
          type: "data",
        },
      })
    );
    const sent = tone(8000, 8000);
    for (const frame of chunkPcm(sent, 80)) {
      bridge.onText(
        JSON.stringify({
          event: "media",
          type: "media",
          ucid: call.ucid,
          data: {
            samples: Array.from(frame),
            bitsPerSample: 16,
            sampleRate: 8000,
            channelCount: 1,
            numberOfFrames: 80,
            type: "data",
          },
        })
      );
    }
    bridge.onText(
      JSON.stringify({
        event: "media",
        type: "dtmf",
        ucid: call.ucid,
        signal: "5",
      })
    );
    expect(agent.only().keys).toEqual(["5"]);

    fake.onDisconnect = () => {
      bridge.onText(JSON.stringify({ event: "stop", ucid: call.ucid }));
    };
    await port.hangUp(placed.providerCallId, testCtl("in"));
    expect(call.ended).toBe(true);
    const record = fake.callback(call, {
      status: "answered",
      status_details: "NormalCallClearing",
      telco_code: "16",
      duration: "12",
    });
    expect(port.verifyWebhook(record, now)).toBe(true);
    expect(port.readStatus(record)).toEqual({
      providerCallId: placed.providerCallId,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        { ...record, url: record.url.replace(/token=[^&]+/u, "token=guess") },
        now
      )
    ).toBe(false);
    await expect(
      port.status(placed.providerCallId, testCtl("in"))
    ).rejects.toMatchObject({ code: "telephony.status_by_callback" });

    const outbound = z.looseObject({
      event: z.literal("media"),
      type: z.literal("media"),
      seqid: z.string(),
      data: z.looseObject({
        samples: z.array(z.number()),
        sampleRate: z.number(),
        numberOfFrames: z.number(),
      }),
    });
    const played = socket.texts.map((text) => outbound.parse(JSON.parse(text)));
    const seqids = new Set(played.map((message) => message.seqid));
    expect(seqids.size).toBe(played.length);
    for (const message of played) {
      expect(message).toMatchObject({
        event: "media",
        type: "media",
        data: { sampleRate: 8000, numberOfFrames: 80 },
      });
    }
    const calleeHeard = concat(
      played.map((message) => Int16Array.from(message.data.samples))
    );
    const { heardSamples } = expectCleanCall({
      agent,
      provider: "ozonetel",
      sent,
      calleeHeard,
      lossy: false,
      disclosureHeard: spoken,
      endedWith: ["remote_hangup"],
    });
    // The dropped 16 kHz packet never reached the agent.
    expect(heardSamples).toBe(sent.length);
  });

  it("asks KooKoo to end the call over the stream when the agent hangs up", () => {
    const agent = new FakeCallAgent();
    const socket = new FakeSocket();
    const bridge = ozonetelMediaBridge(socket, agent);
    bridge.onText(
      JSON.stringify({ event: "start", ucid: "21275806501458167" })
    );
    agent.only().hangUp();
    expect(socket.texts.at(-1)).toBe(
      JSON.stringify({ command: "callDisconnect" })
    );
    expect(agent.only().ended).toBe("local_hangup");
  });

  it("refuses a call outside KooKoo's hours or to a number outside India, before sending anything", async () => {
    const wire = recordingFetch(new FakeOzonetel().respond);
    // 22:00 in India.
    const late = createOzonetelTelephony(
      testDeps(ozonetelEnv, wire.fetch, Date.parse("2026-11-14T16:30:00Z"))
    );
    await expect(late.dial(request, testCtl("in"))).rejects.toMatchObject({
      code: "telephony.provider_hours",
    });
    const port = createOzonetelTelephony(
      testDeps(ozonetelEnv, wire.fetch, now)
    );
    await expect(
      port.dial({ ...request, to: "+14155550123" }, testCtl("in"))
    ).rejects.toMatchObject({ code: "telephony.bad_number" });
    expect(wire.requests).toHaveLength(0);
  });
});
