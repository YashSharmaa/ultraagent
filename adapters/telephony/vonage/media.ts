/**
 * Vonage's WebSocket media stream, from its WebSockets guide (read 2026-11-14): the first
 * message is text, `{"event":"websocket:connected","content-type":"audio/l16;rate=16000", ...}`
 * with the headers the NCCO set; after it, binary messages of 16-bit linear PCM, about 20 ms
 * each, and the same back. Vonage asks that a call be ended through the API rather than by
 * closing the socket, so the seam's hang-up closes the socket only as a last resort.
 */
import { z } from "zod";
import { bytesToPcm16, chunkPcm, pcm16ToBytes } from "@core/ports/call-media";
import type { CallMediaSession, MediaBridge } from "@core/ports/call-media";

const connectedSchema = z.looseObject({
  event: z.literal("websocket:connected"),
  "content-type": z
    .string()
    .regex(/^audio\/l16;rate=(?:8000|16000|24000)$/u)
    .transform((value) => Number(value.slice(value.indexOf("=") + 1))),
  uuid: z.string().optional(),
  call: z.string().optional(),
});

function readConnected(text: string) {
  try {
    return connectedSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const vonageMediaBridge: MediaBridge = (socket, seam) => {
  let session: CallMediaSession | undefined;
  let rate = 16_000;
  let ended = false;
  return {
    onText(text) {
      if (session !== undefined) return;
      const connected = readConnected(text);
      if (connected === undefined) {
        socket.close();
        return;
      }
      rate = connected["content-type"];
      const frameSamples = rate / 50;
      session = seam.open({
        provider: "vonage",
        providerCallId: connected.uuid ?? connected.call ?? "",
        sampleRate: rate,
        speak(frame) {
          for (const chunk of chunkPcm(frame.pcm16, frameSamples)) {
            socket.sendBinary(pcm16ToBytes(chunk));
          }
        },
        hangUp() {
          socket.close();
        },
      });
    },
    onBinary(bytes) {
      // Audio before the connected message is not a call of ours.
      if (session === undefined) return;
      session.hear({ pcm16: bytesToPcm16(bytes), sampleRate: rate });
    },
    onClose() {
      if (ended) return;
      ended = true;
      session?.end("stream_closed");
    },
  };
};
