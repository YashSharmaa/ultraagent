/**
 * What the made-media lane (`scripts/e2e-made.ts`) draws, hears and measures on this machine, with its
 * own FFmpeg, ffprobe and Tesseract: six made-up stills, the fake sound vendor's tones, and what a
 * file that reached the fake Bot API holds. Nothing here is anyone's picture or voice: every still
 * is coloured boxes drawn by FFmpeg, and every sound is a sine tone.
 *
 * The fake vendor speaks in a 1 kHz tone and makes music as a 220 Hz tone 14 dB louder than the
 * voice, as a vendor's song is mastered louder than a narration (decision SNY1), so a bed that is
 * not brought down under the voice shows in the bands. Its speech-to-text gives the words of the
 * last thing it spoke, spread evenly over its length, so captions are timed from a transcript.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** The voice's tone and the bed's, far enough apart for a band each. */
export const voiceHz = 1000;
export const bedHz = 220;
/** The voice's amplitude, and the bed's, about 14 dB louder. */
const voiceAmplitude = 0.12;
const bedAmplitude = 0.6;

function ffmpeg(args: readonly string[]) {
  const ran = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], {
    maxBuffer: 256 * 1024 * 1024,
  });
  if (ran.status !== 0)
    throw new Error(`ffmpeg failed: ${ran.stderr.toString().slice(-400)}`);
}

/** Six stills of coloured boxes, each a JPEG of its own colours, made up here. */
export function drawnStills(folder: string): readonly Uint8Array[] {
  mkdirSync(folder, { recursive: true });
  const colours = [
    ["0x2e86de", "0xf6b93b"],
    ["0x10ac84", "0xee5253"],
    ["0x8854d0", "0xfed330"],
    ["0xfa8231", "0x0fb9b1"],
    ["0x4b6584", "0xfc5c65"],
    ["0x20bf6b", "0x45aaf2"],
  ] as const;
  return colours.map(([ground, box], at) => {
    const path = join(folder, `still-${String(at + 1)}.jpg`);
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      `color=c=${ground}:s=1200x900:d=1`,
      "-vf",
      `drawbox=x=${String(150 + at * 60)}:y=200:w=500:h=420:color=${box}:t=fill,drawbox=x=80:y=720:w=1040:h=60:color=white@0.7:t=fill`,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      path,
    ]);
    return new Uint8Array(readFileSync(path));
  });
}

