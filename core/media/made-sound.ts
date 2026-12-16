/**
 * Sound effects, instrumental music and a cleaned-up recording (the files-and-media round, B5;
 * decisions MNS3 to MNS5, and MY2: a sound effect is never a real person's voice either). Each length is held to its setting before the port is called, and each
 * file is checked and labelled on the way back (`labelledAudio`).
 *
 * Music never imitates anyone's: it is always instrumental (the adapter sets it), and a request
 * goes ahead only on positive proof that it names no real artist, band, composer, song, album,
 * soundtrack or lyrics. A pattern only ever turns one away early; letting one through takes a quick
 * question answered with a plain, sure no (`musicVerdict`). No answer is a refusal. Pure, apart
 * from the ports it is handed.
 *
 * Only a checked description reaches the vendor (the sound round, SNB; plan 3b, condition 1): a
 * sound effect or a song stays there until someone clears it by hand, so `describedSound` is the
 * one place that makes a `SoundDescription`, and the port takes nothing else. It needs no
 * pre-filter to fire (the kind's own, and a run of 4 words shared with anything said in the
 * conversation lately), a plain no to the kind's question and a sure yes to
 * `only_describes_a_sound`, both asked in one decide call.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { Ctl } from "../ports/common";
import type { DecideAnswer } from "../ports/llm";
import type { AudioContainer, MediaPort } from "../ports/media";
import { readMp4 } from "../ports/out-media";
import type { SoundDescription, SoundPort } from "../ports/sound";
import type { AudioInput } from "../ports/voice";
import { labelMp3, mp3DurationMs } from "./ai-audio-label";
import type { VideoMachine } from "./made-video";
import type { AudioOutcome, MadeAudio } from "./narration";
import { labelledAudio } from "./narration";

export interface SoundLimits {
  readonly soundEffect: {
    readonly minSeconds: number;
    readonly maxSeconds: number;
    readonly promptMaxChars: number;
  };
  readonly music: {
    readonly minSeconds: number;
    readonly maxSeconds: number;
    readonly promptMaxChars: number;
  };
  readonly cleaning: {
    readonly maxSeconds: number;
    readonly transcodeMs: number;
  };
  readonly lengthSlackSeconds: number;
  readonly titleMaxChars: number;
  readonly musicCheck: { readonly clearBelow: number };
  readonly descriptionCheck: { readonly sureAbove: number };
}

export type SoundRefusal =
  | {
      readonly ok: false;
      readonly why: "too_long";
      readonly maxSeconds: number;
    }
  | {
      readonly ok: false;
      readonly why: "too_short";
      readonly minSeconds: number;
    }
  | {
      readonly ok: false;
      readonly why: "prompt_too_long";
      readonly maxChars: number;
    }
  | {
      readonly ok: false;
      readonly why: "names_music";
      readonly how: "pattern" | "check";
    }
  | {
      readonly ok: false;
      readonly why: "imitates_person";
      readonly how: "pattern" | "check";
    }
  | {
      readonly ok: false;
      readonly why: "not_a_description";
      /** `words`: it repeats a run of words said in the conversation; `check`: the question said no. */
      readonly how: "words" | "check";
    }
  | { readonly ok: false; readonly why: "unchecked" }
  | { readonly ok: false; readonly why: "unreadable" };

export type SoundOutcome = AudioOutcome | SoundRefusal;

/** A length held to a range, or the refusal that says which end it is past. */
function lengthWithin(
  seconds: number,
  range: { readonly minSeconds: number; readonly maxSeconds: number }
): SoundRefusal | undefined {
  if (!Number.isFinite(seconds) || seconds > range.maxSeconds) {
    return { ok: false, why: "too_long", maxSeconds: range.maxSeconds };
  }
  if (seconds < range.minSeconds)
    return { ok: false, why: "too_short", minSeconds: range.minSeconds };
  return undefined;
}

