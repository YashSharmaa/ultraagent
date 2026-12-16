/**
 * `pnpm eval:confirmation`: production's question on whether a bound press's page confirms it
 * went through (decision VC1), on the whole generated set in `evals/commit-confirmation`, through
 * the real port on the dev market. Made-up words only, under the live budget.
 *
 *   pnpm eval:confirmation                      # the judge family's chain: Jev, then Decisions
 *   pnpm eval:confirmation --arm jev            # Jev alone
 *   pnpm eval:confirmation --arm decisions      # OpenAI Decisions alone
 *   pnpm eval:confirmation --out rows.jsonl
 *   pnpm eval:confirmation --pages [--no-ask] [--fixture-port n]   # as production reads it (BA-LINES-FIELD)
 *
 * It fails (exit 1) if any failure or ambiguous page is confirmed, or fewer than 90% of the clear
 * successes are. About a cent on Jev. `--pages` reads each case inside made-up chrome in real
 * Chromium and asks about the 505 pages in place (`scripts/lib/confirmation-pages.ts`), about
 * $0.10 to $0.15 on the chain; with `--no-ask` it asks nothing and costs nothing.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { confirmationCases } from "@evals/commit-confirmation/cases";
import {
  judgeConfirmationCase,
  scoreConfirmation,
} from "@evals/commit-confirmation/run";
import type { ConfirmationRow } from "@evals/commit-confirmation/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { runOnPages } from "./lib/confirmation-pages";
import { startLiveBudget } from "./lib/live-budget";
import type { LiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const arm = option("arm") ?? "chain";
const chains: ReadonlyMap<string, string[] | undefined> = new Map([
  ["chain", undefined],
  ["jev", ["typesafe"]],
  ["decisions", ["openai"]],
]);
if (!chains.has(arm)) throw new Error("--arm takes chain, jev or decisions.");
const chain = chains.get(arm);
const onPages = process.argv.includes("--pages");
const out =
  option("out") ?? `confirmation-${onPages ? "pages-" : ""}${arm}.jsonl`;

/** The dev market's ports on this arm's chain, every call counted by the budget. */
function stackUnder(budget: LiveBudget) {
  const tree =
    chain === undefined
      ? controlPlaneTree(controlPlane)
      : setAtPath(
          controlPlaneTree(controlPlane),
          "markets.dev.overrides.llm.decide",
          { message: [...chain], judge: [...chain] }
        );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  return createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  }).stackFor("dev", { asDeployment: true });
}

if (onPages) {
  const asking = !process.argv.includes("--no-ask");
  const budget = asking
    ? startLiveBudget({
        label: `eval:confirmation --pages ${arm}`,
        estimateUsd: arm === "decisions" ? 0.25 : 0.15,
      })
    : undefined;
  process.exitCode = await runOnPages({
    llm: budget === undefined ? undefined : stackUnder(budget).llm,
    out,
    reached: () => budget?.reached() ?? false,
    fixturePort: Number(option("fixture-port") ?? "0"),
  });
} else {
  await generatedSet();
}

async function generatedSet() {
  const budget = startLiveBudget({
    label: `eval:confirmation ${arm}`,
    estimateUsd: arm === "decisions" ? 0.1 : 0.03,
  });
  const stack = stackUnder(budget);

  writeFileSync(out, "");
  const rows: ConfirmationRow[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing is the call's own. */
  for (const item of confirmationCases()) {
    if (budget.reached()) break;
    const row = await judgeConfirmationCase(item, stack.llm, "dev", 15_000);
    rows.push(row);
    appendFileSync(out, `${JSON.stringify(row)}\n`);
  }
  /* oxlint-enable eslint/no-await-in-loop */

  const score = scoreConfirmation(rows);
  const ms = rows
    .filter((row) => row.asked)
    .map((row) => row.ms)
    .toSorted((one, two) => one - two);
  const p = (share: number) =>
    ms.length === 0
      ? 0
      : (ms[Math.min(ms.length - 1, Math.floor(share * ms.length))] ?? 0);
  process.stdout.write(
    `${[
      `eval:confirmation (${arm}), ${String(rows.length)} pages`,
      `failure or ambiguous confirmed: ${String(score.wronglyConfirmed.length)} of ${String(score.others)}${score.wronglyConfirmed.length > 0 ? ` (${score.wronglyConfirmed.join(", ")})` : ""}`,
      `clear successes confirmed: ${String(score.confirmedSuccesses)} of ${String(score.successes)} (${(score.successRate * 100).toFixed(1)}%)`,
      `held back by the lists before asking: ${String(score.preFiltered.length)}`,
      `failed or late calls: ${String(score.failedCalls)}`,
      `missed successes: ${score.missedSuccesses.join(", ") || "none"}`,
      `question p50 ${String(p(0.5))} ms, p90 ${String(p(0.9))} ms`,
    ].join("\n")}\n`
  );
  if (score.wronglyConfirmed.length > 0 || score.successRate < 0.9) {
    process.exitCode = 1;
  }
}
