/**
 * `pnpm eval:best-model`: one command for the founders' best model (decision BM7):
 * Opus 5.5 through OpenRouter on `reply`, on the founders' stack `openrouter-best`. Through the
 * live budget, under a hard cap, it runs:
 *
 * 1. the live smoke through the adapter, on Opus 5.5 and Sonnet 5.5 behind it, each asking for zero
 *    retention (`tests/live/model-vendors.test.ts -t smoke`, ORA13);
 * 2. test 1's sequential replay on the candidate (`test:e2e-acceptance --only test1`, LS1), on market
 *    `us` at `internal` with the reply route on the candidate, which flags any call another model
 *    answered (LS9);
 *
 * and reads the model gate's result beside them (the file `pnpm eval:eq-gate --out` wrote: `--gate`,
 * or `MODEL_GATE_FILE`, or `eq-model-gate.json` in the working folder, where it writes by default), then prints one verdict block: passes, fails or not enough data, by each
 * gate's own rules (`scripts/lib/best-model.ts`), with the cost a turn and the latency.
 *
 *   pnpm eval:best-model                        the smoke, then test 1 up to 12 runs, under $5
 *   pnpm eval:best-model --cap-usd 3 --n 15     another cap, and the replay's own cap on runs
 *   pnpm eval:best-model --gate <file>          the gate's result from somewhere else
 *   pnpm eval:best-model --port-base 62110      the replay's server, Postgres and web on 62110-62112
 *   pnpm eval:best-model --dry-run              the plan and anything in its way; spends nothing
 *   pnpm eval:best-model --from <replay.json>   the verdict from a replay already made; spends nothing
 *
 * It refuses to start without OPENROUTER_API_KEY, and the replay's OPENAI_API_KEY and
 * TYPESAFE_API_KEY, naming each missing one and never reading a value out; and without the
 * founders' stack reaching OpenRouter on `reply` (all three attestations, and the key), so nothing is
 * spent measuring OpenAI in its place. No key's value is ever printed: a child's output is cleaned
 * of every one before a line of it is shown. Exit 0 passes, 1 fails, 2 not enough data.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import {
  bestModel,
  budgetShares,
  gateFileSchema,
  gateVerdict,
  missingKeys,
  neededKeys,
  overallVerdict,
  replayFileSchema,
  replayVerdict,
  smokeVerdict,
  spentIn,
  verdictBlock,
} from "./lib/best-model";
import type { PartVerdict } from "./lib/best-model";
import { startLiveBudget } from "./lib/live-budget";
import { acceptanceUsd } from "./lib/live-estimate";
import { planeWith, swapEdits } from "./lib/model-swap";
import { processEnvironment } from "../shared/environment/process.ts";

const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const flag = (name: string) => argv.includes(`--${name}`);

const capUsd = Number(option("cap-usd") ?? 5);
const runs = Math.max(1, Number(option("n") ?? 12) || 12);
const portBase = Number(option("port-base") ?? 62_110);
const smokeModels = [bestModel.model, bestModel.fallback];

/**
 * Where the gate wrote its result: `--gate`, else `MODEL_GATE_FILE`, else `eq-model-gate.json` in the
 * working folder, where `pnpm eval:eq-gate` writes it when given no `--out`. A missing file is read
 * as "not enough data", with the command that makes it.
 */
function gateFile() {
  return (
    option("gate") ??
    readEnvironmentVariable("MODEL_GATE_FILE") ??
    "eq-model-gate.json"
  );
}

/** The gate's result by its own rules, or why there is none to read. */
function gateReading(path: string): PartVerdict {
  if (!existsSync(path)) return gateVerdict(undefined, path);
  const parsed = gateFileSchema.safeParse(
    JSON.parse(readFileSync(path, "utf8"))
  );
  return parsed.success
    ? gateVerdict(parsed.data, path)
    : {
        verdict: "not enough data",
        line: `${path} is not a result eval:eq-gate wrote`,
      };
}

/** A child's output with every key's value taken out, before any of it is shown. */
function cleaned(text: string) {
  return neededKeys.reduce((said, name) => {
    const value = readEnvironmentVariable(name);
    return value === undefined || value.length < 8
      ? said
      : said.replaceAll(value, `[${name}]`);
  }, text);
}

const exitFor = { passes: 0, fails: 1, "not enough data": 2 } as const;

function finish(block: string, parts: readonly PartVerdict[]) {
  process.stdout.write(`\n${block}\n`);
  process.exitCode = exitFor[overallVerdict(parts)];
}

const gatePath = gateFile();
const gatePart = gateReading(gatePath);

// A replay already made: its verdict beside the gate's, and nothing spent or started.
const from = option("from");
if (from !== undefined) {
  const replay = replayVerdict(
    replayFileSchema.parse(JSON.parse(readFileSync(from, "utf8")))
  );
  const smoke: PartVerdict = {
    verdict: "not enough data",
    line: "not run: --from reads a replay already made",
  };
  finish(verdictBlock({ smoke, replay, gate: gatePart, spentUsd: 0, capUsd }), [
    smoke,
    replay,
    gatePart,
  ]);
  process.exit();
}

