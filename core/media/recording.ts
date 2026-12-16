/**
 * A long recording heard with its times (the files-and-media round, B2; decisions MTH1 to MTH6): a
 * meeting, a lecture or an interview of up to three hours becomes words with their times and who
 * said them, in runs a [mm:ss] line points at, and the model's summary and action items cite those
 * runs, never a time of its own.
 *
 * - The sound is re-encoded on our host to mono Opus at 32 kbps (an hour is about 14.4 MB), with no
 *   name, metadata or picture from the file, and sent as one request up to `pieceSeconds`, so one
 *   voice keeps one label throughout.
 * - Past that it is cut at a pause: the next piece starts in the longest silence of the last
 *   `lookBackSeconds` heard, each piece's times are moved on by where it started, and the voices
 *   are named per part, which the result says. Nothing past `mostSeconds` is heard.
 * - Where no adapter here can give times (a market without the feature, or a vendor that has
 *   none), it is heard without them in pieces of `untimedPieceSeconds`, and the result says so.
 *
 * What comes back is someone's speech and a vendor's guess at it: a card number read out is taken
 * out before anything is written, and the words reach a model only as data. Pure.
 */
import { cardPlaces, scanForCards } from "@core/safety/card-guard";
import { asUntrustedData } from "@core/safety/untrusted";
import { EmptyChainError, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AudioContainer, MediaPort } from "@core/ports/media";
import type {
  AudioInput,
  HeardEvent,
  TimedSegment,
  TimedWord,
  Transcript,
  VoicePort,
} from "@core/ports/voice";
import { joinRegistered } from "@core/control-plane/registry/join";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { segmentsOf, stamp } from "./captions";
import type { SegmentRules } from "./captions";

export interface RecordingLimits {
  /** One request to the transcriber holds at most this much, so its voices stay one set. */
  readonly pieceSeconds: number;
  /** Nothing past this is heard. */
  readonly mostSeconds: number;
  /** Where to look back from a piece's end for the pause to cut at. */
  readonly lookBackSeconds: number;
  /** Without times, pieces are cut here, where no pause can be seen. */
  readonly untimedPieceSeconds: number;
  /** One re-encoded piece is never more than this. */
  readonly maxPieceBytes: number;
  readonly transcodeMs: number;
  readonly transcribeMs: number;
  readonly segments: SegmentRules;
}

export interface HeardRecording {
  /** Words and events in ms from the recording's start; segments made from them. */
  readonly transcript: Transcript & {
    readonly words: readonly TimedWord[];
    readonly segments: readonly TimedSegment[];
    readonly events: readonly HeardEvent[];
  };
  /** False where no transcriber here could give times: then `words` and `segments` are empty. */
  readonly timed: boolean;
  readonly parts: number;
  /** Heard in several requests with voices asked for, so "Speaker 1" in part 2 may be anyone. */
  readonly speakersPerPart: boolean;
  /** The recording runs on past what is heard, from here. */
  readonly stoppedAtMs?: number | undefined;
  /** Spoken card numbers were taken out. */
  readonly cardRemoved: boolean;
  readonly unsure: boolean;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Ports {
  readonly media: Pick<MediaPort, "transcodeAudio">;
  readonly voice: Pick<VoicePort, "transcribe">;
}

/**
 * How long an Ogg Opus file runs, from its last page's granule position less the pre-skip in its
 * head: 48,000 to a second whatever the rate it was made at (RFC 7845). Undefined for anything else.
 */
export function oggOpusDurationMs(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isAt = (at: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      if (bytes[at + index] !== text.charCodeAt(index)) return false;
    }
    return true;
  };
  let last = -1;
  for (let at = bytes.length - 27; at >= 0; at -= 1) {
    if (isAt(at, "OggS")) {
      last = at;
      break;
    }
  }
  if (last === -1) return undefined;
  let head = -1;
  for (let at = 0; at + 19 <= Math.min(bytes.length, 4096); at += 1) {
    if (isAt(at, "OpusHead")) {
      head = at;
      break;
    }
  }
  if (head === -1) return undefined;
  const granule = Number(view.getBigUint64(last + 6, true));
  const preSkip = view.getUint16(head + 10, true);
  if (!Number.isFinite(granule) || granule <= preSkip) return undefined;
  return Math.round(((granule - preSkip) / 48_000) * 1000);
}

/**
 * Where to cut a piece that runs on: the middle of the longest silence between words in the last
 * `lookBackMs` before its end, so no word is cut in two. With no words there, the end itself.
 */
