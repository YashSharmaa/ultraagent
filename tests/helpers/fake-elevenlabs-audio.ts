/**
 * A fake of ElevenLabs' audio-making endpoints (B5): text to speech, sound effects, music and voice
 * isolation, each read as ElevenLabs documents it (JSON or multipart, `xi-api-key`, `output_format`
 * in the query) and answered with an MP3 built here, frame by frame, of the length asked for. Each
 * answer carries a tag of the vendor's own in front, which the label must take off. Nothing in it
 * is anyone's voice: the frames hold silence. A voice's record (`GET /v1/voices/{id}`), which the
 * adapter reads before it first speaks in a voice (SNC1), answers `premade` for any id, and is
 * kept apart in `voiceReads`, so `seen` holds the same calls it held before that read existed.
 */
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";

/** One MPEG-1 Layer III frame header: 128 kbps, 44.1 kHz, no padding, so 417 bytes a frame. */
const frameHeader = [0xff, 0xfb, 0x90, 0x64] as const;
const frameBytes = 417;
const frameSeconds = 1152 / 44_100;

/** An ID3v2.3 tag holding one Latin-1 title, as a vendor or an old file might carry. */
export function vendorTag(title: string) {
  const text = Buffer.from(`\u0000${title}`, "latin1");
  const frame = Buffer.alloc(10 + text.length);
  frame.write("TIT2", 0, "latin1");
  frame.writeUInt32BE(text.length, 4);
  text.copy(frame, 10);
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  const size = frame.length;
  header[6] = (size >> 21) & 0x7f;
  header[7] = (size >> 14) & 0x7f;
  header[8] = (size >> 7) & 0x7f;
  header[9] = size & 0x7f;
  return new Uint8Array(Buffer.concat([header, frame]));
}

/** An MP3 of silence this many seconds long, optionally with a vendor's tag in front. */
export function silentMp3(seconds: number, tagTitle?: string) {
  const frames = Math.max(1, Math.round(seconds / frameSeconds));
  const audio = Buffer.alloc(frames * frameBytes);
  for (let at = 0; at < frames; at += 1)
    audio.set(frameHeader, at * frameBytes);
  return new Uint8Array(
    tagTitle === undefined ? audio : Buffer.concat([vendorTag(tagTitle), audio])
  );
}

interface SeenAudioCall {
  readonly url: URL;
  readonly headers: Headers;
  readonly json?: JsonObject | undefined;
  readonly form?: FormData | undefined;
}

export interface FakeAudioOptions {
  /** Seconds of speech per character read; ElevenLabs reads about 15 characters a second. */
  readonly secondsPerChar?: number;
  /** How long a cleaned recording comes back. */
  readonly cleanedSeconds?: number;
  /** Answers instead, by path, for a test of what a bad answer does. */
  readonly override?: (call: SeenAudioCall) => Response | undefined;
  /** The category a voice's record answers; ElevenLabs' library voices are `premade`. */
  readonly voiceCategory?: string;
}

/** The fields each endpoint is asked for, as ElevenLabs names them. */
const bodySchema = z.looseObject({
  text: z.string().optional(),
  duration_seconds: z.number().optional(),
  music_length_ms: z.number().optional(),
});

const mp3 = (bytes: Uint8Array) =>
  new Response(Buffer.from(bytes), {
    headers: { "content-type": "audio/mpeg" },
  });

/** A fetch for ElevenLabs' hosts alone, recording each call; anything else is refused. */
export function fakeElevenlabsAudio(options: FakeAudioOptions = {}) {
  const seen: SeenAudioCall[] = [];
  const voiceReads: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (!url.hostname.endsWith("elevenlabs.io")) {
      throw new Error(
        `The fake ElevenLabs answers nothing else: ${url.hostname}`
      );
    }
    const voiceRecord = /^\/v1\/voices\/([^/]+)$/u.exec(url.pathname);
    if (request.method === "GET" && voiceRecord) {
      if (request.headers.get("xi-api-key") === null)
        return new Response("", { status: 401 });
      const id = decodeURIComponent(voiceRecord[1] ?? "");
      voiceReads.push(id);
      return Response.json({
        voice_id: id,
        name: "A stock voice",
        category: options.voiceCategory ?? "premade",
      });
    }
    const type = request.headers.get("content-type") ?? "";
    const call: SeenAudioCall = type.startsWith("multipart/")
      ? { url, headers: request.headers, form: await request.formData() }
      : {
          url,
          headers: request.headers,
          json: jsonObjectSchema.parse(await request.json()),
        };
    seen.push(call);
    const overridden = options.override?.(call);
    if (overridden) return overridden;
    if (request.headers.get("xi-api-key") === null)
      return new Response("", { status: 401 });
    const body = bodySchema.parse(call.json ?? {});
    if (url.pathname.startsWith("/v1/text-to-speech/")) {
      const chars = body.text?.length ?? 0;
      return mp3(
        silentMp3(chars * (options.secondsPerChar ?? 1 / 15), "Vendor speech")
      );
    }
    if (url.pathname === "/v1/sound-generation") {
      return mp3(silentMp3(body.duration_seconds ?? 5, "Vendor effect"));
    }
    if (url.pathname === "/v1/music") {
      return mp3(
        silentMp3((body.music_length_ms ?? 30_000) / 1000, "Vendor music")
      );
    }
    if (url.pathname === "/v1/audio-isolation") {
      return mp3(silentMp3(options.cleanedSeconds ?? 5, "Vendor isolated"));
    }
    return new Response(JSON.stringify({ detail: "not found" }), {
      status: 404,
    });
  };
  return { fetch: fakeFetch, seen, voiceReads };
}
