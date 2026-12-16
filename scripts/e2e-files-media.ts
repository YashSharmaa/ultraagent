/**
 * The files-and-media round's lanes, one after another (decision MFI7): each builder's scenario on
 * the real composition at `internal`, the real channel and media adapters, real FFmpeg and, for the
 * office pictures and made videos, the code machine's own image under gVisor with the network off.
 * Every vendor is a fake inside its lane's process, so it spends nothing and sends nothing to
 * anyone, and every fixture is made at run time (speech from our own text to speech, pictures drawn
 * in code). Each lane gets a folder of its own under `LOCAL_STATE_DIR`.
 *
 *   LOCAL_STATE_DIR=<own folder> \
 *     pnpm test:e2e-files-media [--image localhost/sandbox-image:<own tag>] [--only b1,b5]
 *
 * No lane here starts or needs a local model: each composes the tree with the helper jobs as
 * shipped, the hosted ones, through its own way out (its fakes, or the vendor under its own live
 * budget), never a model host on this machine (decision LHG5). The image is never the runner's own
 * `:arm64` tag.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { processEnvironment } from "../shared/environment/process.ts";
import { laneTally } from "./lib/lane-record.ts";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const environment = processEnvironment();
const stateDir = environment.LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");
const image = option("image") ?? environment.SANDBOX_TAG;
if (image === undefined || image.trim() === "") {
  throw new Error("Name the image under test with --image or SANDBOX_TAG.");
}
if (image.endsWith(":arm64") || image.endsWith(":amd64")) {
  throw new Error(
    "Never the runner's own image tag: build one of this run's own."
  );
}
const only = option("only")?.split(",");

/** Each lane: its builder, what it proves, and its own arguments. */
const lanes = [
  [
    "b1",
    "a made GIF by sendAnimation, a track by sendAudio, the channel's own form",
    [],
  ],
  [
    "b2",
    "an hour's recording heard with its times, action items at [mm:ss], SubRip",
    [],
  ],
  ["b3", "a moment in a film found and cited by its time", []],
  [
    "b4",
    "office pictures, QR and barcodes, compression in the code machine",
    ["--image", image],
  ],
  ["b5", "narration as an MP3 labelled as AI voice, by sendAudio", []],
  [
    "b6",
    "a labelled slideshow video and GIF made in the code machine",
    ["--image", image],
  ],
] as const;

const results: { builder: string; what: string; passed: boolean }[] = [];
for (const [builder, what, extra] of lanes) {
  if (only !== undefined && !only.includes(builder)) continue;
  const folder = resolve(join(stateDir, builder));
  mkdirSync(folder, { recursive: true });
  console.log(`\n${builder}: ${what}`);
  const run = spawnSync(
    "pnpm",
    [
      "exec",
      "tsx",
      "--import",
      "./shared/environment/load-env.ts",
      `scripts/lib/scenarios/${builder}/run.ts`,
      ...extra,
    ],
    {
      stdio: "inherit",
      env: {
        ...environment,
        LOCAL_STATE_DIR: folder,
        SANDBOX_TAG: image,
      },
      timeout: 30 * 60_000,
    }
  );
  results.push({ builder, what, passed: run.status === 0 });
}

const failed = results.filter(({ passed }) => !passed);
for (const { builder, passed } of results) {
  console.log(`${passed ? "PASS" : "FAIL"}  ${builder}`);
}
laneTally(results.length - failed.length, results.length);
console.log(
  `${String(results.length - failed.length)} of ${String(results.length)} lanes passed.`
);
process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