export function cutAtPause(
  words: readonly TimedWord[],
  pieceEndMs: number,
  lookBackMs: number
) {
  const from = pieceEndMs - lookBackMs;
  // The last word may be cut by the piece's end itself, so it is never a side of the pause.
  const near = words.filter(
    (word) => word.endMs >= from && word.endMs < pieceEndMs - 50
  );
  let best: { gap: number; at: number } | undefined;
  for (const [index, word] of near.entries()) {
    const next = near[index + 1];
    if (next === undefined) break;
    const gap = next.startMs - word.endMs;
    if (gap > 0 && (best === undefined || gap >= best.gap)) {
      best = { gap, at: Math.round(word.endMs + gap / 2) };
    }
  }
  return best?.at ?? pieceEndMs;
}

interface Part {
  readonly offsetMs: number;
  readonly words: readonly TimedWord[];
  readonly events: readonly HeardEvent[];
}

/**
 * Pieces joined into one recording's times: each word moved on by its piece's start, and each
 * vendor label ("speaker_0") named "Speaker 1" and on, in the order voices are first heard. With
 * more than one part each part's voices are named apart, since a vendor's labels hold within one
 * request only.
 */
function joinParts(parts: readonly Part[]) {
  const words: TimedWord[] = [];
  const events: HeardEvent[] = [];
  for (const [index, part] of parts.entries()) {
    const names = new Map<string, string>();
    const nameOf = (label: string) => {
      const known = names.get(label);
      if (known !== undefined) return known;
      const named = `Speaker ${String(names.size + 1)}${parts.length > 1 ? ` (part ${String(index + 1)})` : ""}`;
      names.set(label, named);
      return named;
    };
    for (const word of part.words) {
      words.push({
        text: word.text,
        startMs: word.startMs + part.offsetMs,
        endMs: word.endMs + part.offsetMs,
        speaker: word.speaker === undefined ? undefined : nameOf(word.speaker),
      });
    }
    for (const event of part.events) {
      events.push({
        text: event.text,
        startMs: event.startMs + part.offsetMs,
        endMs: event.endMs + part.offsetMs,
      });
    }
  }
  return { words, events };
}

/** Whether a timed request found no transcriber that can give times here. */
function noTimesHere(cause: unknown) {
  return (
    cause instanceof EmptyChainError ||
    (cause instanceof PortError &&
      (cause.code === "adapter.unsupported" ||
        cause.code.startsWith("toggle.")))
  );
}

const hasDigit = /\p{N}/u;

/**
 * A card number read out, taken out of the words before anything is written or kept: in each run
 * the card scan flags, every word with a figure in it goes (card-guard, decision VL4). The words
 * are also read as one text, so a number a pause or a run's 30 s end splits across runs, which no
 * run holds whole, goes too, with the figures of every run it touches (decision MY6).
 */
function withoutCards(words: readonly TimedWord[], rules: SegmentRules) {
  const segments = segmentsOf(words, rules);
  let text = "";
  const spans = words.map((word) => {
    if (text !== "") text += " ";
    const start = text.length;
    text += word.text;
    return { start, end: text.length };
  });
  const places = scanForCards(text).verdict === "card" ? cardPlaces(text) : [];
  const inPlace = words.map((_word, index) => {
    const span = spans[index];
    return (
      span !== undefined &&
      places.some((place) => span.start < place.end && span.end > place.start)
    );
  });
  const flagged = segments.filter(
    (segment) =>
      scanForCards(segment.text).verdict === "card" ||
      words.some(
        (word, index) =>
          inPlace[index] === true &&
          word.startMs >= segment.startMs &&
          word.endMs <= segment.endMs
      )
  );
  if (flagged.length === 0) return { words, removed: false };
  const inFlagged = (word: TimedWord) =>
    flagged.some(
      (segment) =>
        word.startMs >= segment.startMs && word.endMs <= segment.endMs
    );
  return {
    words: words.map((word, index) =>
      inPlace[index] === true || (inFlagged(word) && hasDigit.test(word.text))
        ? { ...word, text: "[removed]" }
        : word
    ),
    removed: true,
  };
}

async function piece(
  bytes: Uint8Array,
  container: AudioContainer,
  fromSeconds: number,
  seconds: number,
  to: "ogg-opus" | "m4a",
  ports: Ports,
  limits: RecordingLimits,
  ctl: Ctl
) {
  const made = await ports.media.transcodeAudio(
    {
      bytes,
      container,
      to,
      profile: "speech",
      maxSeconds: seconds,
      fromSeconds,
      maxMs: limits.transcodeMs,
    },
    ctl
  );
  if (made.bytes.length > limits.maxPieceBytes) {
    throw new PortError(
      "voice.too_large",
      "One piece of this recording is over the transcriber's limit."
    );
  }
  return made;
}

