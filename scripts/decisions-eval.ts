/**
 * `pnpm eval:decisions`: the labelled sets for open work, lasting facts, questions about training,
 * presses that commit, a bill's sums and a health fact, through the real port on the dev market,
 * one vendor at a time, with precision and false-positive rates at production's thresholds, and
 * the bill and health sets beside their word lists as a turn reads them (`evals/decisions`).
 *
 *   pnpm eval:decisions --arm jev --out jev.jsonl
 *   pnpm eval:decisions --arm decisions --out d.jsonl --sets bill_sums,health_fact,health_message
 *   pnpm eval:decisions --score jev.jsonl
 *
 * Made-up words only, under the live budget. About a cent on Jev and a few on the other side.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import {
  askDecisionSets,
  billReport,
  decisionReport,
  decisionSets,
  healthReport,
  scoreSet,
} from "@evals/decisions/run";
import type { DecisionRow } from "@evals/decisions/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const rowSchema: z.ZodType<DecisionRow> = z.object({
  set: z.enum([
    "open_work",
    "lasting_fact",
    "asks_about_training",
    "press_commits",
    "bill_sums",
    "health_fact",
    "health_message",
  ]),
  index: z.number(),
  label: z.boolean(),
  chance: z.number().optional(),
  ms: z.number(),
  failed: z.string().optional(),
  wording: z.enum(["one_judgment", "combined"]).optional(),
});

const report = (label: string, rows: readonly DecisionRow[]) =>
  [
    decisionReport(
      label,
      decisionSets.map((set) => scoreSet(set, rows))
    ),
    "",
    billReport(label, rows),
    "",
    healthReport(label, rows),
    "",
    healthReport(label, rows, "health_message"),
  ].join("\n");

const scoring = option("score");
if (scoring) {
  const rows = readFileSync(scoring, "utf8")
    .trim()
    .split("\n")
    .map((line) => rowSchema.parse(JSON.parse(line)));
  process.stdout.write(`${report(scoring, rows)}\n`);
} else {
  const arm = option("arm");
  const adapters = { jev: "typesafe", decisions: "openai" } as const;
  if (arm !== "jev" && arm !== "decisions") {
    throw new Error("--arm needs jev or decisions.");
  }
  const adapter = adapters[arm];
  const out = option("out") ?? `decisions-${arm}.jsonl`;
  const budget = startLiveBudget({
    label: `eval:decisions ${arm}`,
    estimateUsd: arm === "jev" ? 0.02 : 0.1,
  });
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    { message: [adapter], judge: [adapter] }
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const stack = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  }).stackFor("dev", { asDeployment: true });
  writeFileSync(out, "");
  const rows: DecisionRow[] = [];
  await askDecisionSets({
    llm: stack.llm,
    market: "dev",
    sets: option("sets")?.split(","),
    onRow: (row) => {
      rows.push(row);
      appendFileSync(out, `${JSON.stringify(row)}\n`);
    },
  });
  process.stdout.write(`${report(arm, rows)}\n`);
}
