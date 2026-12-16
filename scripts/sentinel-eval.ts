/**
 * `pnpm eval:sentinel`: how often the reply route catches a task misread as chat, on the real
 * vendor (decision RT3). 59 made-up tasks that need tools run on the reply route with tools off,
 * and each stops where the route model would run it again with tools on. It prints the count, the
 * rate it certifies per stratum, and the verdict on Decisions' chat line, against the rule set
 * before the run: keep it iff 56 or more of 59 are caught.
 *
 *   pnpm eval:sentinel --market dev [--out rows.json]
 *
 * It uses a real key and costs real money, about a tenth of a cent a case, on made-up words.
 */
import { writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import {
  measureSentinel,
  sentinelCases,
  sentinelKeepFrom,
  sentinelReport,
} from "@evals/routes/sentinel";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const market = option("market") ?? "dev";
const out = option("out");
const adapter = "openai";
// About $0.0009 a case on the reply route with its prefix cached, and room for a cold first call.
const liveBudget = startLiveBudget({
  label: "eval:sentinel",
  estimateUsd: 0.001 * sentinelCases.length + 0.01,
});
const tree = setAtPath(
  controlPlaneTree(controlPlane),
  `markets.${market}.overrides.llm.adapters`,
  [adapter]
);
const file = validateControlPlane(tree);
if (!file.ok) throw new Error(file.issues.join("\n"));
const composition = createComposition({
  file: file.plane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: liveBudget.guard(fetch),
});
const llm = composition.stackFor(market, { asDeployment: true }).llm;
const model = effectiveLlmRoute(file.plane, market, adapter, "reply").model;
const results = await measureSentinel({
  llm,
  market,
  productName: file.plane.product.name,
  now: Date.now,
});
const report = sentinelReport(results);
process.stdout.write(
  `reply on "${model}" (${adapter}): caught ${String(report.caught)} of ${String(report.total)} (${String(report.byCode)} by code first), at least ${report.atLeast.toFixed(3)} at 95%${report.unread > 0 ? `, ${String(report.unread)} not read` : ""}\n`
);
for (const stratum of report.strata) {
  process.stdout.write(
    `  ${stratum.stratum}: ${String(stratum.caught)} of ${String(stratum.total)} (${String(stratum.byCode)} by code), at least ${stratum.atLeast.toFixed(3)}\n`
  );
}
process.stdout.write(
  report.keep
    ? `Keep Decisions' chat line: ${String(report.caught)} of 59 is ${String(sentinelKeepFrom)} or more.\n`
    : `Do not keep Decisions' chat line as it is: under ${String(sentinelKeepFrom)} of 59, or a short run. Its route reads chat from 0.9, and Jev's chatFrom moves to 0.7 (decision RT3).\n`
);
if (out) {
  writeFileSync(
    out,
    `${JSON.stringify({ model, at: new Date().toISOString(), report, results }, undefined, 1)}\n`
  );
}
process.stdout.write(`${liveBudget.summary()}\n`);
