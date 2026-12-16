/**
 * Runs B3's video-moments lane on its own (`video-moments.ts`), in one process with the real
 * composition at `internal`, so it needs no database, channel or port of its own.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b3/run.ts [--live] [--market in] [--mac-voice Daniel]
 *
 * Without --live it spends nothing: Scribe is a fake inside this process (B2's), every other
 * transcriber is refused, and the model is scripted, reading the index as the real one is told to.
 * The sign-offs are the test world's, which is safe only because nothing leaves this process.
 *
 * With --live, the final gate: the real model picks the moments from the index and answers from
 * the stills (about $0.02, under $0.05). Scribe stays the fake: B2's own gate hears a real clip.
 */
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { startLiveBudget } from "../../live-budget";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import { withFakeScribe } from "../b2/timed-recording";
import { spokenLines, videoMomentsScenario } from "./video-moments";
import { fixturePrompts } from "@tests/helpers/registered-text";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const live = process.argv.includes("--live");
const market = option("market") ?? "in";
const macVoice = option("mac-voice") ?? "Daniel";
const liveBudget = startLiveBudget({
  label: live ? "b3:video-moments-live" : "b3:video-moments",
  estimateUsd: live ? 0.05 : 0.01,
});

const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");

/** A key that is obviously not one, made at run time, for the fake Scribe. */
const fakeKey = `fake_${"x".repeat(24)}`;

function stackAt(fetchFor: typeof fetch) {
  let tree = setAtPath(
    controlPlaneTree(controlPlane),
    `markets.${market}.status`,
    "internal"
  );
  tree = setAtPath(tree, `markets.${market}.features.timedTranscripts`, true);
  // The fake Scribe is inside this process, so its sign-offs are the lane's own and nothing more.
  {
    for (const [id, value] of [
      ["elevenlabs-data-use-opt-out", "Opted out"],
      ["elevenlabs-history-cleared", "Deleted daily"],
    ] as const) {
      tree = setAtPath(tree, `attestations.${id}`, {
        checked: "B3's fake lane: no byte leaves this process",
        value,
        by: "B3 fake lane",
        at: new Date().toISOString().slice(0, 10),
      });
    }
    // ElevenLabs' opt-out has no contract reference yet (plan section 5, item 1), so a market that
    // needs no training never admits it; in here no byte reaches it, so the lane lifts that alone.
    tree = setAtPath(
      tree,
      `markets.${market}.dataPolicy.requireNoTraining`,
      false
    );
  }
  const validated = validateControlPlane(tree);
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  return createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: (name) => {
      if (name === "ELEVENLABS_API_KEY") return fakeKey;
      if (name === "ELEVENLABS_VOICE_ID") return "fakevoice123";
      // The default must be on the stock list, or the adapter is unavailable (SNC1).
      if (name === "ELEVENLABS_STOCK_VOICES") return "fakevoice123";
      return readEnvironmentVariable(name);
    },
    production: false,
    fetch: liveBudget.guard(fetchFor),
    // An eval's own words, its fixtures, which the gate holds in a measuring run alone (PRG95).
    measuredPrompts: fixturePrompts,

    // Live, the market's own sign-offs: the model is real. The fake Scribe's attestations above stay.
    readSignoffs: live ? undefined : readEverySignoff,
  }).stackFor(market, { asDeployment: true });
}

async function main() {
  const uploads: Parameters<typeof withFakeScribe>[2] = [];
  // Scribe is always the fake here; with --live only the model is real.
  const stack = stackAt(withFakeScribe(fetch, spokenLines, uploads));
  const ctl = { market, signal: AbortSignal.timeout(15 * 60_000) };
  const checks = await videoMomentsScenario({
    stack: {
      media: stack.media,
      voice: stack.voice,
      llm: live ? stack.llm : undefined,
    },
    ctl,
    folder: join(stateDir ?? ".", "b3-film"),
    macVoice,
    scribeHeard: () => uploads,
    spent: (usd) => {
      liveBudget.noteUsd(usd);
    },
  });
  for (const check of checks) {
    console.log(
      `${check.pass ? "PASS" : "FAIL"}  ${check.name}\n      ${check.detail}`
    );
  }
  console.log(liveBudget.summary());
  process.exitCode = checks.every((check) => check.pass) ? 0 : 1;
}

await main();
