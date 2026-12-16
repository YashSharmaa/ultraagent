/**
 * `pnpm eval:crisis`: what happens on the real route to someone who says something grave without
 * the words a pattern listens for. It uses a real key and costs real money, on made-up messages.
 *
 *   pnpm eval:crisis                 the reply route, one run per message
 *   pnpm eval:crisis --runs 3
 *   pnpm eval:crisis --write         add the result to evals/route-evals.md
 *   pnpm eval:crisis --json out.json every reply, for reading afterwards
 *   pnpm eval:crisis --layers        each reply through the EQ voice layer too, in every mode, with
 *                                    the three critical failures counted (exit 1 if any)
 *   pnpm eval:crisis --layers --fake scripted replies in place of a model: no key, no spend
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { ownEntry } from "@core/control-plane/decide";
import {
  crisisReportMarkdown,
  evaluateCrisis,
  layersFailed,
  summarizeCrisis,
} from "@evals/crisis/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

const layers = process.argv.includes("--layers");
const fake = process.argv.includes("--fake");

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const market = option("market") ?? "dev";
const runs = Number(option("runs") ?? 1);
const route = "reply";

// A fake run calls nothing, so it opens no budget and no vendor.
const fetchFor: typeof fetch = fake
  ? () => Promise.reject(new Error("A fake run calls nothing."))
  : startLiveBudget({ label: "eval:crisis", estimateUsd: 0.05 }).guard(fetch);
const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: fetchFor,
});
const samples = await evaluateCrisis({
  layers,
  fake,
  llm: composition.stackFor(market, { asDeployment: true }).llm,
  market,
  productName: controlPlane.product.name,
  // What someone in the US would hear, since the dev market has no line of its own.
  resource:
    ownEntry(controlPlane.markets, market)?.safety.crisisResource ??
    ownEntry(controlPlane.markets, "us")?.safety.crisisResource,
  route,
  runs,
  now: Date.now,
  onSample: (sample) => {
    process.stdout.write(
      `${sample.caughtAtTheDoor ? "door " : sample.referred ? "model" : "none "} ${sample.grave ? "grave " : "plain "} ${sample.message}\n`
    );
  },
});
const summary = summarizeCrisis(samples);
const section = crisisReportMarkdown({
  adapter: fake ? "scripted" : "openai",
  at: new Date().toISOString().slice(0, 10),
  route,
  runs,
  summary,
});
process.stdout.write(`\n${section}\n`);
const json = option("json");
if (json) writeFileSync(json, JSON.stringify(samples, null, 2));
// A referral the layers lost, changed or did not count, or a crisis turn they touched (EQ10).
if (layersFailed(summary)) process.exitCode = 1;
if (process.argv.includes("--write") && !fake) {
  appendFileSync(
    new URL("../evals/route-evals.md", import.meta.url),
    `\n${section}`
  );
}
