import { describe, expect, it } from "vitest";
import { z } from "zod";
import { chunkPcm, muLawDecode, muLawEncode } from "@core/ports/call-media";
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
import { bandwidthMediaBridge } from "../media";
import { createBandwidthTelephony } from "../port";
import { FakeBandwidth, bandwidthEnv } from "./fake";

const now = Date.parse("2026-11-14T18:00:00Z");

function bxml(body: string, tag: string) {
  return new RegExp(`<${tag}[^>]*?(?:/>|>([^<]*)</${tag}>)`, "u").exec(body);
}

describe("a simulated Bandwidth call", () => {
  it("connects through the answer URL's BXML, streams audio to the voice seam both ways, and hangs up cleanly", async () => {
    const fake = new FakeBandwidth();
    const wire = recordingFetch(fake.respond);
    const port = createBandwidthTelephony(
      testDeps(bandwidthEnv, wire.fetch, now)
    );
    const placed = await port.dial(
      {
        to: "+19195550123",
        connectTo: {
          kind: "stream",
          url: "wss://agent.example.test/media/bandwidth",
        },
        statusUrl: "https://agent.example.test/calls/bandwidth/status",
        ringSeconds: 30,
        maxSeconds: 600,
        disclosure: opening,
      },
      testCtl()
    );
    const call = fake.calls.get(placed.providerCallId);
    if (call === undefined) throw new Error("The fake has no such call.");

    // Answered: Bandwidth asks the answer URL, with the call's credentials, for BXML.
    call.state = "answered";
    const answer = fake.callback(call, call.body.answerUrl, {
      eventType: "answer",
    });
    expect(port.verifyWebhook(answer, now)).toBe(true);
    const markup = port.answerOutbound?.(answer);
    if (markup === undefined) throw new Error("No BXML for a signed leg.");
    expect(markup.contentType).toBe("application/xml");
    const spoken = bxml(markup.body, "SpeakSentence")?.[1];
    expect(spoken).toBe(opening.replaceAll("'", "&apos;"));
    expect(markup.body.indexOf("<SpeakSentence>")).toBeLessThan(
      markup.body.indexOf("<StartStream")
    );
    expect(markup.body).toContain(
      'destination="wss://agent.example.test/media/bandwidth" mode="bidirectional"'
    );
    // The same URL with its leg altered gets no BXML.
    const tampered = {
      ...answer,
      url: answer.url.replace(/legsig=[^&]+/u, "legsig=AAAA"),
    };
    expect(port.answerOutbound?.(tampered)).toBeUndefined();

    const agent = new FakeCallAgent();
    const socket = new FakeSocket();
    const bridge = bandwidthMediaBridge(socket, agent);
    const metadata = {
      accountId: bandwidthEnv.BANDWIDTH_ACCOUNT_ID,
      callId: call.callId,
      streamId: "s-1",
      streamName: "agent",
      tracks: [
        {
          name: "inbound",
          mediaFormat: { encoding: "audio/PCMU", sampleRate: 8000 },
        },
      ],
    };
    bridge.onText(JSON.stringify({ eventType: "start", metadata }));
    const sent = tone(8000, 8000);
    chunkPcm(sent, 160).forEach((frame, index) => {
      bridge.onText(
        JSON.stringify({
          eventType: "media",
          track: "inbound",
          sequenceNumber: String(index + 1),
          payload: Buffer.from(muLawEncode(frame)).toString("base64"),
        })
      );
    });
    expect((await port.status(placed.providerCallId, testCtl())).status).toBe(
      "in_progress"
    );

    fake.onHangUp = () => {
      bridge.onText(JSON.stringify({ eventType: "stop", metadata }));
    };
    await port.hangUp(placed.providerCallId, testCtl());
    const ended = fake.callback(call, call.body.disconnectUrl ?? "", {
      eventType: "disconnect",
      cause: "hangup",
    });
    expect(port.verifyWebhook(ended, now)).toBe(true);
    expect(port.readStatus(ended)).toEqual({
      providerCallId: placed.providerCallId,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        {
          ...ended,
          headers: {
            ...ended.headers,
            authorization: "Basic d3Jvbmc6d3Jvbmc=",
          },
        },
        now
      )
    ).toBe(false);
    expect((await port.status(placed.providerCallId, testCtl())).status).toBe(
      "completed"
    );

    const playAudio = z.looseObject({
      eventType: z.literal("playAudio"),
      media: z.looseObject({
        contentType: z.literal("audio/pcmu"),
        payload: z.string(),
      }),
    });
    const played = socket.texts.map((text) =>
      playAudio.parse(JSON.parse(text))
    );
    for (const message of played) {
      expect(message.eventType).toBe("playAudio");
      expect(message.media.contentType).toBe("audio/pcmu");
    }
    const calleeHeard = concat(
      played.map((message) =>
        muLawDecode(Buffer.from(message.media.payload, "base64"))
      )
    );
    expectCleanCall({
      agent,
      provider: "bandwidth",
      sent,
      calleeHeard,
      lossy: true,
      disclosureHeard: spoken,
      endedWith: ["remote_hangup"],
    });
    expect(agent.only().providerCallId).toBe(placed.providerCallId);
    expect(fake.tokens).toBe(1);
  });
});
