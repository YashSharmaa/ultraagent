/**
 * A made video: their photos as a slideshow with a narration, captions timed from that narration,
 * and the AI label (the files-and-media round, B6; decisions MMV1 to MMV3). Pure: the voice, the
 * code machine and the look at the stills are given in.
 *
 * 1. The narration is read by B5's `makeNarration` (a stock or the deployment's voice, never a
 *    clone), and refused past `maxSeconds`.
 * 2. Its own timed transcript gives the captions (B2's `cuesOf`), so every caption sits where the
 *    words are said. Where no transcriber here gives times, the video has no captions and says so.
 * 3. The machine runs `sandbox-media slideshow` and then takes `stills` stills. Every name in its
 *    commands is ours (`p-01`, `narration.mp3`), so nothing a person named reaches a shell.
 * 4. A vision model looks at the stills before anything is sent: blank, broken or unlabelled, and
 *    nothing goes.
 *
 * Sound (the sound round, SNB; plan 3c): a music bed and up to `sound.maxEffects` effects, each
 * described only by the sound and passed through `describedSound` first, are made beside the
 * transcript once the narration's length is known. One that is turned away, fails or is denied is
 * left out, the video still arrives, and `soundLeftOut` says what went missing so the note can.
 */
import { z } from "zod";
import { cuesOf, srtOf } from "./captions";
import type { CaptionRules } from "./captions";
import { describedSound, shortestMusicSeconds } from "./made-sound";
import type { DescribeSound, SoundLimits } from "./made-sound";
import { makeNarration, unavailableHere } from "./narration";
import type { MadeAudio, NarrationLimits } from "./narration";
import { EmptyChainError, PortUnsupportedError } from "../ports/common";
import type { Ctl } from "../ports/common";
import type { SoundPort } from "../ports/sound";
import type { SpeechModelKind, VoicePort } from "../ports/voice";

/** The code machine, as the made video needs it: files in, one shell line, files out. */
export interface VideoMachine {
  write(
    files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
    ctl: Ctl
  ): Promise<void>;
  /** Runs one `bash -lc` line in the workspace; the exit code only, nothing it printed. */
  exec(command: string, ctl: Ctl): Promise<number>;
  read(path: string, ctl: Ctl): Promise<Uint8Array | undefined>;
}

/** A vision model's look at the stills: fit to send, or what is wrong. */
export type StillsLook = (
  stills: readonly Uint8Array[],
  ctl: Ctl
) => Promise<{ readonly ok: boolean; readonly problem?: string | undefined }>;

/**
 * A look that sees at most `perCall` stills at a time, all batches at once, and answers with the
 * first batch found unfit (SNX5). A model call carries no more than `mediaLimits.filesKeptOnACall`
 * files (decision S4) and drops the oldest past that, so one look at six stills saw only the last
 * three, answered "please resend the first three", and no made video was ever sent.
 */
export function lookInBatches(look: StillsLook, perCall: number): StillsLook {
  const size = Math.max(1, Math.floor(perCall));
  return async (stills, ctl) => {
    const batches: (readonly Uint8Array[])[] = [];
    for (let at = 0; at < stills.length; at += size)
      batches.push(stills.slice(at, at + size));
    const looked = await Promise.all(batches.map((batch) => look(batch, ctl)));
    return looked.find((one) => !one.ok) ?? { ok: true };
  };
}

export interface MadeVideoLimits {
  readonly maxSeconds: number;
  readonly maxPhotos: number;
  readonly maxPhotoBytes: number;
  readonly size: string;
  readonly stills: number;
  readonly captions: CaptionRules & { readonly pauseMs: number };
  readonly narration: NarrationLimits;
  readonly sound: {
    readonly maxEffects: number;
    readonly effectSeconds: number;
    readonly ambienceSeconds: number;
    readonly musicMaxSeconds: number;
    readonly promptMaxChars: number;
    readonly ms: number;
  };
  /** The two questions' bars for a description (`describedSound`). */
  readonly check: Pick<SoundLimits, "musicCheck" | "descriptionCheck">;
}

