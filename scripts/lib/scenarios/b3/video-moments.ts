/**
 * B3's lane (the files-and-media round; decisions MVQ1 to MVQ7): ask about a video and get the
 * moment. A 5-minute film made here, never committed: grey, with a red card showing a word from
 * 3:42 to 3:44.5, and a spoken phrase at 1:15 (our own Mac voice when it has one, over room tone).
 *
 * Pass 1 indexes it through the real media adapter (FFmpeg) and the timed recording path to a
 * Scribe that is a fake inside this process; pass 2 looks at the moments the model names. The
 * model is scripted by default, reading the index as the real one is told to, and the real one with
 * `--live`. The checks: the card's time to within 3 s, the phrase's to within 2 s, and the tokens a
 * question costs at 14,000 or fewer.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { timedRecordings, videoMoments } from "@config/settings";
import {
  clock,
  indexVideo,
  indexWords,
  lookAtMoments,
  momentSeconds,
  textTokens,
  visionTokens,
} from "@core/media/video-look";
import type { VideoIndex } from "@core/media/video-look";
import type { Ctl } from "@core/ports/common";
import type { LlmContentPart, LlmPort } from "@core/ports/llm";
import type { MediaPort } from "@core/ports/media";
import type { VoicePort } from "@core/ports/voice";
import { fixtureText } from "@tests/helpers/registered-text";

export interface LaneStack {
  readonly media: Pick<MediaPort, "readVideo" | "transcodeAudio">;
  readonly voice: Pick<VoicePort, "transcribe">;
  /** Undefined runs the scripted model. */
  readonly llm?: Pick<LlmPort, "complete"> | undefined;
}

export interface LaneCheck {
  readonly name: string;
  readonly pass: boolean;
  readonly detail: string;
}

/** Where the film's two answers are, in seconds. */
const truth = { cardAt: 222, cardUntil: 224.5, phraseAt: 75 };
const cardWord = "SALE";
const phrase = "The price is ninety nine dollars.";
const question =
  "When does the red card come up, what word is on it, and when does she say the price?";

/** The line the fake Scribe hears at 1:15, as B2's fake takes it. */
export const spokenLines = [
  { atMs: truth.phraseAt * 1000, speaker: 0 as const, text: phrase },
];

function ffmpeg(args: readonly string[]) {
  const ran = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], {
    encoding: "utf8",
  });
  if (ran.status !== 0) throw new Error(`ffmpeg failed: ${ran.stderr}`);
}

/** The film, made at run time: 640 by 360, 10 frames a second, 5 minutes. */
async function makeFilm(folder: string, macVoice: string) {
  mkdirSync(folder, { recursive: true });
  const card = join(folder, "card.png");
  await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#d01010"/><text x="320" y="220" font-family="Helvetica, Arial, sans-serif" font-size="140" font-weight="700" fill="#ffffff" text-anchor="middle">${cardWord}</text></svg>`
    )
  )
    .png()
    .toFile(card);
  // Our own Mac voice says the phrase; without one, the fake Scribe still hears it.
  const said = join(folder, "phrase.aiff");
  const voiced =
    spawnSync("say", ["-v", macVoice, "-o", said, phrase]).status === 0 &&
    existsSync(said);
  const path = join(folder, "film.mp4");
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=0x808080:s=640x360:r=10:d=300",
    "-loop",
    "1",
    "-framerate",
    "10",
    "-t",
    "300",
    "-i",
    card,
    "-f",
    "lavfi",
    "-i",
    "anoisesrc=color=pink:amplitude=0.01:sample_rate=16000:duration=300",
    ...(voiced ? ["-i", said] : []),
    "-filter_complex",
    [
      `[0][1]overlay=enable='between(t,${String(truth.cardAt)},${String(truth.cardUntil)})'[v]`,
      voiced
        ? `[3]aresample=16000,adelay=${String(truth.phraseAt * 1000)}|${String(truth.phraseAt * 1000)}[p];[2][p]amix=inputs=2:duration=first:normalize=0[a]`
        : "[2]anull[a]",
    ].join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "48k",
    "-t",
    "300",
    path,
  ]);
  return { bytes: new Uint8Array(readFileSync(path)), voiced };
}

/** What the model gets from the index: its words and the transcript, as the tool sends them. */
function indexForModel(index: VideoIndex) {
  return JSON.stringify({
    index: indexWords(index),
    timed: index.timed,
    transcript: index.timed ? index.transcript : index.untimedWords,
  });
}

