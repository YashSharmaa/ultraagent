/**
 * Bandwidth's bidirectional media stream, from its `StartStream` page (read 2026-11-14): JSON
 * text messages. `start` once, with `metadata.callId` and each track's `mediaFormat`; `media`
 * with base64 mu-law at 8 kHz in `payload`; `stop` at the end. Back: `playAudio` with
 * `media.contentType` `audio/pcmu` and a base64 `payload`, sent as is.
 */
import { z } from "zod";
import { chunkPcm, muLawDecode, muLawEncode } from "@core/ports/call-media";
import type { CallMediaSession, MediaBridge } from "@core/ports/call-media";

const rate = 8000;
const frameSamples = rate / 50;

const metadataSchema = z.looseObject({
  callId: z.string(),
  tracks: z.array(
    z.looseObject({
      name: z.string(),
      // Bandwidth documents mu-law as the only encoding; anything else is not ours to read.
      mediaFormat: z.looseObject({
        encoding: z.string().regex(/^audio\/pcmu$/iu),
      }),
    })
  ),
});
const messageSchema = z.discriminatedUnion("eventType", [
  z.looseObject({ eventType: z.literal("start"), metadata: metadataSchema }),
  z.looseObject({
    eventType: z.literal("media"),
    track: z.string().optional(),
    payload: z.string(),
  }),
  z.looseObject({ eventType: z.literal("stop") }),
]);

function readMessage(text: string) {
  try {
    return messageSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const bandwidthMediaBridge: MediaBridge = (socket, seam) => {
  let session: CallMediaSession | undefined;
  let ended = false;
  function end(reason: "remote_hangup" | "stream_closed") {
    if (ended) return;
    ended = true;
    session?.end(reason);
  }
  return {
    onText(text) {
      const message = readMessage(text);
      if (message === undefined) {
        // A start we cannot read means a stream we cannot carry.
        if (session === undefined) socket.close();
        return;
      }
      if (message.eventType === "start") {
        if (session !== undefined) return;
        session = seam.open({
          provider: "bandwidth",
          providerCallId: message.metadata.callId,
          sampleRate: rate,
          speak(frame) {
            for (const chunk of chunkPcm(frame.pcm16, frameSamples)) {
              socket.sendText(
                JSON.stringify({
                  eventType: "playAudio",
                  media: {
                    contentType: "audio/pcmu",
                    payload: Buffer.from(muLawEncode(chunk)).toString("base64"),
                  },
                })
              );
            }
          },
          hangUp() {
            socket.close();
          },
        });
        return;
      }
      if (session === undefined) return;
      if (message.eventType === "media") {
        if (message.track !== undefined && message.track !== "inbound") return;
        session.hear({
          pcm16: muLawDecode(Buffer.from(message.payload, "base64")),
          sampleRate: rate,
        });
        return;
      }
      end("remote_hangup");
    },
    onBinary() {
      // Bandwidth sends text only.
    },
    onClose() {
      end("stream_closed");
    },
  };
};