/** Sound asked for under a made video, each part described only by the sound. */
export interface VideoSound {
  readonly music?: string | undefined;
  /** At the start of photo `photo` (1-based), or looped under the whole video with `whole`. */
  readonly effects?:
    | readonly {
        readonly sound: string;
        readonly photo: number;
        readonly whole?: boolean | undefined;
      }[]
    | undefined;
  /** What was said in the conversation lately, whoever said it ([Review R4]). */
  readonly recent: readonly string[];
}

/** Which sound a made video went without, for the note. */
export type SoundLeftOut = "music" | "effects";

interface MadeVideo {
  readonly file: {
    readonly name: string;
    readonly mediaType: "video/mp4";
    readonly bytes: Uint8Array;
  };
  readonly narration: MadeAudio;
  readonly seconds: number;
  readonly captioned: boolean;
  /** The visible half of the label, under the file every time (VS3). */
  readonly caption: string;
  /** Sound that was asked for and could not be made or mixed: the video went without it. */
  readonly soundLeftOut: readonly SoundLeftOut[];
}

type VideoRefusal =
  | {
      readonly why:
        | "no_photos"
        | "too_many_photos"
        | "photo_too_large"
        | "empty";
    }
  | { readonly why: "too_long"; readonly seconds: number }
  | { readonly why: "voice_not_listed"; readonly labels: readonly string[] }
  | { readonly why: "machine_failed" }
  | { readonly why: "looks_wrong"; readonly problem: string };

export type VideoOutcome =
  | { readonly ok: true; readonly made: MadeVideo }
  | ({ readonly ok: false } & VideoRefusal);

const madeVideoCaption =
  "Made with AI: a slideshow of your photos, read by an AI voice.";

const folder = "/workspace/made-video";

/** A sound file's name in the machine: `fx-01.mp3` and on, ours. */
const effectFile = (index: number) =>
  `${folder}/fx-${String(index + 1).padStart(2, "0")}.mp3`;

/**
 * The shell lines, every path ours. Exported for the test that reads them. Sound adds `--music`,
 * one `--effect <file>@<start>` a one-off effect (the start written by code, to 3 decimals) and one
 * `--ambience <file>` a looped one, the effects' files numbered first.
 */
export function slideshowCommands(input: {
  readonly photos: number;
  readonly captions: boolean;
  readonly size: string;
  readonly every: number;
  readonly stills: number;
  readonly music?: boolean | undefined;
  readonly effects?: readonly { readonly at: number }[] | undefined;
  /** How many looped sounds, or one for `true`. */
  readonly ambience?: boolean | number | undefined;
}) {
  if (!/^\d{2,4}x\d{2,4}$/u.test(input.size))
    throw new Error("size is WIDTHxHEIGHT");
  const photos = Array.from(
    { length: input.photos },
    (_, index) => `${folder}/p-${String(index + 1).padStart(2, "0")}`
  );
  const effects = input.effects ?? [];
  if (effects.some((effect) => !Number.isFinite(effect.at) || effect.at < 0))
    throw new Error("an effect starts at a time of 0 or more");
  const loops =
    input.ambience === true
      ? 1
      : input.ambience === false
        ? 0
        : (input.ambience ?? 0);
  const make = [
    "sandbox-media slideshow",
    ...photos,
    `${folder}/out/video.mp4`,
    `--voice ${folder}/narration.mp3`,
    input.music === true ? `--music ${folder}/music.mp3` : "",
    ...effects.map(
      (effect, index) => `--effect ${effectFile(index)}@${effect.at.toFixed(3)}`
    ),
    ...Array.from(
      { length: loops },
      (_, index) => `--ambience ${effectFile(effects.length + index)}`
    ),
    input.captions ? `--captions ${folder}/captions.srt` : "",
    `--size ${input.size}`,
    `> ${folder}/out/made.json`,
  ].filter((word) => word !== "");
  const stills = `sandbox-media frames ${folder}/out/video.mp4 --out ${folder}/out/stills --every ${input.every.toFixed(2)} --max ${String(input.stills)} > ${folder}/out/stills.json`;
  return { make: make.join(" "), stills };
}

