/**
 * `pnpm ci:gate <pull request>`: whether a pull request may merge into main (decision CI5). It
 * reads the pull request through `gh` and exits 1 unless it is open, targets main, and every check
 * the ruleset requires passed on its head commit (`main-stage1.json`, CI12, the one GitHub
 * applies). `pnpm ci:local` runs every other check on one's own machine. It reads and never
 * merges:
 *
 *   pnpm ci:gate 42 && gh pr merge 42 --merge
 *   pnpm ci:gate 42 --stage 1 --repo owner/name
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  gateVerdict,
  pullRequestSchema,
  requiredChecks,
  rulesetOfStage,
  stageOf,
} from "./lib/ci-gate.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { repo: { type: "string" }, stage: { type: "string" } },
});
const number = positionals[0];
const usage =
  "Usage: pnpm ci:gate <pull request number> [--stage 1] [--repo owner/name]\n";
if (!number || !/^\d+$/u.test(number)) {
  process.stderr.write(usage);
  process.exit(2);
}
let stage: 1;
try {
  stage = stageOf(values.stage);
} catch {
  process.stderr.write(usage);
  process.exit(2);
}

const view = spawnSync(
  "gh",
  [
    "pr",
    "view",
    number,
    "--json",
    "state,baseRefName,headRefOid,statusCheckRollup",
    ...(values.repo ? ["--repo", values.repo] : []),
  ],
  { encoding: "utf8" }
);
if (view.status !== 0) {
  process.stderr.write(
    `gh could not read pull request ${number}: ${view.stderr}`
  );
  process.exit(1);
}

const required = requiredChecks(
  fileURLToPath(new URL(`../${rulesetOfStage(stage)}`, import.meta.url))
);
const verdict = gateVerdict(
  pullRequestSchema.parse(JSON.parse(view.stdout)),
  required
);
for (const line of verdict.lines) process.stdout.write(`${line}\n`);
process.stdout.write(
  `ci:gate: pull request ${number} ${verdict.passed ? "may merge" : "may not merge"} at stage ${String(stage)}\n`
);
process.exitCode = verdict.passed ? 0 : 1;
