/**
 * Ask about a video and get the moment (the files-and-media round, B3; decisions MVQ1 to MVQ7).
 *
 * - Pass 1, the index, once per video: stills by its length (`spreadTimes`), with a still where
 *   the picture changes, drawn small onto one picture each marked with its time, beside its
 *   transcript in runs a [mm:ss] points at, heard with nothing taken out so a word's time is the
 *   film's. It stays in the conversation as the tool's result, so a follow-up reads it again for
 *   nothing, and goes with the conversation.
 * - Pass 2, per question: the model names two to four moments, and `look_at_video` draws two or
 *   three sharp stills around each from the kept original, a dozen at most. Every time shown is
 *   the still's own, put in by code, never one a model wrote.
 *
 * What a film shows or says is someone else's content: it reaches the model as data, and nobody in
 * it is named unless it names them. Pure: the ports do the work.
 */
import { z } from "zod";
import { segmentsOf, transcriptText } from "@core/media/captions";
import type { SegmentRules } from "@core/media/captions";
import { hearRecording } from "@core/media/recording";
import type { RecordingLimits } from "@core/media/recording";
import { maskCardsInFile, scanForCards } from "@core/safety/card-guard";
import { readScanOrFailed } from "@core/ocr/read";
import type { OcrPort } from "@core/ports/ocr";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type {
  AudioContainer,
  MediaPort,
  ReadVideo,
  TranscodedAudio,
  VideoContainer,
} from "@core/ports/media";
import type { ImageDetail } from "@core/ports/llm";
import { spreadTimes, thinned } from "@core/ports/video-schedule";
import type { IndexSpread } from "@core/ports/video-schedule";
import type { TimedSegment, VoicePort } from "@core/ports/voice";

export interface VideoMomentRules {
  readonly spread: IndexSpread;
  readonly indexSidePx: number;
  readonly indexMostStills: number;
  readonly indexMostSeconds: number;
  readonly look: {
    readonly sidePx: number;
    readonly stillsPerMoment: number;
    readonly mostMoments: number;
    readonly mostStills: number;
    readonly aroundSeconds: number;
  };
  readonly detail: { readonly index: ImageDetail; readonly look: ImageDetail };
  readonly segments: SegmentRules;
  readonly transcriptMaxChars: number;
  readonly mostSeconds: number;
  readonly indexMs: number;
  readonly lookMs: number;
  readonly visionTokens: {
    readonly patchPx: number;
    readonly mostPatches: number;
    readonly multiplier: number;
  };
}

/** "3:42", or "1:02:07" past an hour: how a time is shown and cited. */
export function clock(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0
    ? `${String(hours)}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${String(minutes)}:${rest}`;
}

/**
 * What a picture costs a vision model that counts 32-pixel patches: the patches, held to the most
 * it takes (it scales a larger picture down), times the model's multiplier. An estimate for the
 * lane's budget, not a bill.
 */
export function visionTokens(
  width: number,
  height: number,
  rules: VideoMomentRules["visionTokens"]
) {
  const patches =
    Math.ceil(width / rules.patchPx) * Math.ceil(height / rules.patchPx);
  return Math.ceil(Math.min(patches, rules.mostPatches) * rules.multiplier);
}

/** About four characters a token, for words. */
export const textTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * Where pass 2 draws its stills (MVQ5): for each moment, in the order asked, the moment and the
 * stills either side, inside the film, none within a third of a second of another, a dozen at
 * most. Each still knows the moment it is for.
 */
export function lookTimes(
  moments: readonly number[],
  durationSeconds: number,
  look: VideoMomentRules["look"]
) {
  const last = Math.max(0, durationSeconds - 0.05);
  const kept = [
    ...new Set(
      moments
        .filter((moment) => Number.isFinite(moment) && moment >= 0)
        .map((moment) => Math.min(last, Math.round(moment * 100) / 100))
    ),
  ].slice(0, look.mostMoments);
  const offsets =
    look.stillsPerMoment >= 3
      ? [0, -look.aroundSeconds, look.aroundSeconds]
      : look.stillsPerMoment === 2
        ? [0, look.aroundSeconds]
        : [0];
  const stills: { at: number; moment: number }[] = [];
  for (const offset of offsets) {
    for (const moment of kept) {
      if (stills.length >= look.mostStills) break;
      const at =
        Math.round(Math.min(last, Math.max(0, moment + offset)) * 100) / 100;
      if (stills.some((still) => Math.abs(still.at - at) < 0.34)) continue;
      stills.push({ at, moment });
    }
  }
  return {
    moments: kept,
    stills: stills.toSorted((a, b) => a.at - b.at),
  };
}