/**
 * The scripted model's first step, as the real one is told: the moments where the picture changes,
 * and the run whose words answer the question. Only the index's own words are read.
 */
function scriptedMoments(indexText: string) {
  const parsed = z
    .object({ index: z.string(), transcript: z.string() })
    .parse(JSON.parse(indexText));
  const changes =
    /The picture changes at ([^.]+)\./u
      .exec(parsed.index)?.[1]
      ?.split(",")
      .map((time) => time.trim()) ?? [];
  const spoken = parsed.transcript
    .split("\n")
    .filter((line) => /price/iu.test(line))
    .map((line) => /^\[([\d:]+)\]/u.exec(line)?.[1] ?? "")
    .filter((time) => time !== "");
  return { look: [...changes, ...spoken].slice(0, 4), spoken };
}

/** The scripted model's eyes: a still that is mostly red shows the card. */
async function showsTheCard(bytes: Uint8Array) {
  const { channels } = await sharp(bytes).stats();
  return (channels[0]?.mean ?? 0) - (channels[1]?.mean ?? 0) > 100;
}

/** Every m:ss or h:mm:ss in an answer, as seconds. */
function citedTimes(answer: string) {
  return [...answer.matchAll(/\b(?:\d{1,2}:)?\d{1,2}:[0-5]\d\b/gu)].flatMap(
    (match) => {
      const seconds = momentSeconds(match[0]);
      return seconds === undefined ? [] : [seconds];
    }
  );
}

const usageSchema = (result: Awaited<ReturnType<LlmPort["complete"]>>) =>
  result.usage;

