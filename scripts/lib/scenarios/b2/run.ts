/**
 * Runs B2's timed-recording lane on its own (`timed-recording.ts`), in one process with the real
 * composition at `internal`, so it needs no database, channel or port.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b2/run.ts [--live] [--market in] [--mac-voice Daniel]
 *
 * Without --live it spends nothing: Scribe is a fake inside this process, every other transcriber
 * is refused, the notes come from a scripted model that cites runs as the real one is told to, and
 * the sign-offs are the test world's, which is safe only because nothing leaves this process.
 * `--real-notes` sends the notes to the real model instead (about $0.02).
 *
 * With --live, the final gate: about 130 characters of speech and 25 s of Scribe, under $0.05 on
 * ElevenLabs, plus the notes. It runs on the ungated adapter, as `voice:roundtrip` does (VOX2),
 * because the clip is ours and nobody's data: it never claims a sign-off the founders have not
 * made. `--record` also writes each item it made at ElevenLabs to the run's own record, which
 * `scenarios/vendor-items/run.ts` then deletes there by id (DVC1).
 */
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { elevenlabsVoiceFor } from "@compose/calls";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { startLiveBudget } from "../../live-budget";
import { openVendorItemsRecord } from "../../vendor-items-record";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import {
  fakeHourScenario,
  liveClipScenario,
  meetingLines,
  withFakeScribe,
} from "./timed-recording";
import type { LaneStack } from "./timed-recording";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const live = process.argv.includes("--live");
const realNotes = process.argv.includes("--real-notes");
const record = process.argv.includes("--record");
const market = option("market") ?? "in";
const macVoice = option("mac-voice") ?? "Daniel";
const liveBudget = startLiveBudget({
  label: live ? "b2:timed-recording-live" : "b2:timed-recording",
  estimateUsd: live ? 0.08 : 0.04,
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
  if (!live) {
    for (const [id, value] of [
      ["elevenlabs-data-use-opt-out", "Opted out"],
      ["elevenlabs-history-cleared", "Deleted daily"],
    ] as const) {
      tree = setAtPath(tree, `attestations.${id}`, {
        checked: "B2's fake lane: no byte leaves this process",
        value,
        by: "B2 fake lane",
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
      if (!live && name === "ELEVENLABS_API_KEY") return fakeKey;
      if (!live && name === "ELEVENLABS_VOICE_ID") return "fakevoice123";
      // The default must be on the stock list, or the adapter is unavailable (SNC1).
      if (!live && name === "ELEVENLABS_STOCK_VOICES") return "fakevoice123";
      return readEnvironmentVariable(name);
    },
    production: false,
    fetch: liveBudget.guard(fetchFor),
    readSignoffs: live ? undefined : readEverySignoff,
  }).stackFor(market, { asDeployment: true });
}

const runLine = /^#(\d+) \[[^\]]+\] (?:Speaker \d+: )?(.*)$/u;

/**
 * A scripted model for the notes, which answers as the real one is told to: each run that says
 * someone will do something is an action item, cited by its number, with its first words quoted.
 */
const scriptedNotes: LaneStack["llm"] = {
  complete: (request) => {
    const last = request.messages.at(-1);
    const user = last?.role === "user" ? last.content[0] : undefined;
    const text = user?.type === "text" ? user.text : "";
    const actions = text.split("\n").flatMap((line) => {
      const match = runLine.exec(line);
      const said = match?.[2] ?? "";
      const at = said.search(/\b[A-Z][a-z]+ will\b/u);
      if (!match || at === -1) return [];
      const sentence = said.slice(at).split(".")[0] ?? "";
      return [
        {
          text: sentence,
          run: Number(match[1]),
          quote: sentence.split(" ").slice(0, 4).join(" "),
        },
      ];
    });
    return Promise.resolve({
      text: JSON.stringify({ summary: "A planning meeting {#1}.", actions }),
      toolCalls: [],
      finishReason: "stop",
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    });
  },
};

async function main() {
  const uploads: Parameters<typeof withFakeScribe>[2] = [];
  const stack = stackAt(
    live ? fetch : withFakeScribe(fetch, meetingLines(3_600_000), uploads)
  );
  const ctl = { market, signal: AbortSignal.timeout(30 * 60_000) };
  const recorded =
    live && record ? await openVendorItemsRecord(stateDir ?? ".") : undefined;
  const ungated = live
    ? elevenlabsVoiceFor({
        readEnv: readEnvironmentVariable,
        fetch: liveBudget.guard(fetch),
        now: Date.now,
        vendorItems: recorded?.sink,
      })
    : undefined;
  if (ungated !== undefined && !ungated.available) {
    throw new Error(`Missing: ${ungated.missingEnv.join(", ")}`);
  }
  const lane: LaneStack = {
    media: stack.media,
    voice: ungated?.available === true ? ungated.port : stack.voice,
    llm: live || realNotes ? stack.llm : scriptedNotes,
  };
  const checks = live
    ? await liveClipScenario({
        stack: lane,
        ctl,
        folder: join(stateDir ?? ".", "b2-live"),
        macVoice,
        spent: (usd) => {
          liveBudget.noteUsd(usd);
        },
      })
    : await fakeHourScenario({
        stack: lane,
        ctl,
        folder: join(stateDir ?? ".", "b2-hour"),
        uploads,
      });
  await recorded?.close();
  if (recorded !== undefined && recorded.failed().length > 0) {
    console.log(`FAIL  the record lost ${recorded.failed().join(", ")}`);
    process.exitCode = 1;
  }
  for (const check of checks) {
    console.log(
      `${check.pass ? "PASS" : "FAIL"}  ${check.name}\n      ${check.detail}`
    );
  }
  console.log(liveBudget.summary());
  if (!checks.every((check) => check.pass)) process.exitCode = 1;
}

await main();
