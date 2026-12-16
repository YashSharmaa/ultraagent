/**
 * The timed-recording lane (the files-and-media round, B2; decisions MTH1 to MTH6), on the real
 * stack in one process: the composition at `internal` with its gate, the real transcoder (ffmpeg),
 * the real ElevenLabs adapter, the real model for the notes, and the caption writer. Two modes:
 *
 * - `fake`: an hour of sound made here, never committed, and Scribe answered by a fake that reads
 *   what it was sent (it must be Ogg Opus an hour long, asked for words and voices) and returns a
 *   meeting's words with three planted action items. The transcript must cover 60:00 to within
 *   1 s, the three items must come back at their [mm:ss] to within 2 s, and the .srt must read.
 * - `live`, the final gate: a short meeting spoken by our own text to speech (the deployment's
 *   voice through our speech adapter, and a stock macOS system voice on this machine for the second
 *   speaker), never a real person's voice, heard by the real Scribe. Under $0.05.
 *
 * Nothing is sent to anyone: there is no channel here. Delivery of the .srt over Telegram is the
 * e2e-media lane's, through `transcribe_audio`.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { timedRecordings } from "@config/settings";
import { cuesOf, srtOf, stamp } from "@core/media/captions";
import {
  hearRecording,
  notesPrompt,
  oggOpusDurationMs,
  placeNotes,
} from "@core/media/recording";
import type { HeardRecording } from "@core/media/recording";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import type { LlmPort } from "@core/ports/llm";
import type { MediaPort } from "@core/ports/media";
import type { VoicePort } from "@core/ports/voice";
import { seedPrompts } from "@tests/helpers/prompts";

/** The parts of a composed stack this lane uses. */
export interface LaneStack {
  readonly media: Pick<MediaPort, "transcodeAudio">;
  readonly voice: VoicePort;
  readonly llm: Pick<LlmPort, "complete">;
}

type LaneCtl = Ctl;

/** A line said in the made-up meeting, at a time of our choosing. */
interface Line {
  readonly atMs: number;
  readonly speaker: 0 | 1;
  readonly text: string;
}

/** The three action items planted in the hour, by made-up people, at odd times. */
const plantedActions: readonly Line[] = [
  {
    atMs: 433_400,
    speaker: 0,
    text: "Priya will send the revised budget to finance by Thursday.",
  },
  {
    atMs: 1_902_000,
    speaker: 1,
    text: "Arjun will book the venue for the team offsite next month.",
  },
  {
    atMs: 3_128_700,
    speaker: 0,
    text: "Meera will draft the hiring plan and share it on Monday.",
  },
];

const filler = [
  "We went through the numbers for the last quarter.",
  "The pilot customers liked the new onboarding flow.",
  "Support tickets are down a little since the release.",
  "There is still some confusion about the pricing page.",
  "The design review is moving to the afternoon slot.",
  "Let's keep an eye on the churn figures this month.",
];

/** The fake meeting's lines through `totalMs`: a line every five seconds, voices in turns. */
export function meetingLines(totalMs: number): readonly Line[] {
  const lines: Line[] = [];
  for (let at = 1_000; at + 4_500 < totalMs; at += 5_000) {
    const planted = plantedActions.find(
      (line) => line.atMs >= at - 2_500 && line.atMs < at + 2_500
    );
    if (planted) {
      lines.push(planted);
      continue;
    }
    const index = Math.floor(at / 5_000);
    lines.push({
      atMs: at,
      speaker: Math.floor(index / 6) % 2 === 0 ? 0 : 1,
      text: filler[index % filler.length] ?? "Okay.",
    });
  }
  return lines;
}

/** Scribe's answer for a piece: each line's words, 320 ms a word, with spacing between. */
function scribeAnswerFor(lines: readonly Line[], pieceMs: number) {
  const words: unknown[] = [];
  for (const line of lines) {
    let at = line.atMs;
    for (const word of line.text.split(" ")) {
      if (at + 300 > pieceMs) break;
      words.push({
        text: word,
        type: "word",
        logprob: -0.05,
        start: at / 1000,
        end: (at + 300) / 1000,
        speaker_id: `speaker_${String(line.speaker)}`,
      });
      words.push({
        text: " ",
        type: "spacing",
        logprob: 0,
        start: (at + 300) / 1000,
        end: (at + 320) / 1000,
      });
      at += 320;
    }
  }
  return {
    text: lines.map((line) => line.text).join(" "),
    language_code: "eng",
    language_probability: 0.99,
    audio_duration_secs: pieceMs / 1000,
    words,
  };
}

/** What the fake Scribe saw, so the lane can say what reached it. */
export interface FakeScribeLog {
  readonly uploads: {
    readonly bytes: number;
    readonly durationMs: number | undefined;
    readonly diarize: string | null;
  }[];
}

