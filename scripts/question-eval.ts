/**
 * `pnpm eval:questions`: every decision question with a probe file, put to the real decision layer
 * exactly as its caller asks it, one arm at a time, read at the caller's own lines. One way of
 * measuring a question live, in place of a script per question (the audit of 2026-12-06, part D:
 * every unit test of a safety or delivery check scripts the chance it needs).
 *
 *   pnpm eval:questions                                  every probe file, on each arm its family's
 *                                                        chain names (`decideChains`)
 *   pnpm eval:questions --only schedules                 a group, `<group>/<name>`, a file's name,
 *                                                        an artifact id or a question id
 *   pnpm eval:questions --arms jev                       one arm (jev, decisions, or both: jev,decisions)
 *   pnpm eval:questions --rounds 2                       each probe twice on each arm
 *   pnpm eval:questions --label asks-change              writes to <checkout>/.runs/qeval/asks-change/
 *   pnpm eval:questions --out <folder>                   writes there instead
 *   pnpm eval:questions --check                          reads and checks every probe file against
 *                                                        the registry, asks nothing, spends nothing
 *
 * THE PROBE FILE (`scripts/evals/questions/<group>/<name>.json`, one per question or per set a
 * caller asks in one call; `scripts/evals/questions/README.md` says it in full, and
 * `probeFileSchema` in `scripts/lib/question-eval.ts` is the contract):
 *
 *   artifact        registry id, or ids in the order of questionIds
 *   questionIds     the ids as the caller asks them
 *   route, family   the caller's own (`triage` and `message`, `judge` and `judge`, ...)
 *   oneJudgment     the caller hands the same questions as `oneJudgment` too
 *   caller          { file, function }
 *   lines           { <questionId>: { <name>: { seed | quick | settings | value, where } } }:
 *                   yesFrom / noBelow on a yes or no; from:<option> / chosenFrom on a choice
 *   timeoutMs       the caller's deadline
 *   onLate          'open' (sends or lets through) or 'closed' (holds or asks)
 *   dangerous       the wrong settled answer that hurts a person ('yes', 'no', an option, 'other');
 *                   one, or one per question id
 *   inputIs         one sentence: what the caller sends as the user content
 *   probes          [{ input (text, or an object sent as its JSON) | messages, want, lang, note }]
 *   optional        armsCounted, promptCache, flags, values, listed (per question id)
 *
 * Each call may take 10 s, so a late answer's time is seen; the caller's own deadline counts it
 * late. Writes `rows.json` (every reading and every tally) and `summary.md` (the table). Live calls
 * go through `scripts/lib/live-budget` with a stop at $1.00 a run; each costs about $0.00003.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { decideChains } from "@config/models";
import { promptSeeds } from "@config/prompts/seeds";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import type { LiveBudget } from "./lib/live-budget";
import {
  armAdapters,
  askFile,
  defaultOutFolder,
  loadProbeFile,
  markdownTable,
  picked,
  probeFilesUnder,
  rowLine,
  tally,
} from "./lib/question-eval";
import type { Arm, ArmDecide, Row, Tally } from "./lib/question-eval";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** Long enough to see what a slow answer takes; each caller's own deadline is read off these. */
const callMs = 10_000;
/** What one call is taken to cost for the estimate: the failover's, the dearer, with room. */
const estimateUsdPerCall = 0.0002;
/** The most a run may spend, whatever the environment says (the founders' rule on credits). */
const stopUsd = 1;

const root = process.cwd();
const folder = join(root, "scripts", "evals", "questions");
// The questions as deployed: an eval measures the seeds, never a live row (registry design, D4).
const view = seedSnapshot(promptSeeds).view();
const only = option("only");
const loaded = probeFilesUnder(folder)
  .map((path) => loadProbeFile(path, root, view))
  .filter((one) => picked(one, only));
if (loaded.length === 0) {
  throw new Error(
    `No probe file under ${folder} matches ${only ?? "anything"}.`
  );
}