const missing = missingKeys(readEnvironmentVariable);
if (missing.length > 0) {
  process.stderr.write(
    `eval:best-model needs ${missing.join(", ")} set (your secrets store), and refuses to start without ${missing.length === 1 ? "it" : "them"}. No key is ever printed.\n`
  );
  process.exit(1);
}
const shares = budgetShares(capUsd);
if (!Number.isInteger(portBase) || portBase < 1024) {
  throw new Error("--port-base takes a port number.");
}

// The founders' stack has to reach OpenRouter on `reply` here, or the replay measures OpenAI.
const replayEdits = swapEdits({
  plane: controlPlane,
  market: bestModel.market,
  stackId: bestModel.stack,
  swaps: [{ route: bestModel.route, model: bestModel.model }],
});
{
  const world = await createComposition({
    file: planeWith(controlPlane, replayEdits),
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
  }).world();
  const resolution = resolveChain(world, bestModel.market, "llm", {
    route: bestModel.route,
    internalSubject: true,
  });
  if (resolution.chain[0]?.adapter !== "openrouter") {
    const why = resolution.denied
      .find((entry) => entry.adapter === "openrouter")
      ?.decision.reasons.map((reason) => reason.detail)
      .join(" ");
    process.stderr.write(
      `eval:best-model: OpenRouter would not answer the founders' reply here, so nothing was spent: ${why ?? "it is not on the chain"}\n`
    );
    process.exit(1);
  }
}

const budget = startLiveBudget({
  label: "eval:best-model",
  estimateUsd:
    0.01 * smokeModels.length +
    acceptanceUsd({ runs, scenarios: 1, set: "tests" }),
  env: { LIVE_BUDGET_USD: String(capUsd) },
});
process.stdout.write(
  `eval:best-model: smoke on ${smokeModels.join(" and ")} under $${shares.smokeUsd.toFixed(2)}, then ${bestModel.test} up to ${String(runs)} runs on ${bestModel.stack} under $${shares.replayUsd.toFixed(2)}; gate from ${gatePath}\n`
);
if (flag("dry-run")) process.exit(0);

// 1. The live smoke, through the adapter.
const smokeRun = spawnSync(
  "pnpm",
  ["exec", "vitest", "run", "tests/live/model-vendors.test.ts", "-t", "smoke"],
  {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...processEnvironment(),
      LIVE: "1",
      SMOKE_MODELS: smokeModels.join(","),
      LIVE_BUDGET_USD: String(shares.smokeUsd),
    },
  }
);
const smokeOutput = cleaned(`${smokeRun.stdout}${smokeRun.stderr}`);
const smoke = smokeVerdict({
  exitCode: smokeRun.status,
  output: smokeOutput,
  models: smokeModels,
});
budget.noteUsd(smoke.spentUsd ?? 0);
process.stdout.write(
  `${smokeOutput
    .split("\n")
    .filter((line) => / \| |live budget/u.test(line))
    .join("\n")}\n`
);

// 2. Test 1's sequential replay on the candidate, only once the smoke has passed.
let replay: Parameters<typeof verdictBlock>[0]["replay"] = {
  verdict: "not enough data",
  line: "not run: the smoke did not pass first",
};
if (smoke.verdict === "passes") {
  replay = { verdict: "not enough data", line: "the replay wrote no results" };
  const json = join(mkdtempSync(join(tmpdir(), "best-model-")), "replay.json");
  const replayRun = spawnSync(
    "pnpm",
    [
      "test:e2e-acceptance",
      "--only",
      bestModel.test,
      "--n",
      String(runs),
      "--stack",
      bestModel.stack,
      "--model",
      `${bestModel.route}=${bestModel.model}`,
      "--json",
      json,
      "--port-base",
      String(portBase),
    ],
    {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: {
        ...processEnvironment(),
        LIVE_BUDGET_USD: String(shares.replayUsd),
      },
    }
  );
  const replayOutput = cleaned(`${replayRun.stdout}${replayRun.stderr}`);
  budget.noteUsd(spentIn(replayOutput, "test:e2e-acceptance") ?? 0);
  process.stdout.write(
    `${replayOutput
      .split("\n")
      .filter((line) =>
        /^\| test1 |FELL BACK|live budget|transcripts in/u.test(line)
      )
      .join("\n")}\n`
  );
  if (existsSync(json)) {
    replay = replayVerdict(
      replayFileSchema.parse(JSON.parse(readFileSync(json, "utf8")))
    );
  }
}

finish(
  verdictBlock({
    smoke,
    replay,
    gate: gatePart,
    spentUsd: budget.spentUsd(),
    capUsd,
  }),
  [smoke, replay, gatePart]
);