/**
 * A fetch that answers Scribe itself and sends everything else on. It reads the upload as Scribe
 * would: an Ogg Opus file, whose length decides how much of the meeting it "hears".
 */
export function withFakeScribe(
  send: typeof fetch,
  lines: readonly Line[],
  log: FakeScribeLog["uploads"][number][]
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    // Nothing else may hear the hour: a transcriber that is not the fake would be paid for noise.
    if (url.pathname.includes("/audio/")) {
      return new Response("not in this lane", { status: 403 });
    }
    if (
      !url.host.endsWith("elevenlabs.io") ||
      url.pathname !== "/v1/speech-to-text"
    ) {
      return send(input, init);
    }
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof Blob))
      return new Response("no file", { status: 422 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const durationMs = oggOpusDurationMs(bytes);
    log.push({
      bytes: bytes.byteLength,
      durationMs,
      diarize: z.string().nullable().catch(null).parse(form.get("diarize")),
    });
    if (durationMs === undefined)
      return new Response("not ogg opus", { status: 422 });
    if (form.get("timestamps_granularity") !== "word") {
      return new Response("no word times asked", { status: 422 });
    }
    return Response.json(scribeAnswerFor(lines, durationMs));
  };
}

function ffmpeg(args: readonly string[]) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-nostdin", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`);
}

/** An hour of quiet room tone as AAC in M4A, made here: the fake Scribe decides the words. */
function makeHour(folder: string, totalMs: number) {
  const path = join(folder, "hour.m4a");
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `anoisesrc=color=pink:amplitude=0.02:sample_rate=16000:duration=${String(totalMs / 1000)}`,
    "-ac",
    "1",
    "-c:a",
    "aac",
    "-b:a",
    "24k",
    "-y",
    path,
  ]);
  return new Uint8Array(readFileSync(path));
}

const notesSchema = z.object({
  summary: z.string(),
  actions: z.array(
    z.object({
      text: z.string(),
      run: z.number().int(),
      quote: z.string().optional(),
    })
  ),
  answer: z.string().optional(),
});

/** The model's notes on a heard recording, as `transcribe_audio` asks for them. */
async function notesFor(stack: LaneStack, heard: HeardRecording, ctl: LaneCtl) {
  const prompt = notesPrompt(seedPrompts, {
    segments: heard.transcript.segments,
    maxChars: timedRecordings.notesMaxChars,
  });
  const written = await stack.llm.complete(
    {
      route: "coordinator",
      maxOutputTokens: timedRecordings.notesMaxOutputTokens,
      messages: [
        { role: "system", content: [{ type: "text", text: prompt.system }] },
        { role: "user", content: [{ type: "text", text: prompt.user }] },
      ],
    },
    ctl
  );
  const start = written.text.indexOf("{");
  const end = written.text.lastIndexOf("}");
  const parsed = notesSchema.safeParse(
    JSON.parse(start === -1 ? "{}" : written.text.slice(start, end + 1))
  );
  if (!parsed.success) throw new Error("The model's notes did not parse.");
  return placeNotes(parsed.data, heard.transcript);
}

function clock(value: string) {
  const match = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/u.exec(value);
  if (!match) return Number.NaN;
  const [, h, m, s, ms] = match;
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** How long a sound file runs, in ms, by ffprobe. */
function durationOf(path: string) {
  const probe = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
    { encoding: "utf8" }
  );
  return Math.round(Number(probe.stdout.trim()) * 1000);
}

/** A strict SubRip reader's verdict: rising numbers, no overlap, inside the audio, 2 x 42, 7 s. */
function srtProblems(text: string, durationMs: number) {
  const problems: string[] = [];
  let lastEnd = 0;
  for (const [index, block] of text.trimEnd().split("\n\n").entries()) {
    const [number, times, ...lines] = block.split("\n");
    const [start, arrow, end] = (times ?? "").split(" ");
    const startMs = clock(start ?? "");
    const endMs = clock(end ?? "");
    if (Number(number) !== index + 1)
      problems.push(`cue ${String(index + 1)} numbered ${String(number)}`);
    if (arrow !== "-->" || !(endMs > startMs))
      problems.push(`cue ${String(index + 1)} times`);
    if (startMs < lastEnd) problems.push(`cue ${String(index + 1)} overlaps`);
    if (endMs > durationMs)
      problems.push(`cue ${String(index + 1)} past the audio`);
    if (endMs - startMs > 7_000)
      problems.push(`cue ${String(index + 1)} over 7 s`);
    if (lines.length === 0 || lines.length > 2)
      problems.push(`cue ${String(index + 1)} lines`);
    for (const line of lines) {
      if (Array.from(segmenter.segment(line)).length > 42)
        problems.push(`cue ${String(index + 1)} line over 42`);
    }
    lastEnd = endMs;
  }
  return problems;
}