/** A moment the model named, "3:42", "1:02:07" or seconds, as seconds; undefined otherwise. */
export function momentSeconds(value: string | number) {
  const given = z.number().nonnegative().safeParse(value);
  if (given.success) return given.data;
  const text = z.string().safeParse(value);
  if (!text.success) return undefined;
  const match = /^\s*(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)\s*$/u.exec(
    text.data
  );
  if (!match) {
    const plain = /^\s*(\d+(?:\.\d+)?)\s*s?\s*$/u.exec(text.data)?.[1];
    return plain === undefined ? undefined : Number(plain);
  }
  const [, hours, minutes, seconds] = match;
  return (Number(hours ?? "0") * 60 + Number(minutes)) * 60 + Number(seconds);
}

/** The sound's container for a film's demuxer; an AVI's sound is not heard here. */
function soundContainerOf(
  container: VideoContainer
): AudioContainer | undefined {
  switch (container) {
    case "mp4":
      return "m4a";
    case "matroska":
      return "webm";
    case "ogg":
      return "ogg";
    default:
      return undefined;
  }
}

/** Runs inside a range, and the transcript held to `maxChars` with the cut said. */
function indexTranscript(
  segments: readonly TimedSegment[],
  range: { readonly fromSeconds: number; readonly toSeconds: number },
  maxChars: number
) {
  const inside = segments.filter(
    (segment) =>
      segment.endMs >= range.fromSeconds * 1000 &&
      segment.startMs <= range.toSeconds * 1000
  );
  const text = transcriptText(inside);
  if (text.length <= maxChars) return { text, cut: false };
  const kept = text.slice(0, maxChars);
  return { text: kept.slice(0, kept.lastIndexOf("\n") + 1), cut: true };
}

type SoundHeard = "heard" | "silent" | "none" | "not_heard";

export interface VideoIndex {
  readonly durationSeconds: number;
  readonly range: { readonly fromSeconds: number; readonly toSeconds: number };
  /** The film runs past what was indexed: a range is needed for the rest. */
  readonly runsOn: boolean;
  readonly stills: readonly { readonly at: number; readonly scene: boolean }[];
  readonly sheet: ReadVideo["sheet"];
  readonly sceneChangesAt: readonly number[];
  readonly sound: SoundHeard;
  readonly timed: boolean;
  /** "[03:41] Speaker 2: ..." a run a line, as data. Empty when nothing timed was heard. */
  readonly transcript: string;
  readonly transcriptCut: boolean;
  /** Without times, the words alone. */
  readonly untimedWords: string;
  readonly cardRemoved: boolean;
  readonly unsure: boolean;
}

interface IndexPorts {
  readonly media: Pick<MediaPort, "readVideo" | "transcodeAudio">;
  readonly voice: Pick<VoicePort, "transcribe">;
}

function needsVideo(
  media: Pick<MediaPort, "readVideo">
): NonNullable<MediaPort["readVideo"]> {
  const read = media.readVideo;
  if (read === undefined) {
    throw new PortError(
      mediaFailureCodes.unsupported,
      "Nothing here opens video."
    );
  }
  return read.bind(media);
}

/**
 * Pass 1 (MVQ1, MVQ2, MVQ3): the stills of a film, or of a range of it, on one picture, and its
 * sound heard with times through the timed recording's own path (B2), untimed where no
 * transcriber here gives times. A film longer than `indexMostSeconds` is indexed to there, and the
 * result says a range is needed for the rest.
 */