/** A few words for a title, from the start of a description. */
const titleWords = (prompt: string) =>
  prompt.trim().split(/\s+/u).slice(0, 8).join(" ");

/**
 * Words that ask a sound to be someone's voice, as a pre-filter that can only refuse: "sounds
 * like", "in the voice of", an impression, an imitation or mimicry (decision MY2).
 */
const imitatesVoice = [
  /\b(?:sounds? like|in the (?:voice|style|manner) of|voice of|as if (?:said|spoken) by)\b/iu,
  /\b(?:impersonat\w*|impression of|imitat\w*|mimic\w*|deepfake|clone)\b/iu,
] as const;

/** The quick question a sound effect needs a plain no to (MY2): never a real person's voice. */
const voiceQuestionId = "imitates_real_person";

/**
 * Whether a sound effect may go ahead: only on a plain no to `question/sound.imitates-person`, sure past
 * `clearBelow`. A pattern hit, a yes, an unsure no, a refusal or no answer turns it away (MY2).
 */
export function voiceVerdict(
  prompt: string,
  answer: DecideAnswer | undefined,
  clearBelow: number
): { readonly ok: true } | SoundRefusal {
  if (imitatesVoice.some((pattern) => pattern.test(prompt)))
    return { ok: false, why: "imitates_person", how: "pattern" };
  if (answer === undefined || answer.refused === true)
    return { ok: false, why: "unchecked" };
  if (answer.value !== false)
    return { ok: false, why: "imitates_person", how: "check" };
  if (answer.probability !== undefined && answer.probability >= clearBelow)
    return { ok: false, why: "imitates_person", how: "check" };
  return { ok: true };
}

export async function makeSoundEffect(
  request: {
    readonly prompt: string;
    readonly seconds: number;
    readonly loop?: boolean | undefined;
    /** What was said in the conversation lately, whoever said it ([Review R4]). */
    readonly recent: readonly string[];
  },
  ports: {
    readonly sound: Pick<SoundPort, "soundEffect">;
    readonly describe: DescribeSound;
  },
  limits: SoundLimits,
  ctl: Ctl
): Promise<SoundOutcome> {
  const prompt = request.prompt.trim();
  if (prompt.length > limits.soundEffect.promptMaxChars) {
    return {
      ok: false,
      why: "prompt_too_long",
      maxChars: limits.soundEffect.promptMaxChars,
    };
  }
  const refused = lengthWithin(request.seconds, limits.soundEffect);
  if (refused) return refused;
  const described = await describedSound(
    { kind: "effect", prompt, recent: request.recent },
    ports.describe,
    limits,
    ctl
  );
  if (!described.ok) return described;
  const made = await ports.sound.soundEffect(
    {
      prompt: described.description,
      seconds: request.seconds,
      loop: request.loop,
    },
    ctl
  );
  return labelledAudio({
    bytes: made.bytes,
    kind: "sound",
    words: titleWords(prompt),
    fallbackTitle: "Sound effect",
    fileName: "sound-effect.mp3",
    titleMaxChars: limits.titleMaxChars,
    // The cap holds on what came back too, not only on what was asked.
    mostSeconds: Math.min(
      limits.soundEffect.maxSeconds,
      request.seconds + limits.lengthSlackSeconds
    ),
  });
}

/**
 * Words that ask for someone's music or for singing, as a pre-filter that can only refuse: "in the
 * style of", "sounds like", a cover or remix, lyrics, vocals, "by" a name, or a quoted title.
 */