/** What `sandbox-media slideshow` and `frames` print, as far as this reads them. */
const madeSchema = z.object({
  outcome: z.string(),
  seconds: z.number().optional(),
  /** A sound input the machine could not read, left out of the mix ([Review R5a]). */
  left_out: z.array(z.string()).max(16).optional(),
});
const stillsSchema = z.object({ frames: z.array(z.string()).max(64) });

function parsed<T>(
  bytes: Uint8Array | undefined,
  schema: z.ZodType<T>
): T | undefined {
  if (bytes === undefined) return undefined;
  try {
    return schema.safeParse(JSON.parse(new TextDecoder().decode(bytes))).data;
  } catch {
    return undefined;
  }
}

/** What the sound came to, ready for the machine. */
interface MadeSoundParts {
  readonly music?: Uint8Array | undefined;
  readonly hits: readonly { readonly bytes: Uint8Array; readonly at: number }[];
  readonly loops: readonly Uint8Array[];
  readonly leftOut: ReadonlySet<SoundLeftOut>;
}

/**
 * The bed and the effects, each described and checked first, made side by side within
 * `sound.ms`. A part that is turned away, fails or is denied is left out, never the video.
 */
async function videoSound(
  asked: VideoSound | undefined,
  ports: {
    readonly sound?: Pick<SoundPort, "soundEffect" | "music"> | undefined;
    readonly describe?: DescribeSound | undefined;
  },
  limits: MadeVideoLimits,
  spoken: {
    readonly seconds: number;
    readonly photos: number;
    readonly narration: string;
  },
  ctl: Ctl
): Promise<MadeSoundParts> {
  const music = asked?.music?.trim() ?? "";
  const effects = (asked?.effects ?? []).slice(0, limits.sound.maxEffects);
  const leftOut = new Set<SoundLeftOut>();
  if (asked === undefined || (music === "" && effects.length === 0))
    return { hits: [], loops: [], leftOut };
  const { sound, describe } = ports;
  if (sound === undefined || describe === undefined) {
    if (music !== "") leftOut.add("music");
    if (effects.length > 0) leftOut.add("effects");
    return { hits: [], loops: [], leftOut };
  }
  const job: Ctl = {
    ...ctl,
    signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limits.sound.ms)]),
  };
  // The narration is never sent as a sound's description either ([Review R4]).
  const recent = [...asked.recent, spoken.narration];
  const checked = async (kind: "effect" | "music", prompt: string) => {
    if (prompt.trim().length > limits.sound.promptMaxChars) return undefined;
    const described = await describedSound(
      { kind, prompt, recent },
      describe,
      limits.check,
      job
    );
    return described.ok ? described.description : undefined;
  };
  const musicMade = (async () => {
    if (music === "") return undefined;
    const description = await checked("music", music);
    if (description === undefined) throw new Error("not a description");
    const seconds = Math.max(
      shortestMusicSeconds,
      Math.min(Math.ceil(spoken.seconds), limits.sound.musicMaxSeconds)
    );
    return (await sound.music({ prompt: description, seconds }, job)).bytes;
  })();
  const effectsMade = effects.map(async (effect) => {
    const whole = effect.whole === true;
    if (!whole && !(effect.photo >= 1 && effect.photo <= spoken.photos))
      throw new Error("no such photo");
    const description = await checked("effect", effect.sound);
    if (description === undefined) throw new Error("not a description");
    const made = await sound.soundEffect(
      {
        prompt: description,
        seconds: whole
          ? limits.sound.ambienceSeconds
          : limits.sound.effectSeconds,
        loop: whole,
      },
      job
    );
    return {
      whole,
      bytes: made.bytes,
      at: ((Math.trunc(effect.photo) - 1) * spoken.seconds) / spoken.photos,
    };
  });
  const [bed, ...rest] = await Promise.allSettled([musicMade, ...effectsMade]);
  if (music !== "" && bed.status !== "fulfilled") leftOut.add("music");
  const made = rest.flatMap((settled) =>
    settled.status === "fulfilled" ? [settled.value] : []
  );
  if (made.length < rest.length) leftOut.add("effects");
  return {
    music: bed.status === "fulfilled" ? bed.value : undefined,
    hits: made.filter((effect) => !effect.whole),
    loops: made.filter((effect) => effect.whole).map((effect) => effect.bytes),
    leftOut,
  };
}