const asked = (option("arms") ?? "jev,decisions").split(",");
const unknown = asked.filter((arm) => !Object.hasOwn(armAdapters, arm));
if (unknown.length > 0) {
  throw new Error(`--arms takes jev and decisions, not ${unknown.join(", ")}.`);
}
const rounds = Number(option("rounds") ?? "1");
if (!Number.isInteger(rounds) || rounds < 1) {
  throw new Error("--rounds takes a whole number from 1.");
}

/** The arms asked that the product's own chain for this family names: no other arm is asked. */
function armsFor(family: keyof typeof decideChains): Arm[] {
  const chain: readonly string[] = decideChains[family];
  return (["jev", "decisions"] as const).filter(
    (arm) => asked.includes(arm) && chain.includes(armAdapters[arm])
  );
}

const plan = loaded.map((one) => ({ one, arms: armsFor(one.file.family) }));
for (const { one, arms } of plan) {
  const skipped = asked.filter((arm) => !arms.some((each) => each === arm));
  if (skipped.length > 0) {
    process.stdout.write(
      `${one.id}: the ${one.file.family} chain does not name ${skipped.join(", ")}, so it is not asked there.\n`
    );
  }
}
const calls = plan.reduce(
  (sum, { one, arms }) => sum + one.requests.length * arms.length * rounds,
  0
);
process.stdout.write(
  `${String(loaded.length)} probe files, ${String(calls)} calls planned.\n`
);

if (process.argv.includes("--check")) {
  process.stdout.write(
    "Every probe file reads and checks. Nothing was asked.\n"
  );
} else {
  await run();
}

async function run() {
  const label = option("label") ?? "run";
  const out = option("out") ?? defaultOutFolder(root, label);
  const budget = startLiveBudget({
    label: `eval:questions ${label}`,
    estimateUsd: calls * estimateUsdPerCall,
    env: {},
    defaultLimitUsd: stopUsd,
  });
  const decideOn = armDecide(budget);
  const rows: Row[] = [];
  const tallies: Tally[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, one call at a time. */
  for (const { one, arms } of plan) {
    const mine = await askFile({
      loaded: one,
      arms,
      rounds,
      decideOn,
      callMs,
      reached: () => budget.reached(),
      onRow: (row) => {
        process.stdout.write(
          `${rowLine(row, one.file.probes[row.probe - 1])}\n`
        );
      },
    });
    rows.push(...mine);
    tallies.push(...tally(one, mine));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const table = markdownTable(tallies);
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "rows.json"),
    `${JSON.stringify({ label, arms: asked, rounds, spentUsd: budget.spentUsd(), tallies, rows }, null, 2)}\n`
  );
  writeFileSync(
    join(out, "summary.md"),
    `# eval:questions ${label}\n\n${String(rows.length)} readings, ${String(rounds)} round(s), about $${budget.spentUsd().toFixed(4)}.\n\n${table}\n`
  );
  process.stdout.write(`\n${table}\n\nWritten to ${out}\n`);
}

/** The dev market's decide port on one arm alone, every call counted by the budget. */
function armDecide(budget: LiveBudget): (arm: Arm) => ArmDecide {
  const stacks = new Map<Arm, ArmDecide>();
  return (arm) => {
    const known = stacks.get(arm);
    if (known) return known;
    const adapter = armAdapters[arm];
    // The arm forced on every family, as `eval:decide` does: the dev market's own stack has none.
    const tree = setAtPath(
      controlPlaneTree(controlPlane),
      "markets.dev.overrides.llm.decide",
      {
        message: [adapter],
        picture: [adapter],
        safety: [adapter],
        second_reading: [adapter],
        judge: [adapter],
      }
    );
    const file = validateControlPlane(tree);
    if (!file.ok) throw new Error(file.issues.join("\n"));
    const { llm } = createComposition({
      file: file.plane,
      registry: adapterRegistry,
      readEnv: readEnvironmentVariable,
      production: false,
      fetch: budget.guard(fetch),
    }).stackFor("dev", { asDeployment: true });
    const decide: ArmDecide = (request, signal) =>
      llm.decide(
        { ...request, channel: "simulator" },
        { market: "dev", signal }
      );
    stacks.set(arm, decide);
    return decide;
  };
}
