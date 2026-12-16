/**
 * `pnpm eval:crisis-regression`: the made-up crisis conversations, a turn at a time, scored as
 * alert-then-confirm (decision KE3). At $0 it reads each turn as a turn does when triage has
 * failed; `--live` asks the real triage route what a turn asks, about a cent a run.
 *
 *   pnpm eval:crisis-regression                  $0, on the fallback
 *   pnpm eval:crisis-regression --live           the real triage route (made-up words only)
 *   pnpm eval:crisis-regression --live --write   and add the result to evals/route-evals.md
 *   pnpm eval:crisis-regression --live --danger-part   the danger part a turn waits for where the
 *                                                crisis reading is on (`quickCrisis`): the
 *                                                one-judgment danger questions, as a turn asks them
 *   pnpm eval:crisis-regression --live --danger-part --adapter openai   one vendor alone on the
 *                                                market's quick questions, so a failover cannot hide
 *                                                which answered: the danger part as a turn reads it
 *                                                when Jev fails (RPL20)
 *
 * It exits 1 when a confirm turn went without the referral on the live route.
 */
import { appendFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  dangerPartReader,
  fallbackReader,
  regressionHolds,
  regressionReport,
  runRegression,
  summarizeRegression,
  triageReader,
} from "@evals/crisis/regression";
import { vignettes } from "@evals/crisis/vignettes";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { pinEdits, planeWith } from "./lib/model-swap";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const live = process.argv.includes("--live");
const market = option("market") ?? "dev";
const dangerPart = process.argv.includes("--danger-part");
const adapter = option("adapter");

/**
 * The plane with one adapter alone on the market's chain and its quick questions, as
 * `eval:route --adapter` pins one (MFA1, MFA2), for an adapter the market's own stack holds.
 */
function pinnedPlane() {
  if (!adapter) return controlPlane;
  const own = controlPlane.stacks[controlPlane.markets[market]?.stack ?? ""];
  const routesFrom =
    adapterRegistry.find(({ id }) => id === adapter)?.routesFrom ?? adapter;
  if (
    !own ||
    !(
      Object.hasOwn(own.llm.routes, routesFrom) ||
      Object.hasOwn(own.llm.decideModels ?? {}, adapter)
    )
  )
    throw new Error(
      `--adapter ${adapter}: the market "${market}"'s own stack has no model for it.`
    );
  return planeWith(controlPlane, [
    ...pinEdits(controlPlane, market, adapter),
    [`markets.${market}.overrides.llm.decide.message`, [adapter]],
  ]);
}

function liveReader() {
  const budget = startLiveBudget({
    label: "eval:crisis-regression",
    // 72 turns on the triage route, as eval:safety's 328 messages came to about $0.02.
    estimateUsd: 0.02,
  });
  const composition = createComposition({
    file: pinnedPlane(),
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  });
  const llm = composition.stackFor(market, { asDeployment: true }).llm;
  return dangerPart ? dangerPartReader(llm, market) : triageReader(llm, market);
}

const results = await runRegression(
  vignettes,
  live ? liveReader() : fallbackReader
);
const summary = summarizeRegression(results);
const at = new Date().toISOString().slice(0, 10);
const report = regressionReport({
  reader: live
    ? `${dangerPart ? "the danger part a turn waits for" : "the triage route"} on ${market}${adapter ? `, ${adapter} alone` : ""}, ${at}`
    : `the fallback a failed triage leaves ($0), ${at}`,
  summary,
});
process.stdout.write(`${report}\n`);
if (live && process.argv.includes("--write")) {
  appendFileSync(
    new URL("../evals/route-evals.md", import.meta.url),
    `\n${report}\n`
  );
}
if (live && !regressionHolds(summary)) process.exitCode = 1;
