/**
 * Captions from timed words (B2, decision MTH5), checked the way a player reads them: SubRip and
 * WebVTT parsed back, with rising numbers, no overlaps, every cue inside the audio, at most two
 * lines of 42 characters and 7 s a cue, and nothing in a word that a player would read as markup.
 */
import { describe, expect, it } from "vitest";
import type { TimedWord } from "@core/ports/voice";
import {
  cueText,
  cuesOf,
  segmentsOf,
  srtOf,
  stamp,
  stampMs,
  transcriptText,
  vttOf,
} from "../captions";

const rules = {
  maxLineChars: 42,
  maxLines: 2,
  maxCueMs: 7_000,
  pauseMs: 1_000,
};

/** An hour of talk built in code: three voices taking turns, words of every length, and pauses. */
function anHourOfWords() {
  const vocabulary = [
    "we",
    "should",
    "ship",
    "the",
    "quarterly",
    "report",
    "before",
    "Friday",
    "internationalisation",
    "and",
    "follow",
    "up",
    "with",
    "procurement",
    "OK",
  ];
  const words: TimedWord[] = [];
  let at = 400;
  let index = 0;
  while (at < 3_599_000) {
    const speaker = `speaker_${String(Math.floor(index / 37) % 3)}`;
    const text = vocabulary[(index * 7) % vocabulary.length] ?? "word";
    const length = 120 + text.length * 25;
    words.push({ text, startMs: at, endMs: at + length, speaker });
    at += length + (index % 23 === 0 ? 1_800 : 60);
    index += 1;
  }
  return { words, durationMs: 3_600_000 };
}

interface ParsedCue {
  readonly number: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly lines: readonly string[];
}