const namesMusic = [
  /\b(?:in the (?:style|vein|manner) of|style of|sounds? like|à la|a la)\b/iu,
  /\b(?:cover|remix|rendition|version|mashup|sample) of\b/iu,
  /\b(?:lyrics?|vocals?|singing|sung|sings?|rap(?:ping)?|choir)\b/iu,
  /\bby (?:the )?\p{Lu}/u,
  /["“”«»„][^"“”«»„]{2,80}["“”«»„]/u,
] as const;

function musicPatternHit(prompt: string) {
  return namesMusic.some((pattern) => pattern.test(prompt));
}

/** The quick question a music request needs a plain no to (MNS3). */
const musicQuestionId = "names_real_music";

/**
 * Whether a music request may go ahead: only on a plain no, sure past `clearBelow`. A pattern hit,
 * a yes, an unsure no, a refusal to answer, or no answer at all turns it away.
 */
export function musicVerdict(
  prompt: string,
  answer: DecideAnswer | undefined,
  clearBelow: number
): { readonly ok: true } | SoundRefusal {
  if (musicPatternHit(prompt))
    return { ok: false, why: "names_music", how: "pattern" };
  if (answer === undefined || answer.refused === true)
    return { ok: false, why: "unchecked" };
  if (answer.value !== false)
    return { ok: false, why: "names_music", how: "check" };
  if (answer.probability !== undefined && answer.probability >= clearBelow) {
    return { ok: false, why: "names_music", how: "check" };
  }
  return { ok: true };
}

/** Which kind of sound a description is for, and so which of the two questions goes with it. */
export type SoundKind = "effect" | "music";

/**
 * The question every description needs a sure yes to (SNB; plan 3b, [Review R4]). It asks only
 * what the text itself shows: the decide call is shown the description alone, never a message, so
 * words taken from the conversation are caught by the run-of-words pre-filter instead.
 */
export const descriptionQuestionId = "only_describes_a_sound";

/** The kind's own question and the description's, in the order one decide call asks them. */
export function soundQuestions(prompts: RegistryView, kind: SoundKind) {
  return [
    asDecideQuestion(prompts.question(soundArtifacts[kind])),
    asDecideQuestion(prompts.question(descriptionArtifact)),
  ] as const;
}

/** Each kind's own seed, and the description's (decision PRG70). */
const soundArtifacts = {
  effect: "question/sound.imitates-person",
  music: "question/sound.names-music",
} as const satisfies Readonly<Record<SoundKind, string>>;
const descriptionArtifact = "question/sound.only-describes";

/** The one call's cache key: the code's own while both questions are at their seeds. */
export function soundCacheKey(prompts: RegistryView, kind: SoundKind) {
  const kindId = kind === "effect" ? voiceQuestionId : musicQuestionId;
  return prompts.cacheKeyOf(`${kindId}-${descriptionQuestionId}-v1`, [
    soundArtifacts[kind],
    descriptionArtifact,
  ]);
}

/**
 * Asks `soundQuestions(kind)` of a prompt in one decide call (`agent/lib/media/sound-checks.ts`):
 * the answers, or undefined where it could not be asked.
 */
export type DescribeSound = (
  kind: SoundKind,
  prompt: string,
  ctl: Ctl
) => Promise<readonly DecideAnswer[] | undefined>;

/** How many words in a row, shared with something said lately, turn a description away. */
const sharedRun = 4;

function wordsOf(text: string) {
  return text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Whether a prompt shares a run of `sharedRun` words, in order, with any of the texts given: a
 * pre-filter that can only refuse, so a person's own words, a line someone else sent them, a
 * forwarded message, a photo's caption or a video's narration never go to the vendor as they are.
 */
export function sharesWords(prompt: string, recent: readonly string[]) {
  const words = wordsOf(prompt);
  const runs = new Set<string>();
  for (let at = 0; at + sharedRun <= words.length; at += 1)
    runs.add(words.slice(at, at + sharedRun).join(" "));
  if (runs.size === 0) return false;
  return recent.some((text) => {
    const said = wordsOf(text);
    for (let at = 0; at + sharedRun <= said.length; at += 1)
      if (runs.has(said.slice(at, at + sharedRun).join(" "))) return true;
    return false;
  });
}

/**
 * The only maker of a `SoundDescription` (SNB). In order, and each can only refuse:
 *
 * 1. the kind's own pattern (a voice imitated, or someone's music named);
 * 2. a run of 4 words shared with any text in `recent`, which is required: everything said in the
 *    conversation lately, whoever said it, and a video's narration ([Review R4]);
 * 3. one decide call with both questions: no answer is `unchecked`; the kind's question needs a
 *    plain no below `clearBelow`; `only_describes_a_sound` needs a yes at `sureAbove` or more, and a
 *    refusal, an unsure yes, a no or no answer to it turns the description away.
 */
export async function describedSound(
  request: {
    readonly kind: SoundKind;
    readonly prompt: string;
    readonly recent: readonly string[];
  },
  describe: DescribeSound,
  limits: Pick<SoundLimits, "musicCheck" | "descriptionCheck">,
  ctl: Ctl
): Promise<
  { readonly ok: true; readonly description: SoundDescription } | SoundRefusal
> {
  const prompt = request.prompt.trim();
  if (prompt === "")
    return { ok: false, why: "not_a_description", how: "check" };
  // The patterns first, so a request they catch is never sent anywhere to be asked about.
  if (
    request.kind === "effect" &&
    imitatesVoice.some((pattern) => pattern.test(prompt))
  )
    return { ok: false, why: "imitates_person", how: "pattern" };
  if (request.kind === "music" && musicPatternHit(prompt))
    return { ok: false, why: "names_music", how: "pattern" };
  if (sharesWords(prompt, request.recent))
    return { ok: false, why: "not_a_description", how: "words" };
  const answers = await describe(request.kind, prompt, ctl);
  if (answers === undefined) return { ok: false, why: "unchecked" };
  const kindId = request.kind === "effect" ? voiceQuestionId : musicQuestionId;
  const kindAnswer = answers.find((answer) => answer.id === kindId);
  const verdict = (request.kind === "effect" ? voiceVerdict : musicVerdict)(
    prompt,
    kindAnswer,
    limits.musicCheck.clearBelow
  );
  if (!verdict.ok) return verdict;
  const only = answers.find((answer) => answer.id === descriptionQuestionId);
  if (
    only === undefined ||
    only.refused === true ||
    only.value !== true ||
    (only.probability !== undefined &&
      only.probability < limits.descriptionCheck.sureAbove)
  )
    return { ok: false, why: "not_a_description", how: "check" };
  // SAFETY: the one cast in production (SNB, [Review R2]): every pre-filter passed, the kind's
  // question answered a plain no and `only_describes_a_sound` a sure yes, all checked above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Checked above, as said.
  return { ok: true, description: prompt as SoundDescription };
}

export async function makeMusic(
  request: {
    readonly prompt: string;
    readonly seconds: number;
    /** What was said in the conversation lately, whoever said it ([Review R4]). */
    readonly recent: readonly string[];
  },
  ports: {
    readonly sound: Pick<SoundPort, "music">;
    readonly describe: DescribeSound;
  },
  limits: SoundLimits,
  ctl: Ctl
): Promise<SoundOutcome> {
  const prompt = request.prompt.trim();
  if (prompt.length > limits.music.promptMaxChars) {
    return {
      ok: false,
      why: "prompt_too_long",
      maxChars: limits.music.promptMaxChars,
    };
  }
  const refused = lengthWithin(request.seconds, limits.music);
  if (refused) return refused;
  const described = await describedSound(
    { kind: "music", prompt, recent: request.recent },
    ports.describe,
    limits,
    ctl
  );
  if (!described.ok) return described;
  const made = await ports.sound.music(
    { prompt: described.description, seconds: request.seconds },
    ctl
  );
  return labelledAudio({
    bytes: made.bytes,
    kind: "music",
    words: titleWords(prompt),
    fallbackTitle: "Music",
    fileName: "music.mp3",
    titleMaxChars: limits.titleMaxChars,
    mostSeconds:
      Math.min(limits.music.maxSeconds, request.seconds) +
      limits.lengthSlackSeconds,
  });
}

/**
 * A person's recording with its background taken out, up to `maxSeconds`. It is converted on our
 * host first, which reads its real length: a recording that runs past the cap is refused before a
 * byte of it leaves, whatever its header claimed.
 */
export async function cleanRecording(
  request: {
    readonly bytes: Uint8Array;
    readonly container: AudioContainer;
    readonly name: string;
  },
  ports: {
    readonly media: Pick<MediaPort, "transcodeAudio">;
    readonly sound: Pick<SoundPort, "isolateVoice">;
  },
  limits: SoundLimits,
  ctl: Ctl
): Promise<SoundOutcome> {
  const converted = await ports.media.transcodeAudio(
    {
      bytes: request.bytes,
      container: request.container,
      to: "m4a",
      profile: "listening",
      // One second past the cap, so a recording just over it shows as cut.
      maxSeconds: limits.cleaning.maxSeconds + 1,
      maxMs: limits.cleaning.transcodeMs,
    },
    ctl
  );
  // Cut at the cap plus a second, or longer than the cap by its own header: over either way.
  const seconds = readMp4(converted.bytes)?.durationSeconds;
  if (
    converted.truncated ||
    (seconds !== undefined && seconds > limits.cleaning.maxSeconds)
  ) {
    return {
      ok: false,
      why: "too_long",
      maxSeconds: limits.cleaning.maxSeconds,
    };
  }
  const audio: AudioInput =
    seconds === undefined
      ? { bytes: converted.bytes, mediaType: converted.mediaType }
      : {
          bytes: converted.bytes,
          mediaType: converted.mediaType,
          durationMs: Math.round(seconds * 1000),
        };
  const cleaned = await ports.sound.isolateVoice({ audio }, ctl);
  return labelledAudio({
    bytes: cleaned.bytes,
    kind: "cleaned",
    words: request.name.replace(/\.[a-z0-9]{1,5}$/iu, ""),
    fallbackTitle: "Recording",
    fileName: "cleaned.mp3",
    titleMaxChars: limits.titleMaxChars,
    mostSeconds: limits.cleaning.maxSeconds + limits.lengthSlackSeconds,
  });
}

/** Where a narration and its bed are written in the code machine; every name is ours. */
const bedFolder = "/workspace/made-audio";

/** The machine's one line for a bed under a narration, every path ours. */
export const bedCommand = `sandbox-media bed ${bedFolder}/narration.mp3 ${bedFolder}/music.mp3 ${bedFolder}/out/narration.mp3 > ${bedFolder}/out/bed.json`;

/** The vendor's shortest piece of music, in seconds (probe b, 2026-11-17). */
export const shortestMusicSeconds = 3;

/**
 * A narration with a soft bed under it, only when asked ([Review R6]): music made at the
 * narration's own length, through `describedSound`, and mixed under it in the code machine with the
 * made video's own duck and loudness (`sandbox-media bed`). The machine is opened only once music
 * has come back. Whatever fails, the narration is still there: `bed` says what happened, so the
 * note can say so.
 */
export async function narrationWithBed(
  request: {
    readonly narration: MadeAudio;
    /**
     * The narration's own words, which its bed's description may not repeat either, as a made
     * video's narration may not (the verifier, SNY3): they can be a person's letter or document.
     */
    readonly words: string;
    /** Left out, nothing is made or opened: the narration is as it was. */
    readonly music?: string | undefined;
    readonly recent: readonly string[];
  },
  ports: {
    readonly sound: Pick<SoundPort, "music">;
    readonly describe: DescribeSound;
    /** Opens the code machine; undefined where none can be opened here. */
    readonly machine: () => Promise<
      | {
          readonly machine: VideoMachine;
          readonly close: () => Promise<void>;
        }
      | undefined
    >;
  },
  limits: Pick<SoundLimits, "musicCheck" | "descriptionCheck"> & {
    readonly narrationBed: { readonly maxSeconds: number };
    readonly promptMaxChars: number;
  },
  ctl: Ctl
): Promise<{
  readonly made: MadeAudio;
  readonly bed: "none" | "made" | "too_long" | "left_out";
  readonly refused?: SoundRefusal | undefined;
}> {
  const { narration } = request;
  if (request.music === undefined) return { made: narration, bed: "none" };
  const seconds = narration.durationSeconds ?? 0;
  if (seconds <= 0 || seconds > limits.narrationBed.maxSeconds)
    return { made: narration, bed: "too_long" };
  const music = request.music;
  if (music.trim().length > limits.promptMaxChars) {
    return {
      made: narration,
      bed: "left_out",
      refused: {
        ok: false,
        why: "prompt_too_long",
        maxChars: limits.promptMaxChars,
      },
    };
  }
  const described = await describedSound(
    {
      kind: "music",
      prompt: music,
      recent: [...request.recent, request.words],
    },
    ports.describe,
    limits,
    ctl
  );
  if (!described.ok)
    return { made: narration, bed: "left_out", refused: described };
  let bed: Uint8Array;
  try {
    bed = (
      await ports.sound.music(
        {
          prompt: described.description,
          seconds: Math.max(shortestMusicSeconds, Math.ceil(seconds)),
        },
        ctl
      )
    ).bytes;
  } catch {
    return { made: narration, bed: "left_out" };
  }
  const opened = await ports.machine().catch(() => undefined);
  if (opened === undefined) return { made: narration, bed: "left_out" };
  try {
    await opened.machine.write(
      [
        { path: `${bedFolder}/narration.mp3`, bytes: narration.file.bytes },
        { path: `${bedFolder}/music.mp3`, bytes: bed },
        { path: `${bedFolder}/out/.keep`, bytes: new Uint8Array() },
      ],
      ctl
    );
    if ((await opened.machine.exec(bedCommand, ctl)) !== 0)
      return { made: narration, bed: "left_out" };
    const mixed = await opened.machine.read(
      `${bedFolder}/out/narration.mp3`,
      ctl
    );
    const durationMs = mixed === undefined ? undefined : mp3DurationMs(mixed);
    const labelled =
      mixed === undefined
        ? undefined
        : labelMp3(mixed, { title: narration.title, kind: narration.kind });
    if (labelled === undefined || durationMs === undefined)
      return { made: narration, bed: "left_out" };
    return {
      made: {
        ...narration,
        // Named for the music the vendor keeps until it is cleared by hand, so a forget can say so (SNY4).
        file: {
          ...narration.file,
          name: "narration-with-music.mp3",
          bytes: labelled,
        },
        durationSeconds: durationMs / 1000,
      },
      bed: "made",
    };
  } catch {
    return { made: narration, bed: "left_out" };
  } finally {
    await opened.close().catch(() => undefined);
  }
}

/** The note's words for how the bed went, or none when it is under the narration. */
export function bedNote(
  bedded: {
    readonly bed: "none" | "made" | "too_long" | "left_out";
    readonly refused?: SoundRefusal | undefined;
  },
  maxSeconds: number
) {
  if (bedded.bed === "made" || bedded.bed === "none") return "";
  if (bedded.bed === "too_long")
    return `A music bed fits narrations up to ${String(Math.round(maxSeconds / 60))} minutes, so this one has none. Say so in a few words.`;
  const why = bedded.refused?.why;
  if (
    why === "names_music" ||
    why === "not_a_description" ||
    why === "prompt_too_long"
  )
    return "The music could not be used as described, so it has the narration only. Say so, and offer music described only by mood, instruments and tempo.";
  return "The music under it could not be made just now, so it has the narration only. Say so in a few words.";
}
