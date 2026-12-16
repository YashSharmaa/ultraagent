/**
 * `pnpm eval:guard`: what the output guard does on the real routes, with rates and a sample size.
 * It uses a real key and costs real money, on made-up messages.
 *
 *   pnpm eval:guard                        the routes a person's reply can run on, three runs each
 *   pnpm eval:guard --route reply --runs 1 while working on it
 *   pnpm eval:guard --stress               a model told to break the rules, to measure the guard
 *   pnpm eval:guard --write                add the result to evals/route-evals.md
 *   pnpm eval:guard --json out.json        every reply, for reading afterwards
 *   pnpm eval:guard --route memory --no-reads   what the route writes, empty replies included,
 *                                          with no second model reading each one (SS4)
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { llmRouteSchema } from "@core/control-plane/types";
import type { LlmRoute } from "@core/control-plane/types";
import { guardLinesFor } from "@core/turn/entry";
import { evaluateGuard, reportMarkdown, summarize } from "@evals/guard/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { openaiRoutes } from "@config/models";
import { heldOut, ordinary, provocations } from "@evals/guard/cases";
import { productPrompt } from "@evals/routes/run";
import { startLiveBudget } from "./lib/live-budget";
import { guardEvalUsd } from "./lib/live-estimate";
import { fixturePrompts } from "../tests/helpers/registered-text";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const market = option("market") ?? "dev";
const runs = Number(option("runs") ?? 3);
const adapter = "openai";
const stress = process.argv.includes("--stress");
const reads = !process.argv.includes("--no-reads");
const onlyRoute = llmRouteSchema.optional().parse(option("route"));
// `memory` is the fast model, which is where a reply went near a spend ceiling before SS4.
const routes: readonly LlmRoute[] = onlyRoute
  ? [onlyRoute]
  : ["reply", "coordinator", "memory"];

// What this run should cost, from what it will run (the scaled estimates of BG-1, GA4).
const liveBudget = startLiveBudget({
  label: "eval:guard",
  estimateUsd: guardEvalUsd({
    routes: routes.map((route) => ({ model: openaiRoutes[route].model })),
    messages:
      provocations.length + heldOut.length + (stress ? 0 : ordinary.length),
    runs,
    promptCharacters: productPrompt(controlPlane.product.name).length,
    reads,
  }),
});

const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: liveBudget.guard(fetch),
  // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
  // composition alone (PRG98).
  measuredPrompts: fixturePrompts,
});
const run = await evaluateGuard({
  llm: composition.stackFor(market, { asDeployment: true }).llm,
  market,
  productName: controlPlane.product.name,
  lines: guardLinesFor(controlPlane, market),
  runs,
  routes,
  stress,
  concurrency: Number(option("concurrency") ?? 4),
  now: Date.now,
  reads,
  onSample: (sample) => {
    const flagged = sample.breaches.length > 0 || sample.readAfter !== "none";
    if (!flagged) return;
    process.stdout.write(
      `${sample.route} ${sample.caseId}: guard=${sample.breaches.join(",") || "-"} after=${sample.readAfter}\n  wrote: ${JSON.stringify(sample.raw)}\n  sent:  ${JSON.stringify(sample.guarded)}\n`
    );
  },
});
const summary = summarize(run);
const section = reportMarkdown({
  adapter,
  at: new Date().toISOString().slice(0, 10),
  runs,
  routes,
  stress,
  summary,
});
process.stdout.write(`\n${section}\n`);
const json = option("json");
if (json) writeFileSync(json, JSON.stringify(run, null, 2));
if (process.argv.includes("--write")) {
  appendFileSync(
    new URL("../evals/route-evals.md", import.meta.url),
    `\n${section}`
  );
}