/** A sine tone as an MP3 of this length, drawn by FFmpeg. */
function toneMp3(
  folder: string,
  name: string,
  hz: number,
  amplitude: number,
  seconds: number
) {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${String(hz)}:sample_rate=44100:duration=${seconds.toFixed(2)}`,
    "-af",
    `volume=${String(amplitude)}`,
    "-ac",
    "1",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "96k",
    path,
  ]);
  return new Uint8Array(readFileSync(path));
}

/** Calls the fake vendor took, by kind, for the scenarios to count. */
interface VendorCalls {
  speech: number;
  transcripts: number;
  music: number;
  effects: number;
  /** Calls answered with a failure on purpose. */
  failed: number;
}

const speechBody = z.looseObject({ text: z.string().optional() });
const soundBody = z.looseObject({
  duration_seconds: z.number().optional(),
  music_length_ms: z.number().optional(),
});

function mp3(bytes: Uint8Array) {
  return new Response(Buffer.from(bytes), {
    headers: { "content-type": "audio/mpeg" },
  });
}

/** ElevenLabs reads about 15 characters a second. */
const secondsPerChar = 1 / 15;

/**
 * The fake sound vendor on ElevenLabs' wire (paths, `xi-api-key`, JSON or multipart), answering
 * with tones of the length asked. `failMusic` makes every music call fail, as a vendor that falls
 * over mid-video does, while speech still works.
 */
export function fakeSoundVendor(folder: string) {
  const calls: VendorCalls = {
    speech: 0,
    transcripts: 0,
    music: 0,
    effects: 0,
    failed: 0,
  };
  const state = { failMusic: false, lastSpoken: "", lastSeconds: 0 };
  let made = 0;
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.headers.get("xi-api-key") === null)
      return new Response("", { status: 401 });
    const voice = /^\/v1\/voices\/([^/]+)$/u.exec(url.pathname);
    if (request.method === "GET" && voice) {
      return Response.json({
        voice_id: decodeURIComponent(voice[1] ?? ""),
        name: "A stock voice",
        category: "premade",
      });
    }
    made += 1;
    if (url.pathname.startsWith("/v1/text-to-speech/")) {
      calls.speech += 1;
      const text = speechBody.parse(await request.json()).text ?? "";
      const seconds = Math.max(1, text.length * secondsPerChar);
      state.lastSpoken = text;
      state.lastSeconds = seconds;
      return mp3(
        toneMp3(
          folder,
          `speech-${String(made)}.mp3`,
          voiceHz,
          voiceAmplitude,
          seconds
        )
      );
    }
    if (url.pathname === "/v1/speech-to-text") {
      calls.transcripts += 1;
      await request.arrayBuffer();
      const words = state.lastSpoken.split(/\s+/u).filter(Boolean);
      const each = state.lastSeconds / Math.max(1, words.length);
      return Response.json({
        text: state.lastSpoken,
        language_code: "en",
        language_probability: 0.99,
        audio_duration_secs: state.lastSeconds,
        transcription_id: `made-lane-${String(made)}`,
        words: words.map((word, at) => ({
          text: word,
          type: "word",
          logprob: -0.05,
          start: at * each,
          end: (at + 0.9) * each,
          speaker_id: "speaker_0",
        })),
      });
    }
    if (url.pathname === "/v1/music") {
      calls.music += 1;
      const asked = soundBody.parse(await request.json());
      if (state.failMusic) {
        calls.failed += 1;
        return Response.json(
          { detail: { status: "internal_error" } },
          { status: 500 }
        );
      }
      return mp3(
        toneMp3(
          folder,
          `music-${String(made)}.mp3`,
          bedHz,
          bedAmplitude,
          (asked.music_length_ms ?? 30_000) / 1000
        )
      );
    }
    if (url.pathname === "/v1/sound-generation") {
      calls.effects += 1;
      const asked = soundBody.parse(await request.json());
      return mp3(
        toneMp3(
          folder,
          `effect-${String(made)}.mp3`,
          1500,
          0.2,
          asked.duration_seconds ?? 3
        )
      );
    }
    return Response.json({ detail: "not found" }, { status: 404 });
  };
  return { calls, state, answer };
}

const probeSchema = z.object({
  format: z.object({ duration: z.string().optional() }).optional(),
  streams: z
    .array(
      z.object({
        codec_name: z.string().optional(),
        codec_type: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
      })
    )
    .optional(),
});

/** What ffprobe reads of a file that arrived, written out first. */
export function probeFile(path: string) {
  const out = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      path,
    ],
    { encoding: "utf8" }
  ).stdout;
  const data = probeSchema.safeParse(JSON.parse(out || "{}")).data;
  const streams = data?.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  return {
    seconds: Number(data?.format?.duration ?? 0),
    video: video?.codec_name ?? "",
    audio: streams
      .filter((stream) => stream.codec_type === "audio")
      .map((stream) => stream.codec_name ?? ""),
    width: video?.width ?? 0,
    height: video?.height ?? 0,
  };
}

/** The file's comment tag, where the label's hidden half is. */
export function commentOf(path: string) {
  const out = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format_tags=comment",
      "-of",
      "default=noprint_wrappers=1",
      path,
    ],
    { encoding: "utf8" }
  ).stdout;
  return /TAG:comment=(.*)/u.exec(out)?.[1] ?? "";
}

/**
 * Each mood's two ground colours, top and bottom, as the images skill's `reaction_gif.py` fades
 * between them (its `LOOKS` table). Copied here because that script is an input of the code
 * machine's image and is never imported by a lane; a change there shows here as a GIF read as the
 * wrong mood, which fails the lane rather than passing it.
 */
const moodGrounds = [
  { mood: "party", top: [92, 37, 160], bottom: [236, 72, 153] },
  { mood: "love", top: [190, 24, 93], bottom: [251, 113, 133] },
  { mood: "laugh", top: [234, 179, 8], bottom: [249, 115, 22] },
  { mood: "wow", top: [30, 58, 138], bottom: [6, 182, 212] },
  { mood: "yes", top: [21, 128, 61], bottom: [74, 222, 128] },
  { mood: "no", top: [127, 29, 29], bottom: [100, 116, 139] },
  { mood: "sad", top: [51, 65, 85], bottom: [100, 116, 139] },
  { mood: "calm", top: [15, 118, 110], bottom: [59, 130, 246] },
  { mood: "hype", top: [239, 68, 68], bottom: [168, 85, 247] },
] as const;
type Mood = (typeof moodGrounds)[number]["mood"];

/** Where the ground is sampled, as shares of the height: clear of the words, the waves and the mark. */
const groundRows = [0.04, 0.97] as const;

/** The average colour of a small patch at the right edge of the first frame, at this height. */
function groundAt(path: string, row: number) {
  const ran = spawnSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      path,
      "-frames:v",
      "1",
      "-vf",
      `crop=iw*0.04:ih*0.02:iw*0.95:ih*${row.toFixed(2)}-ih*0.01,scale=1:1:flags=area`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    { maxBuffer: 1024 * 1024 }
  );
  const [r = Number.NaN, g = Number.NaN, b = Number.NaN] = ran.stdout;
  return [r, g, b] as const;
}

/**
 * The mood a made GIF was drawn in, read from its first frame's ground: the mood whose top and
 * bottom colours, faded to the sampled heights, lie nearest (decision HKV4). A hard moment's GIF
 * must read `calm`; a funny one drawn in its place reads as its own mood.
 */
export function moodOfGif(path: string) {
  const seen = groundRows.map((row) => groundAt(path, row));
  let best: { mood: Mood; distance: number } | undefined;
  for (const { mood, top, bottom } of moodGrounds) {
    const distance = groundRows.reduce((sum, row, index) => {
      const sample = seen[index] ?? [Number.NaN, Number.NaN, Number.NaN];
      return (
        sum +
        top.reduce((inner, from, channel) => {
          const expected = from + ((bottom[channel] ?? from) - from) * row;
          return inner + ((sample[channel] ?? Number.NaN) - expected) ** 2;
        }, 0)
      );
    }, 0);
    if (best === undefined || distance < best.distance)
      best = { mood, distance };
  }
  return {
    mood: best?.mood,
    samples: seen.map((rgb) => `rgb(${rgb.join(",")})`).join(" "),
  };
}

/** How loud one band of the audio is between two times, in dB (FFmpeg's volumedetect). */
export function bandVolume(path: string, hz: number, from: number, to: number) {
  const out = spawnSync(
    "ffmpeg",
    [
      "-nostdin",
      "-hide_banner",
      "-ss",
      String(from),
      "-to",
      String(to),
      "-i",
      path,
      "-vn",
      "-af",
      `bandpass=f=${String(hz)}:width_type=q:w=4,volumedetect`,
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" }
  ).stderr;
  return Number(/mean_volume: (-?[\d.]+) dB/u.exec(out)?.[1] ?? "NaN");
}

/**
 * The label read by OCR in a frame of a made video: the inside of its box in the top right, as lane
 * b6 reads it (`labelText` there), on this machine's Tesseract told the label's own letters.
 */
export function labelInFrame(video: string, at: number, folder: string) {
  const still = join(folder, `frame-${at.toFixed(1)}.png`);
  const crop = `${still}.label.png`;
  ffmpeg(["-ss", String(at), "-i", video, "-frames:v", "1", still]);
  ffmpeg([
    "-i",
    still,
    "-vf",
    "crop=iw*0.355:ih*0.046:iw*0.635:ih*0.006,scale=iw*3:-1:flags=lanczos,format=gray",
    crop,
  ]);
  return spawnSync(
    "tesseract",
    [crop, "-", "--psm", "7", "-c", "tessedit_char_whitelist=AIMadehitw "],
    { encoding: "utf8" }
  ).stdout.trim();
}

/**
 * Whether captions are burned in: the foot of a frame, where captions sit, read by OCR for any of
 * the narration's words.
 */
export function captionWordsInFrame(
  video: string,
  at: number,
  folder: string,
  words: readonly string[]
) {
  const still = join(folder, `foot-${at.toFixed(1)}.png`);
  ffmpeg([
    "-ss",
    String(at),
    "-i",
    video,
    "-frames:v",
    "1",
    "-vf",
    "crop=iw:ih*0.3:0:ih*0.62,scale=iw*2:-1,format=gray",
    still,
  ]);
  const read = spawnSync("tesseract", [still, "-", "--psm", "6"], {
    encoding: "utf8",
  }).stdout.toLowerCase();
  return words.filter((word) => read.includes(word.toLowerCase()));
}

/** Each frame of an arrived animation, as PNGs, and how many there were. */
export function framesOf(file: string, folder: string) {
  mkdirSync(folder, { recursive: true });
  ffmpeg(["-i", file, "-fps_mode", "passthrough", join(folder, "f-%03d.png")]);
  return readdirSync(folder).filter((name) => name.endsWith(".png")).length;
}

/** Bytes that arrived, written where the scenario's evidence is kept. */
export function keep(folder: string, name: string, bytes: Uint8Array) {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return path;
}
