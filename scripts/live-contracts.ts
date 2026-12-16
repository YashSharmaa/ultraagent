/**
 * `pnpm test:live-contracts`: the nightly live contract tests (contract section 12, row 22). Each
 * decision vendor is asked two made-up questions through the real port, on the dev market, so a
 * change at the vendor (a wire field renamed, a model alias moved, a key that stopped working)
 * shows up the next morning and not on someone's turn. A vendor whose key is not set is reported
 * as skipped, and `--require` makes a skip a failure, which is how a nightly job should run it.
 *
 *   pnpm test:live-contracts                 every vendor with a key
 *   pnpm test:live-contracts --require       and fail on any without one
 *
 * About a tenth of a cent a night, under the live budget. It reads no person's words. A scheduled
 * job that runs it holds live keys, so it should never run on a fork.
 */
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { measuredSeeds } from "@config/prompts/seeds";
import {
  asDecideQuestion,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import type { DecideQuestion } from "@core/ports/llm";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { fixturePrompts } from "../tests/helpers/registered-text";

const requireAll = process.argv.includes("--require");
const market = "dev";
const vendors = [
  { adapter: "typesafe", key: "TYPESAFE_API_KEY" },
  { adapter: "openai", key: "OPENAI_API_KEY" },
] as const;

const budget = startLiveBudget({
  label: "test:live-contracts",
  estimateUsd: 0.01,
});

/** Two questions whose answers nobody could argue with, a yes and a no. */
const questions: readonly DecideQuestion[] = [
  "question/eval.live.says-paris",
  "question/eval.live.asks-for-money",
].map((id) =>
  asDecideQuestion(seedSnapshot(measuredSeeds).view().question(id))
);
/** The answer each should get, by its id. */
const expected: ReadonlyMap<string, boolean> = new Map([
  ["says_paris", true],
  ["asks_for_money", false],
]);

const failures: string[] = [];
const report: string[] = [];

/* oxlint-disable eslint/no-await-in-loop -- One vendor at a time, so a timing means something. */
for (const { adapter, key } of vendors) {
  if (!readEnvironmentVariable(key)) {
    report.push(`${adapter}: skipped, ${key} is not set`);
    if (requireAll) failures.push(`${adapter}: no key`);
    continue;
  }
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    { judge: [adapter] }
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const stack = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
    // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
    // composition alone (PRG98).
    measuredPrompts: fixturePrompts,
  }).stackFor(market, { asDeployment: true });
  const startedAt = Date.now();
  try {
    const result = await stack.llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: "Paris is lovely in spring, I hear." },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        holdsNoPersonWords: true,
        alreadyPaidFor: true,
      },
      { market, signal: AbortSignal.timeout(15_000) }
    );
    const ms = Date.now() - startedAt;
    const wrong = questions.filter((question) => {
      const answer = result.answers.find(({ id }) => id === question.id);
      const yes =
        answer?.probability === undefined
          ? answer?.value === true
          : answer.probability >= 0.5;
      return answer === undefined || yes !== expected.get(question.id);
    });
    if (result.answers.length !== questions.length) {
      failures.push(
        `${adapter}: ${String(result.answers.length)} answers to ${String(questions.length)} questions`
      );
    }
    if (wrong.length > 0) {
      failures.push(
        `${adapter}: wrong on ${wrong.map(({ id }) => id).join(", ")}`
      );
    }
    if (result.usage.inputTokens <= 0) {
      failures.push(`${adapter}: no usage reported, so nothing can price it`);
    }
    report.push(
      `${adapter}: ${String(result.answers.length)} answers in ${String(ms)} ms, model ${result.model ?? "unnamed"}`
    );
  } catch (cause) {
    failures.push(
      `${adapter}: ${cause instanceof Error ? cause.name : "failed"}`
    );
  }
}
/* oxlint-enable eslint/no-await-in-loop */

// The budget prints what was spent as the process ends.
process.stdout.write(`${report.join("\n")}\n`);
if (failures.length > 0) {
  process.stdout.write(`FAILED\n${failures.join("\n")}\n`);
  process.exitCode = 1;
}
