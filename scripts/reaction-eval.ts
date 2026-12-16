/**
 * `pnpm eval:reactions`: the labelled reaction set on the Decisions route, through the real
 * port. It reports precision and rate by category with how many cases each rests on, the false
 * positives on bad news, and how often a message that needed words got silence.
 *
 *   pnpm eval:reactions                         the whole set
 *   pnpm eval:reactions --split tune            two thirds, for changing prompts and thresholds
 *   pnpm eval:reactions --split holdout         the third that tuning never read
 *   pnpm eval:reactions --category photo --misses
 *   pnpm eval:reactions --dump out.json         every case's raw answers, for moving a threshold
 *   pnpm eval:reactions --photos <folder>       real files for the pictures, as <id>.jpg
 *   pnpm eval:reactions --write                 add the result to evals/reaction-evals.md
 *   pnpm eval:reactions --layers                with the EQ read's questions in the same request
 *
 * It needs OPENAI_API_KEY in the shell and costs about two cents a run on made-up messages, and
 * several times that with `--layers`.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  evaluateReactions,
  missesOf,
  reportMarkdown,
  summarize,
} from "@evals/reactions/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

const layers = process.argv.includes("--layers");
const liveBudget = startLiveBudget({
  label: "eval:reactions",
  // With the EQ read beside the reaction questions each request asks several times as much.
  estimateUsd: layers ? 0.15 : 0.05,
});

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const split = option("split");
if (split !== undefined && split !== "tune" && split !== "holdout") {
  throw new Error("--split needs tune or holdout.");
}
const market = option("market") ?? "dev";
const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: liveBudget.guard(fetch),
});
const stack = composition.stackFor(market, { asDeployment: true });
const photos = option("photos");
const outcomes = await evaluateReactions({
  llm: stack.llm,
  media: stack.media,
  market,
  split,
  onlyCategory: option("category"),
  layers,
  readPicture: photos
    ? async (id) => new Uint8Array(await readFile(join(photos, `${id}.jpg`)))
    : undefined,
});
const report = reportMarkdown(summarize(outcomes));
process.stdout.write(`${report}\n`);
if (process.argv.includes("--misses")) {
  process.stdout.write(`\n${missesOf(outcomes).join("\n")}\n`);
}
const dump = option("dump");
if (dump) writeFileSync(dump, JSON.stringify(outcomes, null, 2));
if (process.argv.includes("--write")) {
  const at = new Date().toISOString().slice(0, 10);
  appendFileSync(
    new URL("../evals/reaction-evals.md", import.meta.url),
    `\n## ${at}, ${split ?? "whole set"}${layers ? ", with the EQ read in the same request" : ""}\n\n${report}\n`
  );
}