export async function indexVideo(
  input: {
    readonly bytes: Uint8Array;
    readonly container: VideoContainer;
    readonly range?: {
      readonly fromSeconds: number;
      readonly toSeconds: number;
    };
    readonly languageHints?: readonly string[] | undefined;
  },
  ports: IndexPorts,
  rules: VideoMomentRules,
  recording: RecordingLimits,
  ctl: Ctl
): Promise<VideoIndex> {
  const read = needsVideo(ports.media);
  const from = Math.max(0, input.range?.fromSeconds ?? 0);
  const asked =
    input.range === undefined
      ? undefined
      : Math.min(
          Math.max(from + 1, input.range.toSeconds),
          from + rules.indexMostSeconds
        );
  const lookedTo = asked ?? rules.indexMostSeconds;
  const seen = await read(
    {
      bytes: input.bytes,
      container: input.container,
      maxFrames: rules.indexMostStills,
      maxSidePx: rules.indexSidePx,
      maxSeconds: Math.min(rules.mostSeconds, lookedTo),
      maxMs: rules.indexMs,
      sound: "none",
      // A range has its stills spread over it alone; the scene stills are for a whole film.
      ...(asked === undefined
        ? { spread: rules.spread }
        : {
            at: spreadAcross(from, asked, rules),
          }),
    },
    ctl
  );
  const toSeconds = Math.min(seen.durationSeconds, lookedTo);
  const range = { fromSeconds: from, toSeconds };
  let sound: SoundHeard = "none";
  let timed = false;
  let transcript = "";
  let transcriptCut = false;
  let untimedWords = "";
  let cardRemoved = false;
  let unsure = false;
  const soundContainer = soundContainerOf(input.container);
  if (soundContainer !== undefined) {
    try {
      const heard = await hearRecording(
        {
          bytes: input.bytes,
          container: soundContainer,
          speakers: true,
          languageHints: input.languageHints,
        },
        ports,
        { ...recording, segments: rules.segments },
        ctl
      );
      cardRemoved = heard.cardRemoved;
      unsure = heard.unsure;
      timed = heard.timed;
      if (heard.transcript.text.trim() === "") {
        sound = "silent";
      } else {
        sound = "heard";
        if (heard.timed) {
          const shown = indexTranscript(
            heard.transcript.segments,
            range,
            rules.transcriptMaxChars
          );
          transcript = shown.text;
          transcriptCut = shown.cut;
        } else {
          // Untimed words were never split by run, so the card scan reads them here.
          const scan = scanForCards(heard.transcript.text);
          cardRemoved ||= scan.verdict === "card";
          untimedWords = scan.scrubbed.slice(0, rules.transcriptMaxChars);
          transcriptCut = scan.scrubbed.length > rules.transcriptMaxChars;
        }
      }
    } catch (cause) {
      // A film with no sound track has nothing to hear; anything else is said as not heard.
      sound =
        cause instanceof PortError &&
        cause.code === mediaFailureCodes.unreadable
          ? "none"
          : "not_heard";
    }
  }
  return {
    durationSeconds: seen.durationSeconds,
    range,
    runsOn: seen.durationSeconds > toSeconds + 0.5,
    stills: seen.frames.map((frame) => ({
      at: frame.atSeconds,
      scene: frame.scene === true,
    })),
    sheet: seen.sheet,
    sceneChangesAt: (seen.sceneChangesAt ?? []).filter(
      (at) => at >= from && at <= toSeconds
    ),
    sound,
    timed,
    transcript,
    transcriptCut,
    untimedWords,
    cardRemoved,
    unsure,
  };
}

/** A range's stills, by the table for its own length, moved on to where it starts. */
function spreadAcross(from: number, to: number, rules: VideoMomentRules) {
  return thinned(
    spreadTimes(to - from, rules.spread).evenAt,
    rules.indexMostStills
  ).map((at) => Math.round((from + at) * 100) / 100);
}

interface LookedStill {
  readonly at: number;
  /** The moment asked for that this still is beside. */
  readonly moment: number;
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg";
  readonly width: number;
  readonly height: number;
}

/**
 * Pass 2 (MVQ5): sharp stills around each moment, from the original. A moment past the film's end
 * is drawn at its last frame and said to be so by its time.
 */
