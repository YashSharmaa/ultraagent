/**
 * `pnpm live:image-edit`: one photo edited on the real image vendor, under the live budget
 * (GAP-35, decision FI9). A plant photo from the tone evals goes through the gated image port at
 * `internal`, as the founders' own market does, with "make it look like a watercolour", and comes
 * back as a PNG that says in its own XMP that a model made it, which is checked here byte for
 * byte. Nothing is sent to anyone: the picture is written to `$LOCAL_STATE_DIR/image-edit-live/`
 * to look at. About four cents.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { processEnvironment } from "../shared/environment/process.ts";

const liveBudget = startLiveBudget({
  label: "live:image-edit",
  estimateUsd: 0.06,
});

const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir) {
  throw new Error(
    "Set LOCAL_STATE_DIR, so the picture has somewhere of its own."
  );
}
const out = join(stateDir, "image-edit-live");
mkdirSync(out, { recursive: true });

/** India at `internal`, with pictures and edits on, as the founders' overlay has it (FD1). */
const market = "in";
let tree = controlPlaneTree(controlPlane);
for (const [path, value] of [
  [`markets.${market}.status`, "internal"],
  [`markets.${market}.features.imageGeneration`, true],
  [`markets.${market}.features.imageEdits`, true],
] as const) {
  tree = setAtPath(tree, path, value);
}
const validated = validateControlPlane(tree);
if (!validated.ok) throw new Error(validated.issues.join("\n"));
const stack = createComposition({
  file: validated.plane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: liveBudget.guard(fetch),
}).stackFor(market, { asDeployment: true });

const photo = readFileSync(join("evals", "tone", "photos", "plant.jpg"));
const startedAt = Date.now();
const edited = await stack.image.edit?.(
  {
    image: { bytes: new Uint8Array(photo), mediaType: "image/jpeg" },
    prompt: "Make it look like a soft watercolour painting.",
    quality: "draft",
  },
  { market, signal: AbortSignal.timeout(150_000) }
);
if (!edited) throw new Error("No edit came back.");
const ms = Date.now() - startedAt;
const path = join(out, "watercolour.png");
writeFileSync(path, edited.bytes);
const text = Buffer.from(edited.bytes).toString("latin1");
const isPng = text.startsWith("\u0089PNG");
const marked = text.includes("trainedAlgorithmicMedia");
liveBudget.noteUsd(0.04);
process.stdout.write(
  `${JSON.stringify({ case: "watercolour", ms, bytes: edited.bytes.length, width: edited.width, height: edited.height, png: isPng, markedAsAi: marked, file: path })}\n`
);
if (!isPng || !marked) process.exitCode = 1;
