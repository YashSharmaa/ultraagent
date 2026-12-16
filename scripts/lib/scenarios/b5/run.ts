/**
 * Runs B5's narration lane on its own (`narration.ts`), in one process with the real composition at
 * `internal`: the real ElevenLabs voice adapter against a fake ElevenLabs here, and the real Telegram
 * adapter against a fake Bot API. It spends nothing and sends nothing to anyone.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b5/run.ts [--market au]
 *
 * The final gate's live run is `live.ts` beside this.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { audioMaking } from "@config/settings";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { fakeElevenlabsAudio } from "@tests/helpers/fake-elevenlabs-audio";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import { startLiveBudget } from "../../live-budget";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import { narrationScenario } from "./narration";
import type { LaneCheck } from "./narration";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const market = option("market") ?? "au";
const liveBudget = startLiveBudget({ label: "b5:narration", estimateUsd: 0 });
const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");

/** Made-up secrets the fakes alone ever see. */
const fakeToken = `123456:${"x".repeat(30)}`;
const fakeKey = `fake_${"x".repeat(24)}`;

/** A real MP3 of a tone, by FFmpeg, so what Telegram is handed would play: nobody's voice. */
function toneMp3(folder: string) {
  const path = join(folder, "tone.mp3");
  const made = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=330:duration=6",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      "-metadata",
      "title=Vendor title",
      path,
    ],
    { stdio: "ignore" }
  );
  if (made.status !== 0) throw new Error("ffmpeg could not draw the tone.");
  return path;
}

/**
 * The composition with narration on for the founders at `internal`, or, as testers have it, off at
 * `beta` (FD1): at `internal` every listed feature is on, so "off" is only ever tested where it is.
 */
function stackAt(narration: boolean, fetchFor: typeof fetch) {
  let tree = setAtPath(
    controlPlaneTree(controlPlane),
    `markets.${market}.status`,
    narration ? "internal" : "beta"
  );
  tree = setAtPath(tree, `markets.${market}.features.narration`, narration);
  // The fake ElevenLabs is inside this process, so its sign-offs are the lane's own and nothing more.
  // The sound adapter's third, the founders' acceptance that sound effects and songs are cleared by
  // hand (SNA5), as the integrator records it in the file, so the lane runs on the same list.
  for (const [id, value] of [
    ["elevenlabs-data-use-opt-out", "Opted out"],
    ["elevenlabs-history-cleared", "Deleted daily"],
    ["elevenlabs-sound-kept-accepted", "Accepted, cleared by hand"],
  ] as const) {
    tree = setAtPath(tree, `attestations.${id}`, {
      checked: "B5's fake lane: no byte leaves this process",
      value,
      by: "B5 fake lane",
      at: new Date().toISOString().slice(0, 10),
    });
  }
  // ElevenLabs' opt-out has no contract reference yet (plan section 5, item 1); nothing reaches it.
  tree = setAtPath(
    tree,
    `markets.${market}.dataPolicy.requireNoTraining`,
    false
  );
  const validated = validateControlPlane(tree);
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  return createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: (name) => {
      if (name === "TELEGRAM_BOT_TOKEN") return fakeToken;
      if (name === "TELEGRAM_WEBHOOK_SECRET_TOKEN") return "b5-lane-secret";
      if (name === "ELEVENLABS_API_KEY") return fakeKey;
      if (name === "ELEVENLABS_VOICE_ID") return "lanevoice0001";
      // Six made-up stock ids in the settings' order, Eric's first and the deployment's own, as the
      // shared env file holds them since the founders chose the six (DVC5, DX10).
      if (name === "ELEVENLABS_STOCK_VOICES") {
        return [
          "lanevoice0001",
          "lanevoice0002",
          "lanevoice0003",
          "lanevoice0004",
          "lanevoice0005",
          "lanevoice0006",
        ].join(",");
      }
      return readEnvironmentVariable(name);
    },
    production: false,
    fetch: fetchFor,
    readSignoffs: readEverySignoff,
  }).stackFor(market, { asDeployment: true });
}

async function fakeLane(folder: string): Promise<readonly LaneCheck[]> {
  const tone = new Uint8Array(readFileSync(toneMp3(folder)));
  const vendor = fakeElevenlabsAudio({
    override: (call) =>
      call.url.pathname.startsWith("/v1/text-to-speech/")
        ? new Response(Buffer.from(tone), {
            headers: { "content-type": "audio/mpeg" },
          })
        : undefined,
  });
  const fake = await startFakeTelegram(fakeToken);
  try {
    // Telegram's host goes to the fake Bot API and ElevenLabs' to the fake vendor; nothing else leaves.
    const route: typeof fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const host = new URL(url).hostname;
      if (host === "api.telegram.org") return fake.fetch(input, init);
      if (host.endsWith("elevenlabs.io")) return vendor.fetch(input, init);
      return Promise.reject(
        new Error(`This lane reaches nothing but the fakes: ${host}`)
      );
    };
    return await narrationScenario({
      stack: stackAt(true, route),
      offStack: stackAt(false, route),
      fake,
      vendor,
      limits: audioMaking.narration,
      conversation: { channel: "telegram", conversationId: "4242" },
      ctl: { market, signal: AbortSignal.timeout(120_000) },
    });
  } finally {
    await fake.close();
  }
}

async function main() {
  const folder = join(stateDir ?? ".", "b5-lane");
  mkdirSync(folder, { recursive: true });
  try {
    const checks = await fakeLane(folder);
    for (const check of checks) {
      console.log(
        `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
      );
    }
    if (checks.length === 0 || checks.some((check) => !check.ok))
      process.exitCode = 1;
  } finally {
    console.log(liveBudget.summary());
  }
}

await main();
