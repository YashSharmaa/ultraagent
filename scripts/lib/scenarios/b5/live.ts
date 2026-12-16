/**
 * B5's final gate (plan section 4): one 300-character Flash narration and one 5 s sound effect from
 * ElevenLabs, about $0.02, on the ungated adapters, as `voice:roundtrip` does (VOX2), because the
 * words are ours and nobody's data. It claims no sign-off the founders have not made. It checks
 * what came back is a real MP3 that FFmpeg itself reads with our AI title, of a sensible length.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b5/live.ts
 *
 * It needs the `sound` port registered (B5's row sheet), since its adapter is declared for it.
 * `--record` also writes each item it made at ElevenLabs to the run's own record, which
 * `scenarios/vendor-items/run.ts` then deletes there by id where the API can (DVC1).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { elevenlabsVoiceFor } from "@compose/calls";
import { elevenlabsSoundFor } from "@compose/sound";
import { audioMaking } from "@config/settings";
import { readMp3Label } from "@core/media/ai-audio-label";
import { makeSoundEffect } from "@core/media/made-sound";
import { makeNarration } from "@core/media/narration";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "../../live-budget";
import { openVendorItemsRecord } from "../../vendor-items-record";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import type { LaneCheck } from "./narration";

const liveBudget = startLiveBudget({
  label: "b5:final-gate",
  estimateUsd: 0.03,
});
const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");

/** Flash's price and the sound effect's, by length (plan section 2.5), for the budget's note. */
const flashUsdPerChar = 0.000_04;
const effectUsdPerSecond = 0.12 / 60;

/** What FFmpeg itself reads from a file: its title tag and its length. */
function probed(path: string) {
  const out = spawnSync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration:format_tags=title",
    "-of",
    "default=noprint_wrappers=1",
    path,
  ]).stdout.toString();
  return {
    title: /TAG:title=(.*)/u.exec(out)?.[1],
    seconds: Number(/duration=([\d.]+)/u.exec(out)?.[1] ?? "NaN"),
  };
}

/** 300 characters of our own words. */
const text = (
  "This is a short test narration for our own build. The weather is mild, the train is on time, " +
  "and the meeting starts at ten. Nothing here is anyone's message. It checks that a narration " +
  "comes back as a real file, labelled as made with an AI voice, and plays from start to end fine. " +
  "Thanks for hearing."
).slice(0, 300);

async function main() {
  const folder = join(stateDir ?? ".", "b5-live");
  mkdirSync(folder, { recursive: true });
  const ctl = { market: "au", signal: AbortSignal.timeout(180_000) };
  const guarded = liveBudget.guard(fetch);
  const recorded = process.argv.includes("--record")
    ? await openVendorItemsRecord(stateDir ?? ".")
    : undefined;
  const voice = elevenlabsVoiceFor({
    readEnv: readEnvironmentVariable,
    fetch: guarded,
    now: Date.now,
    vendorItems: recorded?.sink,
  });
  const sound = elevenlabsSoundFor({
    readEnv: readEnvironmentVariable,
    fetch: guarded,
    now: Date.now,
    vendorItems: recorded?.sink,
  });
  if (!voice.available)
    throw new Error(`Missing: ${voice.missingEnv.join(", ")}`);
  if (!sound.available)
    throw new Error(`Missing: ${sound.missingEnv.join(", ")}`);
  const checks: LaneCheck[] = [];

  const narration = await makeNarration(
    { text, title: "Final gate", style: "fast" },
    voice.port,
    audioMaking.narration,
    ctl
  );
  liveBudget.noteUsd(text.length * flashUsdPerChar);
  if (narration.ok) {
    const path = join(folder, "narration.mp3");
    writeFileSync(path, narration.made.file.bytes);
    const read = probed(path);
    checks.push({
      what: "live: 300 characters on Flash come back as an MP3 FFmpeg reads with the (AI voice) title",
      ok:
        text.length === 300 &&
        read.title === "Final gate (AI voice)" &&
        readMp3Label(narration.made.file.bytes)?.aiGenerated === true &&
        read.seconds > 5 &&
        read.seconds < 60,
      detail: `title "${read.title ?? ""}", ${read.seconds.toFixed(2)} s by FFmpeg, ${(narration.made.durationSeconds ?? 0).toFixed(2)} s by our frame walk, ${String(narration.made.file.bytes.length)} bytes`,
    });
  } else {
    checks.push({ what: "live: narration", ok: false, detail: narration.why });
  }

  const effect = await makeSoundEffect(
    { prompt: "a wooden door creaking open slowly", seconds: 5, recent: [] },
    {
      sound: sound.port,
      // A door names no person and is only a sound: both plain answers, as the tool would hear
      // them (MY2, SNB2).
      describe: () =>
        Promise.resolve([
          { id: "imitates_real_person", value: false, probability: 0.01 },
          { id: "only_describes_a_sound", value: true, probability: 0.99 },
        ]),
    },
    { ...audioMaking, titleMaxChars: audioMaking.narration.titleMaxChars },
    ctl
  );
  liveBudget.noteUsd(5 * effectUsdPerSecond);
  if (effect.ok) {
    const path = join(folder, "effect.mp3");
    writeFileSync(path, effect.made.file.bytes);
    const read = probed(path);
    checks.push({
      what: "live: a 5 s sound effect comes back 30 s or less, as an MP3 with the (AI sound effect) title",
      ok:
        read.title?.endsWith("(AI sound effect)") === true &&
        read.seconds > 1 &&
        read.seconds <= 30,
      detail: `title "${read.title ?? ""}", ${read.seconds.toFixed(2)} s by FFmpeg, ${(effect.made.durationSeconds ?? 0).toFixed(2)} s by our frame walk`,
    });
  } else {
    checks.push({ what: "live: sound effect", ok: false, detail: effect.why });
  }

  await recorded?.close();
  if (recorded !== undefined) {
    checks.push({
      what: "live: every item made is in the run's record",
      ok: recorded.failed().length === 0,
      detail: `lost: ${recorded.failed().join(", ") || "none"}`,
    });
  }
  for (const check of checks) {
    console.log(
      `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
    );
  }
  if (checks.some((check) => !check.ok)) process.exitCode = 1;
  console.log(liveBudget.summary());
}

await main();
