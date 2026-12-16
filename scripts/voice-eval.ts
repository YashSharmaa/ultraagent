/**
 * `pnpm eval:voice`: whether a language hint helps, on the real transcoder and the real
 * transcriber. Each made-up clip in `evals/voice` is heard with no hint and with the hints this
 * market's people would get, and what comes back is scored by the words someone would need.
 * It costs a little on a real key, about a hundredth of a cent a clip.
 *
 *   pnpm eval:voice                       India's hints, two takes of 16 clips
 *   pnpm eval:voice --hints hi,en --runs 2
 *
 * MM-VOICE-MEASURE (decision EV18), the measurement that decides something: 25 hard Hinglish
 * clips heard in two takes with and without the hint, 25 romanised and 20 numbers-and-days clips
 * with and without it, and 60 of them again with a fixed context prompt: 250 transcriptions, about
 * $0.07 spent and $0.19 booked by the live budget. The rows keep the transcriber's own numbers
 * (its token log-probabilities and pace), so the unsure rule can be fitted on half and judged on
 * the other half offline.
 *
 * The clips are not part of the repository: whoever runs this makes them locally, for their own use
 * (evals/voice/make-clips.sh), and a run that needs them stops with one plain line where they are
 * not made.
 *
 *   pnpm eval:voice --list-all | evals/voice/make-clips.sh     make every clip (a Mac)
 *   pnpm eval:voice --list-new | evals/voice/make-clips.sh     make the new clips (a Mac)
 *   LIVE_BUDGET_USD=0.5 pnpm eval:voice --measure --out voice-measure.jsonl
 *   pnpm eval:voice --score voice-measure.jsonl
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import {
  clipFolder,
  clips,
  noClipsMessage,
  recallOf,
} from "@evals/voice/clips";
import {
  contextPrompt,
  heardSchema,
  measureClips,
  newClips,
  scoreMeasure,
} from "@evals/voice/measure";
import type { Heard } from "@evals/voice/measure";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const audioOf = (id: string, take: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../evals/voice/audio/${id}.${take}.ogg`, import.meta.url)
    )
  );

/** Every clip, the original set's in both takes and then the measurement's new ones. */
function listAll() {
  process.stdout.write(
    `${clips.map((clip) => [clip.id, clip.language === "en" ? "Rishi" : "Lekha", "noisy,hard", clip.said].join("\t")).join("\n")}\n`
  );
  listNew();
}

/** Stops with one plain line where the clips have not been made on this machine. */
function needClips() {
  if (existsSync(clipFolder)) return;
  process.stderr.write(`eval:voice: ${noClipsMessage}\n`);
  process.exit(1);
}

/** The voices `make-clips.sh` reads each new clip in: Hindi for Devanagari, Indian English else. */
function listNew() {
  const indian = ["Rishi", "Aman", "Tara"];
  const lines = [
    ...newClips.hinglish.map((clip) => [
      clip.id,
      "Lekha",
      "noisy,hard",
      clip.said,
    ]),
    ...newClips.romanised.map((clip, at) => [
      clip.id,
      indian[at % indian.length] ?? "Rishi",
      "noisy",
      clip.said,
    ]),
    ...newClips.numbers.map((clip) => [clip.id, "Lekha", "noisy", clip.said]),
  ];
  process.stdout.write(`${lines.map((line) => line.join("\t")).join("\n")}\n`);
}

// Hearing, live -----------------------------------------------------------------------------

const transcriptReply = z.looseObject({
  text: z.string(),
  languages: z.array(z.looseObject({ code: z.string().optional() })).optional(),
  logprobs: z.array(z.looseObject({ logprob: z.number() })).optional(),
  usage: z.looseObject({ seconds: z.number().optional() }).optional(),
});

/**
 * The adapter's own request, with the prompt arm's one field added: the prompt goes in as one more
 * form part before the closing boundary, so everything else is exactly what the adapter sends.
 */
