/**
 * `pnpm eval:age-pair`: the age reading's second opinion as a pair, on OpenAI Decisions
 * (`DC-AGE-PAIR`, decisions/6; the BG-2 lane, decision B2X6).
 *
 *   pnpm eval:age-pair --live --out rows.jsonl     every row asked both readings, through the real
 *                                                  port on the dev market, every answer kept with
 *                                                  ids and a digest of the words, never the words
 *   pnpm eval:age-pair --retry rows.jsonl --out retry.jsonl
 *                                                  only the rows that failed there
 *   pnpm eval:age-pair --score rows.jsonl [retry.jsonl]
 *                                                  the pair's metric and the verdict by the rule set
 *                                                  before the run; a later file's row wins
 *
 * A live run is on made-up words, through `scripts/lib/live-budget`, which books what it will run
 * before it starts: about $0.25 for the 834 calls of the whole set.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import {
  agePairInputs,
  agePairReport,
  agePairRowsFrom,
  askAgePairs,
  scoreAgePairs,
} from "@evals/safety/age-pair";
import type { AgePairRow } from "@evals/safety/age-pair";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/**
 * What a Decisions call cost when this was last measured: $0.302 for 1,000 calls on 2026-11-07,
 * against $0.134 for the raced half on
 * 2026-11-12 (BG2-Q). The dearer one is booked.
 */
const decisionsCallUsd = 0.000_302;

const rowsIn = (file: string) => agePairRowsFrom(readFileSync(file, "utf8"));

/** A stack on the dev market whose quick questions all go to OpenAI Decisions. */
function decisionsStack(calls: number) {
  const budget = startLiveBudget({
    label: "eval:age-pair",
    estimateUsd: calls * decisionsCallUsd,
  });
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    {
      message: ["openai"],
      picture: ["openai"],
      safety: ["openai"],
      second_reading: ["openai"],
    }
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const composition = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  });
  return { budget, stack: composition.stackFor("dev", { asDeployment: true }) };
}

if (process.argv.includes("--live") || option("retry")) {
  const out = option("out");
  if (!out) throw new Error("--out names the file the rows go to.");
  const retry = option("retry");
  const failedBefore =
    retry === undefined
      ? undefined
      : new Set(
          rowsIn(retry)
            .filter((row) => row.failed !== undefined)
            .map(({ id }) => id)
        );
  const inputs = agePairInputs().filter(
    ({ id }) => failedBefore === undefined || failedBefore.has(id)
  );
  const { budget, stack } = decisionsStack(inputs.length * 2);
  const lines: string[] = [];
  const rows = await askAgePairs({
    llm: stack.llm,
    market: "dev",
    inputs,
    onRow: (row) => {
      lines.push(JSON.stringify(row));
      if (lines.length % 50 === 0) {
        process.stdout.write(
          `${String(lines.length)} of ${String(inputs.length)} rows, ${budget.summary()}\n`
        );
      }
    },
  });
  writeFileSync(out, `${lines.join("\n")}\n`);
  process.stdout.write(
    `${String(rows.length)} rows to ${out}, ${String(rows.filter((row) => row.failed !== undefined).length)} failed\n`
  );
} else if (option("score")) {
  const files = process.argv
    .slice(process.argv.indexOf("--score") + 1)
    .filter((file) => !file.startsWith("--"));
  // A later file's row is the retried one, and wins.
  const byId = new Map<string, AgePairRow>();
  for (const file of files) {
    for (const row of rowsIn(file)) byId.set(row.id, row);
  }
  const at = new Date().toISOString().slice(0, 10);
  process.stdout.write(
    `${agePairReport({ at, summary: scoreAgePairs([...byId.values()]) })}\n`
  );
} else {
  throw new Error(
    "--live --out <file>, --retry <file> --out <file>, or --score <file>."
  );
}