export async function lookAtMoments(
  input: {
    readonly bytes: Uint8Array;
    readonly container: VideoContainer;
    readonly moments: readonly number[];
  },
  media: Pick<MediaPort, "readVideo">,
  rules: VideoMomentRules,
  ctl: Ctl
) {
  const read = needsVideo(media);
  // The film's length is known only once it is open, so the times are fitted after: a first
  // read asks for them as named, and anything past the end draws nothing.
  const planned = lookTimes(input.moments, rules.mostSeconds, rules.look);
  const seen = await read(
    {
      bytes: input.bytes,
      container: input.container,
      maxFrames: rules.look.mostStills,
      maxSidePx: rules.look.sidePx,
      maxSeconds: rules.mostSeconds,
      maxMs: rules.lookMs,
      sound: "none",
      at: planned.stills.map((still) => still.at),
    },
    ctl
  );
  const fitted = lookTimes(input.moments, seen.durationSeconds, rules.look);
  const missing = fitted.stills.filter(
    (still) =>
      !seen.frames.some((frame) => Math.abs(frame.atSeconds - still.at) < 0.01)
  );
  // Moments past the end come again at the film's last moment, in one more read.
  const again =
    missing.length === 0
      ? []
      : (
          await read(
            {
              bytes: input.bytes,
              container: input.container,
              maxFrames: missing.length,
              maxSidePx: rules.look.sidePx,
              maxSeconds: rules.mostSeconds,
              maxMs: rules.lookMs,
              sound: "none",
              at: missing.map((still) => still.at),
            },
            ctl
          )
        ).frames;
  const frames = [...seen.frames, ...again];
  const stills: LookedStill[] = fitted.stills.flatMap((still) => {
    const frame = frames.find(
      (drawn) => Math.abs(drawn.atSeconds - still.at) < 0.01
    );
    return frame === undefined
      ? []
      : [
          {
            at: frame.atSeconds,
            moment: still.moment,
            bytes: frame.bytes,
            mediaType: frame.mediaType,
            width: frame.width,
            height: frame.height,
          },
        ];
  });
  return {
    durationSeconds: seen.durationSeconds,
    moments: fitted.moments,
    stills,
  };
}

/** The index's words for the model: what it holds, then the transcript as data. */
export function indexWords(index: VideoIndex) {
  const scenes = index.stills.filter((still) => still.scene);
  return [
    `Video ${clock(index.durationSeconds)} long${
      index.range.fromSeconds > 0 || index.runsOn
        ? `, indexed from ${clock(index.range.fromSeconds)} to ${clock(index.range.toSeconds)}`
        : ""
    }.`,
    index.stills.length === 0
      ? "No still could be drawn."
      : `${String(index.stills.length)} small stills on one picture, each marked with its time, at ${index.stills.map((still) => clock(still.at)).join(", ")}.`,
    scenes.length === 0
      ? ""
      : `The picture changes at ${scenes.map((still) => clock(still.at)).join(", ")}.`,
  ]
    .filter((line) => line !== "")
    .join(" ");
}

/**
 * A film sent in chat, heard with its times (MVQ3): its sound with nothing taken out, so a word
 * heard at 75 s was said 75 s in, in runs a [mm:ss] points at. Undefined where no transcriber here
 * gives times, or none came back, and then the caller hears the squeezed sound without them.
 */
export async function hearFilmTimed(
  audio: TranscodedAudio,
  voice: Pick<VoicePort, "transcribe">,
  languageHints: readonly string[] | undefined,
  segments: SegmentRules,
  ctl: Ctl
) {
  try {
    const heard = await voice.transcribe(
      { audio, languageHints, timed: true, speakers: true },
      ctl
    );
    if (heard.words === undefined) return undefined;
    const runs = segmentsOf(heard.words, segments);
    return {
      lines: transcriptText(runs),
      plain: runs.map((run) => run.text).join(" "),
      unsure: heard.unsure === true,
    };
  } catch {
    return undefined;
  }
}

/**
 * Whether a card is seen in any of a video's stills, read by the page reader before the reply
 * model sees one (decision MY1): the same reading and card check a photo gets (FCG3), on each
 * picture as it would go to the model, one after another, stopping at the first. A still whose
 * read fails is one the guard could not check, so the answer is `unchecked` and the stills are
 * held back as for a card (KG1); with no reader on this stack, the caller sends the stills as
 * before.
 */
export async function cardSeenInStills(
  reader: OcrPort,
  stills: readonly {
    readonly bytes: Uint8Array;
    readonly mediaType: "image/jpeg" | "image/png";
  }[],
  signal?: AbortSignal
): Promise<"card" | "clean" | "unchecked"> {
  for (const still of stills) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One read at a time, stopping at a card.
    const page = await readScanOrFailed(
      reader,
      { bytes: still.bytes, mimeType: still.mediaType },
      "page",
      signal
    );
    if (page === "failed") return "unchecked";
    if (page !== undefined && maskCardsInFile(page.text).verdict !== "clean")
      return "card";
  }
  return "clean";
}