export async function videoMomentsScenario(input: {
  readonly stack: LaneStack;
  readonly ctl: Ctl;
  readonly folder: string;
  readonly macVoice: string;
  readonly scribeHeard: () => readonly { durationMs: number | undefined }[];
  readonly spent?: ((usd: number) => void) | undefined;
}): Promise<readonly LaneCheck[]> {
  const film = await makeFilm(input.folder, input.macVoice);
  const started = Date.now();
  const index = await indexVideo(
    { bytes: film.bytes, container: "mp4", languageHints: ["en"] },
    input.stack,
    videoMoments,
    timedRecordings,
    input.ctl
  );
  const indexSeconds = (Date.now() - started) / 1000;
  const indexText = indexForModel(index);
  const sheet = index.sheet;
  if (sheet !== undefined)
    writeFileSync(join(input.folder, "index.jpg"), sheet.bytes);
  let tokens =
    textTokens(question) +
    textTokens(indexText) +
    (sheet === undefined
      ? 0
      : visionTokens(sheet.width, sheet.height, videoMoments.visionTokens));

  // Step 1: which moments to look at.
  let moments: string[];
  let spokenAt: string[] = [];
  let modelTokens = { input: 0, output: 0 };
  if (input.stack.llm === undefined) {
    const scripted = scriptedMoments(indexText);
    moments = scripted.look;
    spokenAt = scripted.spoken;
  } else {
    const picked = await input.stack.llm.complete(
      {
        route: "coordinator",
        maxOutputTokens: 400,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: fixtureText(
                  "eval-video-moments-pick",
                  'You answer questions about a video from its index: small stills on one picture, each marked with its time, and a timed transcript. Reply with JSON only: {"at": ["m:ss", ...]}, the 2 to 4 moments to look at closely to answer.'
                ),
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Question: ${question}\nIndex: ${indexText}`,
              },
              ...(sheet === undefined
                ? []
                : [
                    {
                      type: "image" as const,
                      mediaType: sheet.mediaType,
                      bytes: sheet.bytes,
                      detail: videoMoments.detail.index,
                    },
                  ]),
            ],
          },
        ],
      },
      input.ctl
    );
    const usage = usageSchema(picked);
    modelTokens = {
      input: modelTokens.input + usage.inputTokens,
      output: modelTokens.output + usage.outputTokens,
    };
    const parsed = /\{[\s\S]*\}/u.exec(picked.text)?.[0];
    moments =
      parsed === undefined
        ? []
        : z
            .looseObject({ at: z.array(z.string()).max(4).catch([]) })
            .catch({ at: [] })
            .parse(JSON.parse(parsed)).at;
  }

  // Step 2: the close look.
  const looked = await lookAtMoments(
    {
      bytes: film.bytes,
      container: "mp4",
      moments: moments.flatMap((time) => {
        const seconds = momentSeconds(time);
        return seconds === undefined ? [] : [seconds];
      }),
    },
    input.stack.media,
    videoMoments,
    input.ctl
  );
  const lookText = JSON.stringify({
    stills: looked.stills.map(
      (still) => `${clock(still.at)} (near ${clock(still.moment)})`
    ),
  });
  tokens +=
    textTokens(lookText) +
    looked.stills.reduce(
      (sum, still) =>
        sum +
        visionTokens(still.width, still.height, videoMoments.visionTokens),
      0
    );

  // The answer.
  let answer: string;
  if (input.stack.llm === undefined) {
    const red: number[] = [];
    for (const still of looked.stills) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A dozen stills at most, in order.
      if (await showsTheCard(still.bytes)) red.push(still.at);
    }
    const first = red[0];
    answer = [
      first === undefined
        ? "I couldn't see a red card."
        : `The red card comes up at ${clock(first)}.`,
      spokenAt[0] === undefined
        ? ""
        : `She says the price at ${spokenAt[0].replace(/^0(\d)/u, "$1")} (from the sound).`,
    ]
      .filter((line) => line !== "")
      .join(" ");
  } else {
    const parts: LlmContentPart[] = [
      {
        type: "text",
        text: `Question: ${question}\nIndex: ${indexText}\nStills, in this order: ${lookText}`,
      },
      ...looked.stills.map((still) => ({
        type: "image" as const,
        mediaType: still.mediaType,
        bytes: still.bytes,
        detail: videoMoments.detail.look,
      })),
    ];
    const answered = await input.stack.llm.complete(
      {
        route: "coordinator",
        maxOutputTokens: 300,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: fixtureText(
                  "eval-video-moments-answer",
                  "Answer in at most 30 words. Cite each moment's time as m:ss from the still labels or the transcript, and say when an answer rests on the sound rather than the picture."
                ),
              },
            ],
          },
          { role: "user", content: parts },
        ],
      },
      input.ctl
    );
    const usage = usageSchema(answered);
    modelTokens = {
      input: modelTokens.input + usage.inputTokens,
      output: modelTokens.output + usage.outputTokens,
    };
    answer = answered.text.trim();
  }
  tokens += textTokens(answer);
  if (input.stack.llm !== undefined) {
    // The plan's prices for the main model: $1 a million in, $5 out.
    input.spent?.(modelTokens.input / 1e6 + (modelTokens.output * 5) / 1e6);
  }

  const cited = citedTimes(answer);
  const near = (target: number, within: number) =>
    cited.some((time) => Math.abs(time - target) <= within);
  const heard = input.scribeHeard();
  const checks: LaneCheck[] = [
    {
      name: "the index hears the film's whole 5 minutes, nothing squeezed out",
      pass:
        heard.length === 1 &&
        Math.abs((heard[0]?.durationMs ?? 0) - 300_000) <= 1000,
      detail: `Scribe got ${String(heard.length)} upload(s), ${heard.map((upload) => `${String(Math.round((upload.durationMs ?? 0) / 1000))} s`).join(", ")}; the index took ${indexSeconds.toFixed(1)} s`,
    },
    {
      name: "the index has the table's stills and a still at the card's cut",
      pass:
        index.stills.filter((still) => !still.scene).length === 30 &&
        index.stills.some(
          (still) => still.scene && Math.abs(still.at - truth.cardAt) <= 1
        ),
      detail: `${String(index.stills.length)} stills; scene stills at ${
        index.stills
          .filter((still) => still.scene)
          .map((still) => clock(still.at))
          .join(", ") || "none"
      }; ${film.voiced ? "a Mac voice said the phrase" : "no Mac voice here"}`,
    },
    {
      name: "the answer cites the card's time to within 3 s",
      pass: near(truth.cardAt, 3),
      detail: `answer: "${answer}"`,
    },
    {
      name: "the answer cites the phrase's time to within 2 s",
      pass: near(truth.phraseAt, 2),
      detail: `looked at ${moments.join(", ")}: ${String(looked.stills.length)} stills`,
    },
    {
      name: "a question costs 14,000 tokens or fewer",
      pass: tokens <= 14_000,
      detail: `${String(tokens)} tokens by the patch count${input.stack.llm === undefined ? "" : `; the model's own count: ${String(modelTokens.input)} in, ${String(modelTokens.output)} out`}`,
    },
  ];
  if (input.stack.llm !== undefined) {
    checks.push({
      name: "the live answer names the card's word",
      pass: answer.toUpperCase().includes(cardWord),
      detail: `answer: "${answer}"`,
    });
  }
  return checks;
}