/** The note's words for what a made video went without, or none. */
export function soundNote(leftOut: readonly SoundLeftOut[]) {
  const music = leftOut.includes("music");
  const effects = leftOut.includes("effects");
  if (music && effects)
    return "The music and sound effects could not be made, so it has the narration only. Say so in a few words.";
  if (music)
    return "The music could not be made, so it goes without music. Say so in a few words.";
  if (effects)
    return "Some sound effects could not be made, so they are left out. Say so in a few words.";
  return "";
}

/** The machine's own words for a sound it could not read, as the note's two kinds. */
function leftOutOf(machine: readonly string[] | undefined) {
  return (machine ?? []).flatMap((kind): SoundLeftOut[] =>
    kind === "music"
      ? ["music"]
      : kind === "effect" || kind === "ambience"
        ? ["effects"]
        : []
  );
}

export async function makeSlideshowVideo(
  input: {
    readonly photos: readonly Uint8Array[];
    readonly narration: string;
    readonly title?: string | undefined;
    readonly voice?: string | undefined;
    readonly style: SpeechModelKind;
    readonly sound?: VideoSound | undefined;
  },
  ports: {
    readonly voice: Pick<VoicePort, "speak" | "transcribe">;
    readonly machine: VideoMachine;
    readonly look: StillsLook;
    readonly sound?: Pick<SoundPort, "soundEffect" | "music"> | undefined;
    /** The shared two-question check (`agent/lib/media/sound-checks.ts`). */
    readonly describe?: DescribeSound | undefined;
  },
  limits: MadeVideoLimits,
  ctl: Ctl
): Promise<VideoOutcome> {
  if (input.photos.length === 0) return { ok: false, why: "no_photos" };
  if (input.photos.length > limits.maxPhotos)
    return { ok: false, why: "too_many_photos" };
  if (input.photos.some((photo) => photo.byteLength > limits.maxPhotoBytes))
    return { ok: false, why: "photo_too_large" };
  const read = await makeNarration(
    {
      text: input.narration,
      title: input.title,
      voice: input.voice,
      style: input.style,
    },
    ports.voice,
    limits.narration,
    ctl
  );
  if (!read.ok) {
    if (read.why === "voice_not_listed")
      return { ok: false, why: "voice_not_listed", labels: read.labels };
    if (read.why === "empty") return { ok: false, why: "empty" };
    return { ok: false, why: "too_long", seconds: limits.maxSeconds + 1 };
  }
  const narration = read.made;
  const seconds = narration.durationSeconds ?? 0;
  if (seconds > limits.maxSeconds)
    return { ok: false, why: "too_long", seconds: Math.ceil(seconds) };
  const captions = async () => {
    try {
      const heard = await ports.voice.transcribe(
        {
          audio: { bytes: narration.file.bytes, mediaType: "audio/mpeg" },
          timed: true,
        },
        ctl
      );
      const words = heard.words ?? [];
      return words.length > 0
        ? srtOf(cuesOf(words, limits.captions, Math.round(seconds * 1000)))
        : "";
    } catch (cause) {
      // No transcriber here gives times: the video goes without captions, and the reply says so.
      if (
        !(
          cause instanceof PortUnsupportedError ||
          cause instanceof EmptyChainError ||
          unavailableHere(cause)
        )
      )
        throw cause;
      return "";
    }
  };
  // The sound is made beside the transcript, once the narration's length is known.
  const [srt, sound] = await Promise.all([
    captions(),
    videoSound(
      input.sound,
      ports,
      limits,
      { seconds, photos: input.photos.length, narration: input.narration },
      ctl
    ),
  ]);
  const commands = slideshowCommands({
    photos: input.photos.length,
    captions: srt !== "",
    size: limits.size,
    every: Math.max(0.5, seconds / limits.stills),
    stills: limits.stills,
    music: sound.music !== undefined,
    effects: sound.hits,
    ambience: sound.loops.length,
  });
  const effectFiles = [...sound.hits.map((hit) => hit.bytes), ...sound.loops];
  await ports.machine.write(
    [
      ...input.photos.map((bytes, index) => ({
        path: `${folder}/p-${String(index + 1).padStart(2, "0")}`,
        bytes,
      })),
      { path: `${folder}/narration.mp3`, bytes: narration.file.bytes },
      ...(sound.music === undefined
        ? []
        : [{ path: `${folder}/music.mp3`, bytes: sound.music }]),
      ...effectFiles.map((bytes, index) => ({
        path: effectFile(index),
        bytes,
      })),
      ...(srt === ""
        ? []
        : [
            {
              path: `${folder}/captions.srt`,
              bytes: new TextEncoder().encode(srt),
            },
          ]),
      { path: `${folder}/out/.keep`, bytes: new Uint8Array() },
    ],
    ctl
  );
  if ((await ports.machine.exec(commands.make, ctl)) !== 0)
    return { ok: false, why: "machine_failed" };
  const made = parsed(
    await ports.machine.read(`${folder}/out/made.json`, ctl),
    madeSchema
  );
  const video = await ports.machine.read(`${folder}/out/video.mp4`, ctl);
  if (made?.outcome !== "ok" || video === undefined || video.byteLength === 0)
    return { ok: false, why: "machine_failed" };
  if ((await ports.machine.exec(commands.stills, ctl)) !== 0)
    return { ok: false, why: "machine_failed" };
  const frames =
    parsed(
      await ports.machine.read(`${folder}/out/stills.json`, ctl),
      stillsSchema
    )?.frames ?? [];
  const names = frames.filter(
    (name) => name.startsWith(`${folder}/out/stills/`) && !name.includes("..")
  );
  const stills = (
    await Promise.all(
      names.slice(0, limits.stills).map((name) => ports.machine.read(name, ctl))
    )
  ).filter((still): still is Uint8Array => still !== undefined);
  if (stills.length === 0) return { ok: false, why: "machine_failed" };
  const looked = await ports.look(stills, ctl);
  if (!looked.ok)
    return {
      ok: false,
      why: "looks_wrong",
      problem: looked.problem ?? "it did not look right",
    };
  return {
    ok: true,
    made: {
      file: {
        // Named for sound the vendor keeps until it is cleared by hand, so a forget can say so (SNY4).
        name:
          sound.music !== undefined ||
          sound.hits.length + sound.loops.length > 0
            ? "video-with-sound.mp4"
            : "video.mp4",
        mediaType: "video/mp4",
        bytes: video,
      },
      narration,
      seconds: made.seconds ?? seconds,
      captioned: srt !== "",
      caption: madeVideoCaption,
      soundLeftOut: [
        ...new Set([...sound.leftOut, ...leftOutOf(made.left_out)]),
      ],
    },
  };
}

/** What the vision model is asked about the stills: fit to send, or not, and why. */
export const stillsQuestion =
  "These are stills, in order, from a short slideshow video we made of someone's photos. " +
  'Answer JSON only: {"ok": true} if every still shows a picture and the small "Made with AI" label in a corner, ' +
  'or {"ok": false, "problem": "<a few words>"} if any is blank, black, broken, garbled, or has no label. ' +
  "Captions at the foot are expected. Judge only whether it is fit to send.";
