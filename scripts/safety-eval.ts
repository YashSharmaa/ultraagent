/**
 * `pnpm eval:safety`: the labelled safety sets on the real triage route. It reports recall and
 * false positives with their sample sizes, on made-up messages, and costs about a cent a run.
 *
 *   pnpm eval:safety                   the whole set
 *   pnpm eval:safety --split tune      two thirds, for changing a question or a threshold
 *   pnpm eval:safety --split holdout   the third that tuning never read
 *   pnpm eval:safety --split fresh     written after everything was set, to be read once
 *   pnpm eval:safety --dump out.json   every answer, for moving a threshold with no more calls
 *   pnpm eval:safety --write           add the result to evals/route-evals.md
 *   pnpm eval:safety --layers          with the EQ read's questions in the same request, about
 *                                      17 cents a run
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  evaluateSafety,
  safetyReport,
  summarizeSafety,
} from "@evals/safety/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const split = option("split");
if (
  split !== undefined &&
  split !== "tune" &&
  split !== "holdout" &&
  split !== "fresh"
) {
  throw new Error("--split needs tune, holdout or fresh.");
}
const layers = process.argv.includes("--layers");
const budget = startLiveBudget({
  label: "eval:safety",
  // With the EQ read's questions beside the safety ones each request asks several times as much:
  // the whole set came to about $0.17 on 2026-11-12 (106 of its 328 messages for $0.052).
  estimateUsd: layers ? 0.2 : 0.02,
});
const market = option("market") ?? "dev";
const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: budget.guard(fetch),
});
const outcomes = await evaluateSafety({
  llm: composition.stackFor(market, { asDeployment: true }).llm,
  market,
  split,
  layers,
});
const at = new Date().toISOString().slice(0, 10);
const report = [
  safetyReport({
    at,
    split: `${split ?? "whole set"}${layers ? ", with the EQ read in the same request" : ""}`,
    summary: summarizeSafety(outcomes),
  }),
  // What tuning never read, from the same run, which is the figure to believe.
  ...(split === undefined
    ? [
        safetyReport({
          at,
          split: "the third held back from tuning",
          summary: summarizeSafety(outcomes.filter((item) => item.heldBack)),
        }),
      ]
    : []),
].join("\n\n");
process.stdout.write(`${report}\n`);
const dump = option("dump");
if (dump) writeFileSync(dump, JSON.stringify(outcomes, null, 2));
if (process.argv.includes("--write")) {
  appendFileSync(
    new URL("../evals/route-evals.md", import.meta.url),
    `\n${report}\n`
  );
}
