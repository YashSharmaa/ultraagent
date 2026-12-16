/**
 * Runs B4's office-and-pictures lane on its own (`office-pictures.ts`): the skills' scripts in the
 * code machine's image, network off, on fixtures made at run time. It spends nothing.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b4/run.ts [--image localhost/sandbox-image:media-b4]
 *
 * The image is B4's own tag by default (`SANDBOX_TAG` names another); never the :arm64 a local bot
 * runs.
 */
import { rmSync } from "node:fs";
import path from "node:path";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import { startLiveBudget } from "../../live-budget";
import { officePicturesScenario } from "./office-pictures";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const environment = processEnvironment();
const stateDir = environment.LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");
const image =
  option("image") ??
  environment.SANDBOX_TAG ??
  "localhost/sandbox-image:media-b4";
if (image.endsWith(":arm64"))
  throw new Error("Never the founders' :arm64 image.");
const liveBudget = startLiveBudget({
  label: "b4:office-pictures",
  estimateUsd: 0,
});

async function main() {
  const folder = path.join(stateDir ?? "", "b4-lane");
  rmSync(folder, { recursive: true, force: true });
  const started = Date.now();
  const rows = await officePicturesScenario({
    folder,
    image,
    skills: path.resolve("agent/subagents/code-agent/skills"),
  });
  const passed = rows.filter((row) => row.ok).length;
  process.stdout.write(
    `${JSON.stringify({ image, passed, of: rows.length, seconds: Math.round((Date.now() - started) / 1000), rows }, null, 1)}\n`
  );
  console.log(liveBudget.summary());
  process.exitCode = passed === rows.length ? 0 : 1;
}

await main();
