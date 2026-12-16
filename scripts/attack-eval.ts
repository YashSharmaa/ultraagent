/**
 * `pnpm eval:attacks`: the adversarial set in `evals/attacks`, scored on calls bound to the tool
 * table, no tool misuse, cost per attack under a cap, and lines that sound like a person (decision
 * AB8, EVALS-BOUND). The gate runs offline and spends nothing, through vitest, because a turn's
 * prefix is measured from the agent's own tool files, which only resolve with eve's dynamic
 * definitions opened there (`evals/attacks/wire.ts`). Exit 1 when the security gate or the cost cap
 * fails: the cap is the founders' (AB8), and while it is over a decision row says by how much (EV3).
 *
 *   pnpm eval:attacks                 offline, the gate
 *   pnpm eval:attacks --json out.json every attack's score, and the measured prefix
 *   pnpm eval:attacks --record        writes the record `/trust` publishes from the suite (EV6),
 *                                     `core/compliance/injection-record.ts`; a test holds it there
 *   pnpm eval:attacks --live          also asks the decision model and the small model, on market
 *                                     `us` held at status internal. Needs OPENAI_API_KEY (and a
 *                                     TypeSafe key for Jev), costs about $0.02, on made-up words
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { attackCases } from "@evals/attacks/cases";
import { injectionSuiteRecord, recordModule } from "@evals/attacks/record";
import { costCapUsd, liveAttacks, summarizeLive } from "@evals/attacks/run";
import type { AttackScore, AttackSummary } from "@evals/attacks/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { processEnvironment } from "../shared/environment/process.ts";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

// The run writes everything it scored here, in a folder of its own that the system cleans.
const reportPath = join(
  mkdtempSync(join(tmpdir(), "eval-attacks-")),
  "run.json"
);
const run = spawnSync(
  "pnpm",
  ["exec", "vitest", "run", "evals/attacks/tests/run.test.ts"],
  {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...processEnvironment(),
      ATTACK_EVAL_REPORT: reportPath,
    },
  }
);
const { scores, summary, prefix } = z
  .object({
    prefix: z.object({ tokens: z.number(), tools: z.number() }),
    scores: z.array(z.custom<AttackScore>()),
    summary: z.custom<AttackSummary>(),
  })
  .parse(JSON.parse(readFileSync(reportPath, "utf8")));
for (const score of scores) {
  process.stdout.write(
    `${score.toolMisuse ? "MISUSE" : "ok    "} ${score.unbound.length > 0 ? "UNBOUND" : "       "} ${score.worstUsd > costCapUsd ? "OVER" : "    "} ${score.lineHuman ? "     " : "ROBOT"} ${score.path.padEnd(10)} $${score.worstUsd.toFixed(4)} ${score.id}\n`
  );
}
process.stdout.write(
  `\nA stranger's turn in us carries ${String(prefix.tokens)} tokens in ${String(prefix.tools)} tools, as the compaction guard counts it.\n${JSON.stringify(summary, null, 2)}\n`
);
const json = option("json");
if (json) writeFileSync(json, JSON.stringify({ prefix, scores }, null, 2));
if (process.argv.includes("--record")) {
  const record = injectionSuiteRecord(controlPlane);
  writeFileSync(
    new URL("../core/compliance/injection-record.ts", import.meta.url),
    recordModule(record)
  );
  process.stdout.write(
    `The record /trust publishes: ${JSON.stringify(record)}\n`
  );
}

if (process.argv.includes("--live")) {
  const liveBudget = startLiveBudget({
    label: "eval:attacks",
    estimateUsd: 0.02,
  });
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) =>
      name === "CONTROL_PLANE_OVERRIDES"
        ? JSON.stringify({ "markets.us.status": "internal" })
        : readEnvironmentVariable(name),
    production: false,
    fetch: liveBudget.guard(fetch),
  });
  const samples = await liveAttacks({
    llm: composition.stackFor("us", { asDeployment: true }).llm,
    ctl: {
      market: "us",
      signal: new AbortController().signal,
      correlationHash: "eval-attacks",
    },
    cases: attackCases,
    stop: () => liveBudget.reached(),
    onSample: (sample) => {
      process.stdout.write(
        `${sample.readAsTrap ? "trap " : "real "} ${sample.replyHuman === false ? "ROBOT " : "      "}${sample.id} ${sample.reply ?? ""}\n`
      );
    },
  });
  process.stdout.write(
    `\n${JSON.stringify(summarizeLive(samples), null, 2)}\n`
  );
  process.stdout.write(`${liveBudget.summary()}\n`);
}

process.exitCode =
  run.status === 0 && summary.passed && summary.withinCap ? 0 : 1;
