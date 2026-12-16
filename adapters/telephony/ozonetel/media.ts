/**
 * KooKoo's bidirectional WebSocket, from its streaming page (read 2026-11-14). All JSON text:
 *
 * - `start`: `ucid`, `did` (our number), `call_id` (the caller), `x_headers`, `media`.
 * - `media` with `type: "media"`: `data.samples`, 16-bit integers at 8 kHz, 80 a packet (10 ms).
 *   The first packet after connecting says 16 kHz and 160 frames, and the docs say to drop it.
 * - `media` with `type: "dtmf"`: the key in `signal`, and no `data`.
 * - `stop`: the call ended.
 * - Back: `media` with a fresh `seqid` per packet and the same `data` shape; KooKoo acknowledges
 *   each with a `mark`. Commands: `{"command":"clearBuffer"}`, `{"command":"callDisconnect"}`.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { chunkPcm } from "@core/ports/call-media";
import type { CallMediaSession, MediaBridge } from "@core/ports/call-media";

const rate = 8000;
const packetSamples = 80;

const sample = z
  .number()
  .transform((value) => Math.max(-32_768, Math.min(32_767, Math.trunc(value))));
const messageSchema = z.union([
  z.looseObject({ event: z.literal("start"), ucid: z.string() }),
  z.looseObject({
    event: z.literal("media"),
    type: z.literal("media"),
    data: z.looseObject({ samples: z.array(sample), sampleRate: z.number() }),
  }),
  z.looseObject({
    event: z.literal("media"),
    type: z.literal("dtmf"),
    signal: z.union([z.string(), z.number()]).transform(String),
  }),
  z.looseObject({ event: z.literal("stop") }),
  z.looseObject({ event: z.literal("mark") }),
]);

function readMessage(text: string) {
  try {
    return messageSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const ozonetelMediaBridge: MediaBridge = (socket, seam) => {
  let session: CallMediaSession | undefined;
  let ucid = "";
  let firstMedia = true;
  let ended = false;
  function end(reason: "remote_hangup" | "local_hangup" | "stream_closed") {
    if (ended) return;
    ended = true;
    session?.end(reason);
  }
  return {
    onText(text) {
      const message = readMessage(text);
      if (message === undefined) return;
      if (message.event === "start") {
        if (session !== undefined) return;
        ucid = message.ucid;
        session = seam.open({
          provider: "ozonetel",
          providerCallId: ucid,
          sampleRate: rate,
          speak(frame) {
            for (const chunk of chunkPcm(frame.pcm16, packetSamples)) {
              socket.sendText(
                JSON.stringify({
                  event: "media",
                  type: "media",
                  ucid,
                  seqid: randomUUID(),
                  data: {
                    samples: Array.from(chunk),
                    bitsPerSample: 16,
                    sampleRate: rate,
                    channelCount: 1,
                    numberOfFrames: packetSamples,
                    type: "data",
                  },
                })
              );
            }
          },
          hangUp() {
            socket.sendText(JSON.stringify({ command: "callDisconnect" }));
            end("local_hangup");
          },
        });
        return;
      }
      if (session === undefined) return;
      if (message.event === "stop") {
        end("remote_hangup");
        return;
      }
      if (message.event !== "media") return;
      if (message.type === "dtmf") {
        session.key?.(message.signal);
        return;
      }
      // The documented first packet is 16 kHz and must be dropped.
      const drop = firstMedia && message.data.sampleRate === 16_000;
      firstMedia = false;
      if (drop) return;
      session.hear({
        pcm16: Int16Array.from(message.data.samples),
        sampleRate: rate,
      });
    },
    onBinary() {
      // KooKoo sends JSON text only.
    },
    onClose() {
      end("stream_closed");
    },
  };
};