/** Heard with no times, in fixed pieces, where no transcriber here gives them. */
async function hearUntimed(
  input: Parameters<typeof hearRecording>[0],
  ports: Ports,
  limits: RecordingLimits,
  ctl: Ctl
): Promise<HeardRecording> {
  const texts: string[] = [];
  let unsure = false;
  let fromSeconds = 0;
  let parts = 0;
  let stoppedAtMs: number | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each piece follows the last, one in memory at a time. */
  for (;;) {
    const seconds = Math.min(
      limits.untimedPieceSeconds,
      limits.mostSeconds - fromSeconds
    );
    const made = await piece(
      input.bytes,
      input.container,
      fromSeconds,
      seconds,
      "m4a",
      ports,
      limits,
      ctl
    );
    const heard = await ports.voice.transcribe(
      { audio: made, languageHints: input.languageHints },
      ctl
    );
    texts.push(heard.text.trim());
    unsure ||= heard.unsure === true;
    parts += 1;
    fromSeconds += seconds;
    if (!made.truncated) break;
    if (fromSeconds >= limits.mostSeconds) {
      stoppedAtMs = fromSeconds * 1000;
      break;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const scan = scanForCards(texts.filter((text) => text !== "").join("\n\n"));
  return {
    transcript: { text: scan.scrubbed, words: [], segments: [], events: [] },
    timed: false,
    parts,
    speakersPerPart: false,
    stoppedAtMs,
    cardRemoved: scan.verdict === "card",
    unsure,
  };
}

/** A piece too short for a transcriber to take: what is left past the last cut is silence. */
const shortestPieceMs = 200;

/**
 * A recording heard with its times, piece by piece. Throws the transcriber's or transcoder's own
 * `PortError` for anything but a missing way to get times, which is heard untimed instead.
 */
export async function hearRecording(
  input: {
    readonly bytes: Uint8Array;
    readonly container: AudioContainer;
    readonly speakers: boolean;
    readonly languageHints?: readonly string[] | undefined;
  },
  ports: Ports,
  limits: RecordingLimits,
  ctl: Ctl
): Promise<HeardRecording> {
  const parts: Part[] = [];
  let unsure = false;
  let fromMs = 0;
  let durationMs = 0;
  let stoppedAtMs: number | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each piece starts where the last one was cut. */
  for (;;) {
    const seconds = Math.min(
      limits.pieceSeconds,
      limits.mostSeconds - fromMs / 1000
    );
    const made = await piece(
      input.bytes,
      input.container,
      fromMs / 1000,
      seconds,
      "ogg-opus",
      ports,
      limits,
      ctl
    );
    const pieceMs = oggOpusDurationMs(made.bytes);
    if (
      parts.length > 0 &&
      pieceMs !== undefined &&
      pieceMs < shortestPieceMs
    ) {
      break;
    }
    const audio: Mutable<AudioInput> = {
      bytes: made.bytes,
      mediaType: made.mediaType,
    };
    if (pieceMs !== undefined) audio.durationMs = pieceMs;
    let heard: Transcript;
    try {
      heard = await ports.voice.transcribe(
        {
          audio,
          languageHints: input.languageHints,
          timed: true,
          speakers: input.speakers,
        },
        ctl
      );
    } catch (cause) {
      if (parts.length === 0 && noTimesHere(cause)) {
        return hearUntimed(input, ports, limits, ctl);
      }
      throw cause;
    }
    // A transcriber that answered without the times it was asked for is not trusted for them.
    if (heard.words === undefined) {
      if (parts.length === 0) return hearUntimed(input, ports, limits, ctl);
      throw new PortError(
        "voice.unreadable",
        "The transcriber stopped giving times part way."
      );
    }
    unsure ||= heard.unsure === true;
    const lastEnd = heard.words.at(-1)?.endMs ?? 0;
    const spanMs = pieceMs ?? heard.durationMs ?? lastEnd;
    const reachesTheEnd = fromMs + spanMs >= limits.mostSeconds * 1000 - 50;
    const runsOn = made.truncated && !reachesTheEnd;
    const keptMs = runsOn
      ? cutAtPause(heard.words, spanMs, limits.lookBackSeconds * 1000)
      : spanMs;
    parts.push({
      offsetMs: fromMs,
      words: heard.words.filter((word) => !runsOn || word.endMs <= keptMs),
      events: (heard.events ?? []).filter(
        (event) => !runsOn || event.startMs < keptMs
      ),
    });
    durationMs = fromMs + keptMs;
    if (!made.truncated) break;
    if (!runsOn) {
      stoppedAtMs = durationMs;
      break;
    }
    // A cut that moves nothing on would hear the same piece for ever.
    if (keptMs <= 0) break;
    fromMs += keptMs;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const joined = joinParts(parts);
  const clean = withoutCards(joined.words, limits.segments);
  const segments = segmentsOf(clean.words, limits.segments);
  return {
    transcript: {
      text: segments.map((segment) => segment.text).join(" "),
      durationMs,
      words: clean.words,
      segments,
      events: joined.events,
      unsure,
    },
    timed: true,
    parts: parts.length,
    speakersPerPart:
      parts.length > 1 &&
      clean.words.some((word) => word.speaker !== undefined),
    stoppedAtMs,
    cardRemoved: clean.removed,
    unsure,
  };
}

// The model's notes --------------------------------------------------------------------------

/**
 * What the model is asked, with the runs numbered: it cites a run by number and quotes a few of
 * its words, and code turns that into a time. A time it wrote itself is never shown.
 */
export function notesPrompt(
  prompts: RegistryView,
  input: {
    readonly segments: readonly TimedSegment[];
    readonly maxChars: number;
    readonly ask?: string | undefined;
  }
) {
  const lines: string[] = [];
  let used = 0;
  let cut = false;
  for (const [index, segment] of input.segments.entries()) {
    const who = segment.speaker === undefined ? "" : `${segment.speaker}: `;
    const line = `#${String(index + 1)} [${stamp(segment.startMs)}] ${who}${segment.text}`;
    if (used + line.length + 1 > input.maxChars) {
      cut = true;
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  // The seed and, when the transcript was cut, the sentence that says so, joined by a space as
  // the literals were (`system/recording-notes`, PRG41).
  const system = joinRegistered(
    [
      prompts.text("system/recording-notes"),
      ...(cut ? [prompts.text("system/recording-notes.cut")] : []),
    ],
    " "
  );
  const asked =
    input.ask === undefined || input.ask.trim() === ""
      ? ""
      : `Their question: ${asUntrustedData(input.ask.trim())}\n\n`;
  return {
    system,
    user: `${asked}${asUntrustedData(lines.join("\n"))}`,
    cut,
  };
}

export interface ModelNotes {
  readonly summary: string;
  readonly actions: readonly {
    readonly text: string;
    readonly run: number;
    readonly quote?: string | undefined;
  }[];
  readonly answer?: string | undefined;
}

export interface PlacedNotes {
  readonly summary: string;
  readonly actions: readonly {
    readonly at: string;
    readonly atMs: number;
    readonly text: string;
  }[];
  readonly answer: string;
}

const tokensOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKC")
    .replaceAll(/[^\p{L}\p{M}\p{N}']+/gu, " ")
    .trim()
    .split(" ")
    .filter((token) => token !== "");

/**
 * When in a run its quote starts: the first word of the run from which the quote's words follow
 * in order. Undefined when the quote is not in that run.
 */
function quoteStartMs(
  words: readonly TimedWord[],
  segment: TimedSegment,
  quote: string
) {
  const wanted = tokensOf(quote);
  if (wanted.length === 0) return undefined;
  const inRun = words.filter(
    (word) => word.startMs >= segment.startMs && word.endMs <= segment.endMs
  );
  const said = inRun.map((word) => ({ word, tokens: tokensOf(word.text) }));
  const flat = said.flatMap(({ word, tokens }) =>
    tokens.map((token) => ({ token, word }))
  );
  for (let at = 0; at + wanted.length <= flat.length; at += 1) {
    if (wanted.every((token, offset) => flat[at + offset]?.token === token)) {
      return flat[at]?.word.startMs;
    }
  }
  return undefined;
}

/** "{#12}" as the run's [mm:ss]; a run that does not exist, and any time the model wrote, go. */
function cited(text: string, segments: readonly TimedSegment[]) {
  return (
    text
      // Only a bracketed time, which is a citation; "call at 3:30" keeps its time.
      .replaceAll(/\[\d{1,2}:\d{2}(?::\d{2})?\]/gu, "")
      .replaceAll(/\{#(\d{1,6})\}/gu, (_whole, number: string) => {
        const segment = segments[Number(number) - 1];
        return segment === undefined ? "" : `[${stamp(segment.startMs)}]`;
      })
      .replaceAll(/\s{2,}/gu, " ")
      .replaceAll(/\s+([,.;:!?])/gu, "$1")
      .trim()
  );
}

/**
 * The model's notes with every time put in by code: an action item at its quote's first word, or
 * at its run's start where the quote is not found, and one citing no real run left out.
 */
export function placeNotes(
  notes: ModelNotes,
  heard: {
    readonly words: readonly TimedWord[];
    readonly segments: readonly TimedSegment[];
  }
): PlacedNotes {
  const actions = notes.actions.flatMap((action) => {
    const segment = heard.segments[action.run - 1];
    if (segment === undefined) return [];
    const atMs =
      (action.quote === undefined
        ? undefined
        : quoteStartMs(heard.words, segment, action.quote)) ?? segment.startMs;
    const text = cited(action.text, heard.segments);
    return text === "" ? [] : [{ at: stamp(atMs), atMs, text }];
  });
  return {
    summary: cited(notes.summary, heard.segments),
    actions,
    answer: cited(notes.answer ?? "", heard.segments),
  };
}