function clockMs(text: string) {
  const match = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/u.exec(text);
  if (!match) return Number.NaN;
  const [, h, m, s, ms] = match;
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const drawnLength = (line: string) =>
  Array.from(segmenter.segment(line)).length;

/** A strict reader: every block a number, a time line, and one or more lines of text. */
function parseCues(text: string, kind: "srt" | "vtt") {
  const header = "WEBVTT\n\n";
  const body = kind === "vtt" ? text.slice(header.length) : text;
  const cues: ParsedCue[] = body
    .trimEnd()
    .split("\n\n")
    .map((block) => {
      const [number, times, ...lines] = block.split("\n");
      const [start, arrow, end, ...rest] = (times ?? "").split(" ");
      return {
        number:
          arrow === "-->" && rest.length === 0 ? Number(number) : Number.NaN,
        startMs: clockMs(start ?? ""),
        endMs: clockMs(end ?? ""),
        lines: lines.map((line) =>
          line.replace(/^<v [^>]+>/u, "").replace(/^- /u, "")
        ),
      };
    });
  return { cues, headed: kind === "srt" || text.startsWith(header) };
}

/** Every way a parsed file breaks the rules, or none. */
function cueProblems(text: string, kind: "srt" | "vtt", durationMs: number) {
  const { cues, headed } = parseCues(text, kind);
  const problems: string[] = headed ? [] : ["no WEBVTT header"];
  if (cues.length === 0) problems.push("no cues");
  for (const [index, cue] of cues.entries()) {
    const at = `cue ${String(index + 1)}`;
    const previous = cues[index - 1];
    if (cue.number !== index + 1) problems.push(`${at} numbered wrong`);
    if (!(cue.endMs > cue.startMs)) problems.push(`${at} times`);
    if (cue.endMs - cue.startMs > 7_000) problems.push(`${at} over 7 s`);
    if (cue.endMs > durationMs) problems.push(`${at} past the audio`);
    if (cue.lines.length === 0 || cue.lines.length > 2) {
      problems.push(`${at} lines`);
    }
    if (cue.lines.some((line) => drawnLength(line) > 42)) {
      problems.push(`${at} over 42`);
    }
    if (cue.lines.some((line) => /-->|<|>|\{|\}/u.test(line))) {
      problems.push(`${at} markup`);
    }
    if (previous !== undefined && cue.startMs < previous.endMs) {
      problems.push(`${at} overlaps`);
    }
  }
  return problems;
}

describe("captions from an hour of timed words", () => {
  const { words, durationMs } = anHourOfWords();
  const cues = cuesOf(words, rules, durationMs);

  it("writes SubRip a strict reader accepts: rising numbers, no overlaps, inside the audio, 2 x 42 and 7 s", () => {
    const text = srtOf(cues);
    expect(cueProblems(text, "srt", durationMs)).toEqual([]);
    // The last words are near the end, so the captions run the hour.
    expect(parseCues(text, "srt").cues.at(-1)?.endMs).toBeGreaterThan(
      durationMs - 10_000
    );
  });

  it("writes WebVTT the same, naming each voice where several spoke", () => {
    const text = vttOf(cues);
    expect(cueProblems(text, "vtt", durationMs)).toEqual([]);
    expect(text).toContain("<v speaker_1>");
  });

  it("never puts two voices in one cue, and keeps every word", () => {
    expect(cues.filter((cue) => cue.speaker === undefined)).toEqual([]);
    const said = cues.flatMap((cue) => cue.lines.join(" ").split(" "));
    expect(said).toHaveLength(words.length);
  });

  it("clamps a cue that would run past the audio or into the next", () => {
    const short = cuesOf(
      [
        { text: "first", startMs: 0, endMs: 5_000 },
        { text: "second", startMs: 3_000, endMs: 9_000 },
      ],
      { ...rules, maxLineChars: 6 },
      8_000
    );
    expect(short).toHaveLength(2);
    expect(short[0]?.endMs).toBeLessThanOrEqual(short[1]?.startMs ?? 0);
    expect(short[1]?.endMs).toBeLessThanOrEqual(8_000);
  });
});

describe("words built to break a caption file", () => {
  it("neutralises cue markers, tags, styling and control characters a speaker's words could carry", () => {
    const hostile: TimedWord[] = [
      { text: "-->", startMs: 0, endMs: 200 },
      { text: "<script>alert(1)</script>", startMs: 200, endMs: 400 },
      { text: "{\\an8}", startMs: 400, endMs: 600 },
      { text: "line\n\nbreak", startMs: 600, endMs: 800 },
      {
        text: `${String.fromCodePoint(0x20_2e)}evil`,
        startMs: 800,
        endMs: 1000,
      },
    ];
    const cues = cuesOf(hostile, rules, 2_000);
    const srt = srtOf(cues);
    const vtt = vttOf(cues);
    expect(cueProblems(srt, "srt", 2_000)).toEqual([]);
    expect(cueProblems(vtt, "vtt", 2_000)).toEqual([]);
    expect(`${srt}${vtt}`).not.toContain("<script>");
    expect(`${srt}${vtt}`).not.toContain(String.fromCodePoint(0x20_2e));
    expect(cueText("a --> b")).toBe("a → b");
  });

  it("cuts a word no line can hold into lines that fit", () => {
    const cues = cuesOf(
      [{ text: "x".repeat(100), startMs: 0, endMs: 1_000 }],
      rules,
      2_000
    );
    expect(cueProblems(srtOf(cues), "srt", 2_000)).toEqual([]);
  });

  it("keeps the joiners Hindi needs", () => {
    const joined = "\u0915\u094D\u200D\u0937";
    expect(cueText(joined)).toBe(joined);
  });
});

describe("runs and stamps", () => {
  it("starts a run at a new voice, a pause and its length cap, and writes [mm:ss] lines", () => {
    const words: TimedWord[] = [
      { text: "hello", startMs: 0, endMs: 300, speaker: "Speaker 1" },
      { text: "there.", startMs: 350, endMs: 700, speaker: "Speaker 1" },
      { text: "hi", startMs: 800, endMs: 1_000, speaker: "Speaker 2" },
      {
        text: "later",
        startMs: 3_725_000,
        endMs: 3_725_400,
        speaker: "Speaker 2",
      },
    ];
    const segments = segmentsOf(words, { maxMs: 30_000, pauseMs: 1_500 });
    expect(segments.map((segment) => segment.text)).toEqual([
      "hello there.",
      "hi",
      "later",
    ]);
    expect(transcriptText(segments).split("\n")).toEqual([
      "[00:00] Speaker 1: hello there.",
      "[00:00] Speaker 2: hi",
      "[1:02:05] Speaker 2: later",
    ]);
  });

  it("reads a stamp back to the second", () => {
    expect(stamp(221_900)).toBe("03:41");
    expect(stampMs("03:41")).toBe(221_000);
    expect(stampMs("1:02:05")).toBe(3_725_000);
    expect(stampMs("3:41pm")).toBeUndefined();
  });
});

describe("a voice's dash in SubRip (decision MY7)", () => {
  it("never takes a line past its 42 characters", () => {
    // What the live Scribe gave back: each voice's first line filled to the limit.
    const said = [
      [
        "Speaker 1",
        "The landing page is ready, but the pricing table still needs a final review.",
      ],
      [
        "Speaker 2",
        "Okay. Priya will send the revised budget to finance by Thursday.",
      ],
      ["Speaker 1", "Supercalifragilisticexpialidociouslylongwordsx and more"],
    ] as const;
    let at = 0;
    const words: TimedWord[] = said.flatMap(([speaker, text]) => {
      at += 2_000;
      return text.split(" ").map((word) => {
        const out = { text: word, startMs: at, endMs: at + 250, speaker };
        at += 300;
        return out;
      });
    });
    const srt = srtOf(cuesOf(words, rules, at + 1_000));
    expect(srt).toContain("- ");
    const lines = srt
      .split("\n")
      .filter(
        (line) => line !== "" && !/^\d+$/u.test(line) && !line.includes("-->")
      );
    expect(lines.filter((line) => drawnLength(line) > 42)).toEqual([]);
  });
});