export interface LaneCheck {
  readonly name: string;
  readonly pass: boolean;
  readonly detail: string;
}

/** The fake-Scribe hour: what the pass line in plan section 4 (B2, lane) asks. */
export async function fakeHourScenario(input: {
  readonly stack: LaneStack;
  readonly ctl: LaneCtl;
  readonly folder: string;
  readonly uploads: FakeScribeLog["uploads"][number][];
}): Promise<readonly LaneCheck[]> {
  const totalMs = 3_600_000;
  mkdirSync(input.folder, { recursive: true });
  const bytes = makeHour(input.folder, totalMs);
  const started = Date.now();
  const heard = await hearRecording(
    { bytes, container: "m4a", speakers: true },
    { media: input.stack.media, voice: input.stack.voice },
    timedRecordings,
    input.ctl
  );
  const heardMs = Date.now() - started;
  const durationMs = heard.transcript.durationMs ?? 0;
  const notes = await notesFor(input.stack, heard, input.ctl);
  const cues = cuesOf(
    heard.transcript.words,
    timedRecordings.captions,
    durationMs
  );
  const srt = srtOf(cues);
  writeFileSync(join(input.folder, "transcript.srt"), srt);
  writeFileSync(
    join(input.folder, "notes.json"),
    JSON.stringify(notes, null, 2)
  );
  const found = plantedActions.map((planted) => {
    const words = planted.text.toLowerCase().split(" ");
    const near = notes.actions.find(
      (action) =>
        words.some(
          (word) =>
            word.length > 4 &&
            action.text.toLowerCase().includes(word.replace(/\W/gu, ""))
        ) && Math.abs(action.atMs - planted.atMs) <= 2_000
    );
    return { planted, near };
  });
  const upload = input.uploads[0];
  return [
    {
      name: "one Ogg Opus request of the whole hour reached Scribe, asking for voices",
      pass:
        input.uploads.length === 1 &&
        upload?.diarize === "true" &&
        Math.abs((upload.durationMs ?? 0) - totalMs) <= 1_000,
      detail: `${String(input.uploads.length)} upload(s), ${String(Math.round(((upload?.bytes ?? 0) / 1e6) * 10) / 10)} MB, ${String(upload?.durationMs)} ms, diarize ${String(upload?.diarize)}; heard in ${String(heardMs)} ms`,
    },
    {
      name: "the transcript covers 60:00 to within 1 s",
      pass: heard.timed && Math.abs(durationMs - totalMs) <= 1_000,
      detail: `${stamp(durationMs)} (${String(durationMs)} ms), ${String(heard.transcript.words.length)} words, ${String(heard.transcript.segments.length)} runs`,
    },
    {
      name: "the 3 planted action items come back at their [mm:ss] to within 2 s",
      pass: found.every(({ near }) => near !== undefined),
      detail: found
        .map(({ planted, near }) =>
          near === undefined
            ? `missing ${stamp(planted.atMs)}`
            : `${stamp(planted.atMs)} -> [${near.at}] ${String(Math.abs(near.atMs - planted.atMs))} ms off`
        )
        .join("; "),
    },
    {
      name: "the .srt reads as SubRip: rising, no overlaps, inside the hour, 2 x 42, 7 s",
      pass: cues.length > 0 && srtProblems(srt, durationMs).length === 0,
      detail: `${String(cues.length)} cues, last ends ${stamp(cues.at(-1)?.endMs ?? 0)}; ${srtProblems(srt, durationMs).slice(0, 3).join(", ") || "no problems"}`,
    },
    {
      name: "two voices, named Speaker 1 and Speaker 2 and nothing else",
      pass:
        new Set(heard.transcript.words.map((word) => word.speaker)).size ===
          2 &&
        heard.transcript.words.every((word) =>
          /^Speaker [12]$/u.test(word.speaker ?? "")
        ),
      detail: [
        ...new Set(heard.transcript.words.map((word) => word.speaker)),
      ].join(", "),
    },
  ];
}

/** The live clip's lines: the deployment's voice says the first, a stock Mac voice the second. */
const liveLines = [
  {
    speaker: 0,
    text: "Thanks for joining. Quick check on the launch plan for next week.",
  },
  {
    speaker: 1,
    text: "The landing page is ready, but the pricing table still needs a final review.",
  },
  {
    speaker: 0,
    text: "Okay. Priya will send the revised budget to finance by Thursday.",
  },
  {
    speaker: 1,
    text: "And I will book the venue for the team offsite before Friday.",
  },
] as const;

