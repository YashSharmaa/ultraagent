/**
 * Captions and a timed transcript from heard words (the files-and-media round, B2; decision MTH5):
 * SubRip (.srt), WebVTT (.vtt) and plain text with [mm:ss] times (.txt). Every cue holds at most
 * two lines of 42 characters and 7 seconds, the broadcast rule of thumb, and starts at a new voice,
 * so one cue never mixes two speakers. A cue never overlaps the next and never runs past the audio.
 *
 * What is written is what someone said, so it is written as text and nothing else: a player reads
 * tags in a cue (`<i>`, `{\an8}`), and a line of "-->" or a blank line would start a cue of its
 * own, so none of them get through. Pure.
 */
import type { TimedSegment, TimedWord } from "@core/ports/voice";

export interface CaptionRules {
  readonly maxLineChars: number;
  readonly maxLines: number;
  readonly maxCueMs: number;
}

export interface SegmentRules {
  /** A segment is cut at a word boundary once it is this long. */
  readonly maxMs: number;
  /** A silence at least this long starts a new segment. */
  readonly pauseMs: number;
}

export interface Cue {
  readonly startMs: number;
  readonly endMs: number;
  readonly speaker?: string | undefined;
  readonly lines: readonly string[];
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");
const two = (value: number) => pad(value);

/** Said aloud, a time: "03:41" under an hour, "1:02:07" past it. */
export function stamp(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${String(hours)}:${two(minutes)}:${two(seconds)}`
    : `${two(minutes)}:${two(seconds)}`;
}

/** A stamp read back, "03:41" or "1:02:07", as ms; undefined for anything else. */
export function stampMs(text: string) {
  const match = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/u.exec(text.trim());
  if (!match) return undefined;
  const [, hours, minutes, seconds] = match;
  return (
    ((Number(hours ?? "0") * 60 + Number(minutes)) * 60 + Number(seconds)) *
    1000
  );
}

/** One line of what was said, safe in a cue: no control character, tag or cue marker. */
export function cueText(text: string) {
  return (
    text
      .normalize("NFC")
      // Control characters and the marks that turn text around; the joiners Indic scripts need stay.
      .replaceAll(
        /[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/gu,
        " "
      )
      .replaceAll("-->", "→")
      .replaceAll("<", "‹")
      .replaceAll(">", "›")
      .replaceAll("{", "(")
      .replaceAll("}", ")")
      .replaceAll(/\s+/gu, " ")
      .trim()
  );
}

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

/** What a reader counts as characters: a Hindi syllable or an emoji is one, as it is drawn. */
function graphemes(text: string) {
  return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
}

/** A word cut into pieces no longer than a line, for a word no line can hold. */
function pieces(word: string, maxChars: number) {
  const characters = graphemes(word);
  if (characters.length <= maxChars) return [word];
  const out: string[] = [];
  for (let at = 0; at < characters.length; at += maxChars) {
    out.push(characters.slice(at, at + maxChars).join(""));
  }
  return out;
}

const lengthOf = (text: string) => graphemes(text).length;

/** What opens a SubRip cue at a change of voice (`srtOf`). */
const voiceMark = "- ";

/**
 * Words wrapped greedily into lines; undefined when they need more lines than allowed. A cue's
 * first line keeps room for `voiceMark`, so a dash never takes it past the limit (decision MY7).
 */
function wrap(words: readonly string[], rules: CaptionRules) {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines.at(-1);
    const room =
      lines.length === 1
        ? rules.maxLineChars - voiceMark.length
        : rules.maxLineChars;
    if (last !== undefined && lengthOf(`${last} ${word}`) <= room) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
    if (lines.length > rules.maxLines) return undefined;
  }
  return lines;
}

/**
 * Cues from heard words, in their order: a new cue at a new voice, at a silence, and wherever one
 * more word would break a line, line or time rule. Times are clamped so no cue overlaps the next
 * or runs past `durationMs`.
 */
export function cuesOf(
  words: readonly TimedWord[],
  rules: CaptionRules & { readonly pauseMs: number },
  durationMs: number
): readonly Cue[] {
  interface Draft {
    startMs: number;
    endMs: number;
    speaker: string | undefined;
    words: string[];
  }
  const drafts: Draft[] = [];
  let open: Draft | undefined;
  for (const word of words) {
    const text = cueText(word.text);
    if (text === "") continue;
    // Cut to fit a first line too, which keeps room for the voice's dash (MY7).
    for (const piece of pieces(text, rules.maxLineChars - voiceMark.length)) {
      const fits =
        open !== undefined &&
        open.speaker === word.speaker &&
        word.startMs - open.endMs < rules.pauseMs &&
        word.endMs - open.startMs <= rules.maxCueMs &&
        wrap([...open.words, piece], rules) !== undefined;
      if (fits && open !== undefined) {
        open.words.push(piece);
        open.endMs = Math.max(open.endMs, word.endMs);
      } else {
        open = {
          startMs: word.startMs,
          endMs: word.endMs,
          speaker: word.speaker,
          words: [piece],
        };
        drafts.push(open);
      }
    }
  }
  const cues: Cue[] = [];
  for (const [index, draft] of drafts.entries()) {
    const previousEnd = cues.at(-1)?.endMs ?? 0;
    const next = drafts[index + 1];
    const startMs = Math.min(Math.max(draft.startMs, previousEnd), durationMs);
    const limit = Math.min(next?.startMs ?? durationMs, durationMs);
    // A word Scribe gave no length still shows for a moment, and never past the next cue.
    const endMs = Math.min(
      Math.max(draft.endMs, startMs + 300),
      startMs + rules.maxCueMs,
      limit
    );
    if (endMs <= startMs) continue;
    cues.push({
      startMs,
      endMs,
      speaker: draft.speaker,
      lines: wrap(draft.words, rules) ?? [draft.words.join(" ")],
    });
  }
  return cues;
}

function clock(ms: number, separator: "," | ".") {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(millis, 3)}`;
}

/** Whether to name voices at all: only when more than one was heard. */
function namesVoices(cues: readonly Cue[]) {
  return new Set(cues.map((cue) => cue.speaker)).size > 1;
}

/**
 * SubRip. SRT has no voice field, so where several voices were heard, a cue at a change of voice
 * opens with a dash, as subtitles mark a new speaker; the names are in the .txt and .vtt.
 */
export function srtOf(cues: readonly Cue[]) {
  const marks = namesVoices(cues);
  return cues
    .map((cue, index) => {
      const changed = marks && cue.speaker !== cues[index - 1]?.speaker;
      const lines = changed
        ? [`${voiceMark}${cue.lines[0] ?? ""}`, ...cue.lines.slice(1)]
        : cue.lines;
      return `${String(index + 1)}\n${clock(cue.startMs, ",")} --> ${clock(cue.endMs, ",")}\n${lines.join("\n")}\n`;
    })
    .join("\n");
}

/** WebVTT, each cue's voice in a `<v>` tag where several were heard. */
export function vttOf(cues: readonly Cue[]) {
  const marks = namesVoices(cues);
  const body = cues
    .map((cue, index) => {
      const voice =
        marks && cue.speaker !== undefined ? `<v ${cueText(cue.speaker)}>` : "";
      return `${String(index + 1)}\n${clock(cue.startMs, ".")} --> ${clock(cue.endMs, ".")}\n${voice}${cue.lines.join("\n")}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

/**
 * Runs of words: a new one at a new voice, at a silence of `pauseMs`, and at a word boundary
 * once one is `maxMs` long. These are what a [mm:ss] line and a model's citation point at.
 */
export function segmentsOf(
  words: readonly TimedWord[],
  rules: SegmentRules
): readonly TimedSegment[] {
  const segments: {
    speaker: string | undefined;
    startMs: number;
    endMs: number;
    words: string[];
  }[] = [];
  for (const word of words) {
    const open = segments.at(-1);
    if (
      open !== undefined &&
      open.speaker === word.speaker &&
      word.startMs - open.endMs < rules.pauseMs &&
      word.startMs - open.startMs < rules.maxMs
    ) {
      open.words.push(word.text);
      open.endMs = Math.max(open.endMs, word.endMs);
    } else {
      segments.push({
        speaker: word.speaker,
        startMs: word.startMs,
        endMs: word.endMs,
        words: [word.text],
      });
    }
  }
  return segments.map((segment): TimedSegment => ({
    speaker: segment.speaker,
    startMs: segment.startMs,
    endMs: segment.endMs,
    text: segment.words.join(" ").replaceAll(/\s+([,.!?;:])/gu, "$1"),
  }));
}

/** The transcript as text: one line a segment, "[03:41] Speaker 2: ...". */
export function transcriptText(segments: readonly TimedSegment[]) {
  const voices = new Set(segments.map((segment) => segment.speaker)).size > 1;
  return segments
    .map((segment) => {
      const who =
        voices && segment.speaker !== undefined
          ? `${cueText(segment.speaker)}: `
          : "";
      return `[${stamp(segment.startMs)}] ${who}${cueText(segment.text)}`;
    })
    .join("\n");
}
