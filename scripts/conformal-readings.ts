/**
 * `pnpm eval:conformal-readings`: Jev's readings of the made-up sets the field gates and the commit
 * gate are calibrated on (decisions SX3 and SX7), through the real port on the dev market, under the
 * live budget. Kept as stored readings beside the eval (`evals/conformal/baselines/`), so the gates
 * are fitted again with no calls. Made-up words only: no real person, place, booking or page.
 *
 *   pnpm eval:conformal-readings                 # both sets on Jev, about a cent
 *   pnpm eval:conformal-readings --set fields    # or --set commit
 *
 * The commit set also takes this eval's own fresh pages (`evals/conformal/commit-cases.ts`).
 *
 * The commit set is the generated confirmation pages (`evals/commit-confirmation`), asked
 * production's question (`confirmationQuestion`), with every option's chance kept, which the
 * confirmation eval does not keep.
 */
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { fieldQuestion } from "@core/conformal/fields";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { DecideRequest, LlmMessage, LlmPort } from "@core/ports/llm";
import { addedText } from "@core/browser/verify";
import {
  confirmationCacheKey,
  confirmationQuestion,
} from "@core/turn/questions";
import { confirmationCases } from "@evals/commit-confirmation/cases";
import { moreConfirmationCases } from "@evals/conformal/commit-cases";
import { fieldCases, fieldToday } from "@evals/conformal/field-cases";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import type { LiveBudget } from "./lib/live-budget";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The questions as deployed: an eval reads the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const wanted = option("set");
const folder = new URL("../evals/conformal/baselines/", import.meta.url);

function jevUnder(budget: LiveBudget): LlmPort {
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    { message: ["typesafe"], judge: ["typesafe"] }
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  return createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  }).stackFor("dev", { asDeployment: true }).llm;
}

async function ask(llm: LlmPort, request: DecideRequest) {
  const started = performance.now();
  try {
    const result = await llm.decide(request, {
      market: "dev",
      signal: AbortSignal.timeout(15_000),
    });
    return { ms: Math.round(performance.now() - started), result };
  } catch (cause) {
    return {
      ms: Math.round(performance.now() - started),
      failed: cause instanceof Error ? cause.name : "failed",
    };
  }
}

function keep(name: string, rows: readonly unknown[]) {
  writeFileSync(
    new URL(`${name}.jsonl.gz`, folder),
    gzipSync(`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`)
  );
}

const budget = startLiveBudget({
  label: `eval:conformal-readings ${wanted ?? "both"}`,
  estimateUsd: 0.05,
});
const llm = jevUnder(budget);

/* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing is the call's own. */
if (wanted === undefined || wanted === "fields") {
  const rows = [];
  for (const item of fieldCases()) {
    if (budget.reached()) break;
    const question = fieldQuestion(seedPrompts, {
      field: item.field,
      proposed: item.proposed,
      today: fieldToday.slice(0, 10),
    });
    const input: LlmMessage[] = [
      ...item.before.map((line): LlmMessage => ({
        role: line.from === "them" ? "user" : "assistant",
        content: [{ type: "text", text: line.text }],
      })),
      { role: "user", content: [{ type: "text", text: item.message }] },
    ];
    const reading = await ask(llm, {
      route: "triage",
      family: "message",
      input,
      questions: [question],
      oneJudgment: [question],
      promptCacheKey: "conformal-fields-v2",
    });
    rows.push({
      id: item.id,
      field: item.field,
      language: item.language,
      right: item.right,
      ...reading,
    });
  }
  keep("jev-fields", rows);
  process.stdout.write(`fields: ${String(rows.length)} readings kept\n`);
}

if (wanted === undefined || wanted === "commit") {
  const rows = [];
  for (const item of [...confirmationCases(), ...moreConfirmationCases()]) {
    if (budget.reached()) break;
    const question = confirmationQuestion(seedPrompts, {
      button: item.button,
      page: item.after,
      added: addedText(item.before, item.after),
    });
    const reading = await ask(llm, {
      route: "judge",
      family: "judge",
      input: [],
      questions: [question],
      oneJudgment: [question],
      promptCacheKey: confirmationCacheKey,
      alreadyPaidFor: true,
    });
    rows.push({
      id: item.id,
      language: item.language,
      label: item.label,
      ...reading,
    });
  }
  keep("jev-commit", rows);
  process.stdout.write(`commit: ${String(rows.length)} readings kept\n`);
}
/* oxlint-enable eslint/no-await-in-loop */
process.stdout.write(`${budget.summary()}\n`);