function withPrompt(init: RequestInit | undefined, prompt: string) {
  const type = new Headers(init?.headers).get("content-type") ?? "";
  const boundary = /boundary=([^;]+)/u.exec(type)?.[1];
  const body = init?.body;
  if (boundary === undefined || !(body instanceof Uint8Array)) return init;
  const text = Buffer.from(body).toString("latin1");
  const closing = `--${boundary}--`;
  const at = text.lastIndexOf(closing);
  if (at === -1) return init;
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n${prompt}\r\n`,
    "utf8"
  );
  return {
    ...init,
    body: Buffer.concat([
      Buffer.from(text.slice(0, at), "latin1"),
      part,
      Buffer.from(text.slice(at), "latin1"),
    ]),
  };
}

async function measure(out: string) {
  // `--limit n` hears only the first n clips, to see the run work before it spends.
  const limit = Number(option("limit") ?? measureClips.length);
  // About 3.5 s a transcription at the budget's $0.0002 a second: $0.19 booked for all 250.
  const liveBudget = startLiveBudget({
    label: "eval:voice --measure",
    estimateUsd:
      (0.19 * Math.min(limit, measureClips.length)) / measureClips.length,
  });
  const market = "in";
  const validated = validateControlPlane(
    setAtPath(
      controlPlaneTree(controlPlane),
      `markets.${market}.status`,
      "internal"
    )
  );
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  const hints = validated.plane.markets[market]?.speechLanguages ?? [];
  // What the prompt arm adds to the next transcription, and the vendor's reply to the last one.
  let promptNext: string | undefined;
  let lastReply: z.infer<typeof transcriptReply> | undefined;
  // Read through a call: the fetch above sets it while a transcription is awaited.
  const replyHeard = () => lastReply;
  const guarded = liveBudget.guard(fetch);
  const tapped: typeof fetch = async (input, init) => {
    const address = input instanceof Request ? input.url : input.toString();
    const isTranscription = address.includes("/audio/transcriptions");
    const response = await guarded(
      input,
      isTranscription && promptNext !== undefined
        ? withPrompt(init, promptNext)
        : init
    );
    if (isTranscription && response.ok) {
      lastReply = transcriptReply.safeParse(await response.clone().json()).data;
    }
    return response;
  };
  const stack = createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: tapped,
  }).stackFor(market, { asDeployment: true });
  writeFileSync(out, "");
  const promptArm = new Set([
    ...measureClips
      .filter(({ kind }) => kind !== "numbers")
      .map(({ clip }) => clip.id),
    ...measureClips
      .filter(({ kind }) => kind === "numbers")
      .slice(0, 10)
      .map(({ clip }) => clip.id),
  ]);
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, under the budget. */
  for (const { clip, kind, takes } of measureClips.slice(0, limit)) {
    for (const take of takes) {
      if (liveBudget.reached()) break;
      const ctl = { market, signal: AbortSignal.timeout(60_000) };
      const audio = await stack.media.transcodeAudio(
        {
          bytes: audioOf(clip.id, take),
          container: "ogg",
          to: "m4a",
          profile: "speech",
          maxSeconds: 60,
          maxMs: 30_000,
        },
        ctl
      );
      const arms: (readonly [
        Heard["arm"],
        readonly string[] | undefined,
        string | undefined,
      ])[] = [
        ["no_hint", undefined, undefined],
        ["hint", hints, undefined],
        ...(take === "noisy" && promptArm.has(clip.id)
          ? ([["hint_prompt", hints, contextPrompt]] as const)
          : []),
      ];
      for (const [arm, languageHints, prompt] of arms) {
        if (liveBudget.reached()) break;
        promptNext = prompt;
        lastReply = undefined;
        const transcript = await stack.voice.transcribe(
          { audio, languageHints },
          ctl
        );
        const reply = replyHeard();
        const logprobs = reply?.logprobs ?? [];
        const seconds = reply?.usage?.seconds;
        const words = (transcript.text.match(/[\p{L}\p{N}]+/gu) ?? []).length;
        const heard = transcript.language;
        const row: Heard = {
          id: clip.id,
          kind,
          take,
          arm,
          text: transcript.text,
          recall: recallOf(clip, transcript.text),
          meanLogprob:
            logprobs.length === 0
              ? undefined
              : logprobs.reduce((sum, token) => sum + token.logprob, 0) /
                logprobs.length,
          lowShare:
            logprobs.length === 0
              ? undefined
              : logprobs.filter((token) => token.logprob < -Math.LN2).length /
                logprobs.length,
          wordsPerSecond:
            seconds === undefined || seconds === 0
              ? undefined
              : words / seconds,
          trailOff: /…|\.\.\./u.test(transcript.text),
          droppedLanguage:
            heard !== undefined &&
            !(languageHints ?? ["hi", "en"]).includes(heard),
        };
        appendFileSync(out, `${JSON.stringify(row)}\n`);
        process.stdout.write(
          `${row.arm.padEnd(11)} ${row.take.padEnd(5)} ${row.recall.toFixed(2)} ${row.id}\n`
        );
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  process.stdout.write(`${liveBudget.summary()}\n`);
}

// The original run, two takes of 16 clips ---------------------------------------------------

function mean(values: readonly number[]) {
  return (
    values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
  );
}

async function original() {
  const liveBudget = startLiveBudget({ label: "eval:voice", estimateUsd: 0.2 });
  const market = option("market") ?? "in";
  const runs = Number(option("runs") ?? 1);
  const validated = validateControlPlane(
    setAtPath(
      controlPlaneTree(controlPlane),
      `markets.${market}.status`,
      "internal"
    )
  );
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  const hints =
    option("hints")?.split(",") ??
    validated.plane.markets[market]?.speechLanguages ??
    [];
  const stack = createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
  }).stackFor(market, { asDeployment: true });

  const conditions = [
    ["no hint", undefined],
    [hints.join("+") || "no hint again", hints.length > 0 ? hints : undefined],
  ] as const;

  const heard: {
    readonly language: string;
    readonly take: string;
    readonly condition: string;
    readonly recall: number;
    readonly unsure: boolean;
    readonly ms: number;
    readonly text: string;
    readonly id: string;
  }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (let run = 0; run < runs; run += 1) {
    for (const clip of clips) {
      for (const take of ["noisy", "hard"]) {
        const ctl = { market, signal: AbortSignal.timeout(60_000) };
        const audio = await stack.media.transcodeAudio(
          {
            bytes: audioOf(clip.id, take),
            container: "ogg",
            to: "m4a",
            profile: "speech",
            maxSeconds: 60,
            maxMs: 30_000,
          },
          ctl
        );
        for (const [condition, languageHints] of conditions) {
          const started = Date.now();
          const transcript = await stack.voice.transcribe(
            { audio, languageHints },
            ctl
          );
          heard.push({
            id: clip.id,
            language: clip.language,
            take,
            condition,
            recall: recallOf(clip, transcript.text),
            unsure: transcript.unsure === true,
            ms: Date.now() - started,
            text: transcript.text,
          });
        }
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */

  for (const language of ["hi", "hinglish", "en"]) {
    for (const take of ["noisy", "hard"]) {
      const row = conditions.map(([condition]) => {
        const part = heard.filter(
          (one) =>
            one.language === language &&
            one.take === take &&
            one.condition === condition
        );
        return `${condition}: recall ${mean(part.map((one) => one.recall)).toFixed(2)}, unsure ${String(part.filter((one) => one.unsure).length)}/${String(part.length)}, ${mean(part.map((one) => one.ms)).toFixed(0)} ms`;
      });
      process.stdout.write(`${language} ${take} | ${row.join(" | ")}\n`);
    }
  }
  const output = option("json");
  if (output) writeFileSync(output, JSON.stringify(heard, undefined, 1));
  process.stdout.write(`${liveBudget.summary()}\n`);
}

if (process.argv.includes("--list-all")) {
  listAll();
} else if (process.argv.includes("--list-new")) {
  listNew();
} else if (option("score") !== undefined) {
  const rows = readFileSync(option("score") ?? "", "utf8")
    .trim()
    .split("\n")
    .map((line) => heardSchema.parse(JSON.parse(line)));
  process.stdout.write(`${JSON.stringify(scoreMeasure(rows), null, 2)}\n`);
} else if (process.argv.includes("--measure")) {
  needClips();
  await measure(option("out") ?? "voice-measure.jsonl");
} else {
  needClips();
  await original();
}
