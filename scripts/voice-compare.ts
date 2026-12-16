/**
 * `pnpm voice:compare`: today's transcriber against ElevenLabs' Scribe on our made-up voice set
 * (decision VOX3). Each clip's noisy take is converted once, as an inbound note is, and the same
 * bytes go to both: today's with the market's language hints, as the bot sends them, and Scribe
 * as the adapter sends them (several hints, so it detects). Scored by `recallOf`, and picked per
 * language class by `compareVerdicts`.
 *
 *   VOICE_BUDGET_FILE=<state>/voice-budget.json LIVE_BUDGET_USD=0.1 \
 *     pnpm voice:compare --out <folder>/compare.jsonl
 *   pnpm voice:compare --score <folder>/compare.jsonl
 *
 * About 270 seconds of ElevenLabs transcription, and about $0.02 of today's.
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { elevenlabsVoiceFor } from "@compose/calls";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { clipFolder, noClipsMessage, recallOf } from "@evals/voice/clips";
import {
  compareClips,
  compareRowSchema,
  compareVerdicts,
} from "@evals/voice/compare";
import type { CompareRow } from "@evals/voice/compare";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { openVoiceBudget } from "./lib/voice-budget";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const clipPath = (id: string, take: string) =>
  fileURLToPath(
    new URL(`../evals/voice/audio/${id}.${take}.ogg`, import.meta.url)
  );

function secondsOf(path: string) {
  return Number(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      path,
    ])
      .toString()
      .trim()
  );
}

function score(rows: readonly CompareRow[]) {
  const verdicts = compareVerdicts(rows);
  for (const verdict of verdicts) {
    process.stdout.write(
      `${verdict.cls.padEnd(10)} n=${String(verdict.n).padStart(2)} today ${verdict.todayRecall.toFixed(3)} elevenlabs ${verdict.elevenlabsRecall.toFixed(3)} gain ${verdict.gain.mean.toFixed(3)} [${verdict.gain.low.toFixed(3)}, ${verdict.gain.high.toFixed(3)}] ms ${verdict.todayMs.toFixed(0)}/${verdict.elevenlabsMs.toFixed(0)} -> ${verdict.pick}\n`
    );
  }
  return verdicts;
}

async function run(out: string) {
  const voiceBudget = openVoiceBudget({
    file: readEnvironmentVariable("VOICE_BUDGET_FILE"),
  });
  const list = compareClips().slice(0, Number(option("limit") ?? 1000));
  const seconds = list.map(({ clip, take }) =>
    secondsOf(clipPath(clip.id, take))
  );
  const total = seconds.reduce((sum, value) => sum + value, 0);
  const left = voiceBudget.limitSeconds - voiceBudget.spent().seconds;
  process.stdout.write(
    `${String(list.length)} clips, ${total.toFixed(1)} s of audio, ${left.toFixed(1)} s left\n`
  );
  if (total > left)
    throw new Error("Over the ElevenLabs allowance; nothing sent.");

  const liveBudget = startLiveBudget({
    label: "voice:compare",
    estimateUsd: 0.03,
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
  const stack = createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
  }).stackFor(market, { asDeployment: true });

  const voice = elevenlabsVoiceFor({
    // The comparison is what decides whether Scribe hears notes, so it hears them here.
    readEnv: (name) =>
      name === "ELEVENLABS_TRANSCRIBE" ? "on" : readEnvironmentVariable(name),
    fetch,
    now: Date.now,
  });
  if (!voice.available)
    throw new Error(`Missing: ${voice.missingEnv.join(", ")}`);
  const scribe = voice.port;

  writeFileSync(out, "");
  const rows: CompareRow[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so timings mean something. */
  for (const [at, { clip, cls, take }] of list.entries()) {
    if (liveBudget.reached()) break;
    const ctl = { market, signal: AbortSignal.timeout(60_000) };
    const audio = await stack.media.transcodeAudio(
      {
        bytes: new Uint8Array(readFileSync(clipPath(clip.id, take))),
        container: "ogg",
        to: "m4a",
        profile: "speech",
        maxSeconds: 60,
        maxMs: 30_000,
      },
      ctl
    );
    const durationMs = Math.round((seconds[at] ?? 0) * 1000);
    const heard = async (vendor: CompareRow["vendor"]) => {
      const started = Date.now();
      const transcript =
        vendor === "today"
          ? await stack.voice.transcribe(
              { audio: { ...audio, durationMs }, languageHints: hints },
              ctl
            )
          : await scribe.transcribe(
              { audio: { ...audio, durationMs }, languageHints: hints },
              ctl
            );
      const row: CompareRow = {
        id: clip.id,
        cls,
        vendor,
        recall: recallOf(clip, transcript.text),
        ms: Date.now() - started,
        text: transcript.text,
      };
      rows.push(row);
      appendFileSync(out, `${JSON.stringify(row)}\n`);
      return row;
    };
    const today = await heard("today");
    voiceBudget.transcription(durationMs / 1000, `compare ${clip.id}`);
    const eleven = await heard("elevenlabs");
    process.stdout.write(
      `${cls.padEnd(10)} ${clip.id.padEnd(22)} today ${today.recall.toFixed(2)} elevenlabs ${eleven.recall.toFixed(2)}\n`
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  score(rows);
  process.stdout.write(`${liveBudget.summary()}\n${voiceBudget.summary()}\n`);
}

const scoreFile = option("score");
if (scoreFile === undefined) {
  if (!existsSync(clipFolder)) {
    process.stderr.write(`voice:compare: ${noClipsMessage}\n`);
    process.exit(1);
  }
  await run(option("out") ?? "voice-compare.jsonl");
} else {
  const rows: CompareRow[] = readFileSync(scoreFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => compareRowSchema.parse(JSON.parse(line)));
  const verdicts = score(rows);
  const json = option("json");
  if (json !== undefined)
    writeFileSync(json, `${JSON.stringify(verdicts, null, 1)}\n`);
}