/** The final gate: a short meeting made by our own speech, heard by the real Scribe. */
export async function liveClipScenario(input: {
  readonly stack: LaneStack;
  readonly ctl: LaneCtl;
  readonly folder: string;
  readonly macVoice: string;
  readonly spent: (usd: number) => void;
}): Promise<readonly LaneCheck[]> {
  mkdirSync(input.folder, { recursive: true });
  const parts: string[] = [];
  const starts: number[] = [];
  let atMs = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One line after another, in the meeting's order. */
  for (const [index, line] of liveLines.entries()) {
    const raw = join(input.folder, `line-${String(index)}.raw`);
    if (line.speaker === 0) {
      const spoken = await input.stack.voice.speak(
        { text: line.text, format: "mp3" },
        input.ctl
      );
      input.spent(line.text.length * 0.00004);
      writeFileSync(`${raw}.mp3`, spoken.bytes);
      ffmpeg([
        "-i",
        `${raw}.mp3`,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-y",
        `${raw}.wav`,
      ]);
    } else {
      const said = spawnSync("say", [
        "-v",
        input.macVoice,
        "-o",
        `${raw}.aiff`,
        line.text,
      ]);
      if (said.status !== 0)
        throw new Error("macOS's own speech could not be made.");
      ffmpeg([
        "-i",
        `${raw}.aiff`,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-y",
        `${raw}.wav`,
      ]);
    }
    // A second and a half of silence before each line, so the times are ours to know.
    atMs += 1_500;
    starts.push(atMs);
    atMs += durationOf(`${raw}.wav`);
    parts.push(`${raw}.wav`);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const clip = join(input.folder, "meeting.m4a");
  const filter = parts
    .map(
      (_part, index) =>
        `[${String(index)}:a]adelay=1500:all=1[a${String(index)}]`
    )
    .join(";");
  ffmpeg([
    ...parts.flatMap((part) => ["-i", part]),
    "-filter_complex",
    `${filter};${parts.map((_part, index) => `[a${String(index)}]`).join("")}concat=n=${String(parts.length)}:v=0:a=1[out]`,
    "-map",
    "[out]",
    "-ac",
    "1",
    "-c:a",
    "aac",
    "-b:a",
    "48k",
    "-y",
    clip,
  ]);
  const clipMs = durationOf(clip);
  const heard = await hearRecording(
    {
      bytes: new Uint8Array(readFileSync(clip)),
      container: "m4a",
      speakers: true,
    },
    { media: input.stack.media, voice: input.stack.voice },
    timedRecordings,
    input.ctl
  );
  input.spent((clipMs / 1000) * (0.2 / 3600));
  const notes = await notesFor(input.stack, heard, input.ctl);
  const durationMs = heard.transcript.durationMs ?? 0;
  const cues = cuesOf(
    heard.transcript.words,
    timedRecordings.captions,
    durationMs
  );
  const srt = srtOf(cues);
  writeFileSync(join(input.folder, "transcript.srt"), srt);
  writeFileSync(
    join(input.folder, "heard.json"),
    JSON.stringify({ heard, notes, starts }, null, 2)
  );
  const budgetLine = starts[2] ?? 0;
  const budgetAction = notes.actions.find((action) =>
    /budget/iu.test(action.text)
  );
  const firstWord = heard.transcript.words[0];
  return [
    {
      name: "the real Scribe heard the clip with word times",
      pass: heard.timed && heard.transcript.words.length > 20,
      detail: `${String(heard.transcript.words.length)} words, ${stamp(durationMs)} of ${stamp(clipMs)}`,
    },
    {
      name: "the first word starts within 0.5 s of where it was put",
      pass:
        firstWord !== undefined &&
        Math.abs(firstWord.startMs - (starts[0] ?? 0)) <= 500,
      detail: `${String(firstWord?.startMs)} ms against ${String(starts[0])} ms`,
    },
    {
      name: "the budget action item comes back at its [mm:ss] to within 2 s",
      pass:
        budgetAction !== undefined &&
        Math.abs(budgetAction.atMs - budgetLine) <= 2_000,
      detail:
        budgetAction === undefined
          ? "missing"
          : `[${budgetAction.at}] against ${stamp(budgetLine)} (${String(Math.abs(budgetAction.atMs - budgetLine))} ms)`,
    },
    {
      name: "the .srt reads as SubRip",
      pass: cues.length > 0 && srtProblems(srt, durationMs).length === 0,
      detail: `${String(cues.length)} cues`,
    },
    {
      name: "voices are told apart, by label only",
      pass: [
        ...new Set(heard.transcript.words.map((word) => word.speaker)),
      ].every(
        (speaker) => speaker === undefined || /^Speaker \d+$/u.test(speaker)
      ),
      detail: [
        ...new Set(heard.transcript.words.map((word) => word.speaker)),
      ].join(", "),
    },
  ];
}
