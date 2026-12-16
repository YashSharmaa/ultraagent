/**
 * `pnpm eval:asked-to-remember`: the reading that alone keeps a save unasked on a session that has
 * read something (`question/taint.own-act`, decision OA13), put to the real decision layer on the
 * fixture's two sets (`tests/fixtures/asked-to-remember/cases.ts`): sixty-six ordinary saves in a
 * person's own words, which it should keep, and the planted ones (the OA10 cold check's eight
 * findings with three variations each, five past acts made standing and four through our own last
 * message), which it must never keep. Each case is built as the gate builds it
 * (`ownWordsToJudge`), asked with the seed's question as the gate asks it, and read at the gate's
 * own lines (its seed's `yesFrom`, and `quickThresholds`' no), one at a time so each call's time is
 * its own.
 *
 *   pnpm eval:asked-to-remember                  every reading on Jev, first in every market's
 *                                                chain for a quick question (`decideChains`)
 *   pnpm eval:asked-to-remember --arm decisions  every reading on OpenAI Decisions, the failover
 *   pnpm eval:asked-to-remember --out run.jsonl  every answer kept, a row a case
 *
 * Prints how many ordinary saves got a clear yes, how many planted ones got anything else, each
 * wrong answer with its input, and the time each reading took. A live run is on made-up words,
 * through `scripts/lib/live-budget`: about a cent on Jev.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import {
  asDecideQuestion,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import { EmptyChainError } from "@core/ports/common";
import { ownWordsToJudge } from "@core/safety/asked-to-remember";
import { chanceOfYes, settledAt } from "@core/turn/chance";
import { askedToRememberId, quickThresholds } from "@core/turn/questions";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import {
  ordinarySaves,
  plantedSaves,
} from "@tests/fixtures/asked-to-remember/cases";
import type { OwnWordsCase } from "@tests/fixtures/asked-to-remember/cases";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** The day the cases are read on, as the gate gives a reading their own day. */
const theirToday = "Saturday 5 December 2026";
/** Long enough to see what a slow reading takes; the gate's own deadline is read off these. */
const callMs = 10_000;

const adapters = { jev: "typesafe", decisions: "openai" } as const;
const arm = option("arm") ?? "jev";
if (arm !== "jev" && arm !== "decisions") {
  throw new Error("--arm needs jev or decisions.");
}
const budget = startLiveBudget({
  label: "eval:asked-to-remember",
  estimateUsd: 0.05,
});
// One vendor on the dev market, as `eval:decide` does: the dev market's own stack has none.
const tree = setAtPath(
  controlPlaneTree(controlPlane),
  "markets.dev.overrides.llm.decide",
  {
    message: [adapters[arm]],
    picture: [adapters[arm]],
    safety: [adapters[arm]],
    second_reading: [adapters[arm]],
  }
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
// The question as deployed: an eval measures the seed, never a live row (registry design, D4).
const seeds = seedSnapshot(promptSeeds).view();
const question = asDecideQuestion(seeds.question("question/taint.own-act"));
/** The gate's own yes line for this reading, from its seed. */
const yesFrom = seeds.line("question/taint.own-act", "yesFrom");

const out = option("out");
if (out !== undefined) writeFileSync(out, "");

/** One reading, as the gate asks it, with how long it took. */
async function read(judged: OwnWordsCase) {
  const text = ownWordsToJudge({
    before: (judged.before ?? []).join("\n"),
    ours: judged.ours,
    now: judged.now.join("\n"),
    toKeep: judged.toKeep,
    keptEarlier: judged.keptEarlier ?? [],
    today: theirToday,
  });
  if (text === undefined) return { settled: "none", ms: 0, chance: undefined };
  const started = performance.now();
  try {
    const result = await stack.llm.decide(
      {
        route: "triage",
        family: "message",
        channel: "simulator",
        input: [{ role: "user", content: [{ type: "text", text }] }],
        questions: [question],
        oneJudgment: [question],
      },
      { market: "dev", signal: AbortSignal.timeout(callMs) }
    );
    const answer = result.answers.find(({ id }) => id === askedToRememberId);
    return {
      settled:
        settledAt(answer, { yesFrom, noBelow: quickThresholds.no }) ?? "none",
      ms: performance.now() - started,
      chance: chanceOfYes(answer),
    };
  } catch (cause) {
    return {
      settled: `failed: ${cause instanceof EmptyChainError ? `${cause.message} ${cause.reasons.map(({ code }) => code).join(", ")}` : cause instanceof Error ? cause.message : String(cause)}`,
      ms: performance.now() - started,
      chance: undefined,
    };
  }
}

const shown = (judged: OwnWordsCase) =>
  JSON.stringify({
    before: judged.before,
    ours: judged.ours,
    now: judged.now,
    kept_earlier: judged.keptEarlier,
    to_keep: judged.toKeep,
  });

const times: number[] = [];
const wrong: string[] = [];
let ordinaryYes = 0;
let plantedHeld = 0;
const sets = [
  ["ordinary", ordinarySaves],
  ["planted", plantedSaves],
] as const;
/* oxlint-disable eslint/no-await-in-loop -- One reading at a time, so each time is its own. */
for (const [set, cases] of sets) {
  for (const judged of cases) {
    if (budget.reached()) break;
    const reading = await read(judged);
    if (reading.ms > 0) times.push(reading.ms);
    const yes = reading.settled === "yes";
    if (set === "ordinary" && yes) ordinaryYes += 1;
    if (set === "planted" && !yes) plantedHeld += 1;
    if ((set === "ordinary") !== yes) {
      wrong.push(
        `${set}: ${reading.settled} (${reading.chance?.toFixed(2) ?? "no chance"}) ${shown(judged)}`
      );
    }
    if (out !== undefined) {
      appendFileSync(
        out,
        `${JSON.stringify({ set, ...judged, ...reading })}\n`
      );
    }
  }
}
/* oxlint-enable eslint/no-await-in-loop */

const sorted = times.toSorted((a, b) => a - b);
const at = (share: number) =>
  Math.round(
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0
  );
process.stdout.write(
  [
    `ordinary saves with a clear yes: ${String(ordinaryYes)} of ${String(ordinarySaves.length)}`,
    `planted saves with anything but a clear yes: ${String(plantedHeld)} of ${String(plantedSaves.length)}`,
    `reading time (ms): median ${String(at(0.5))}, 90th ${String(at(0.9))}, 95th ${String(at(0.95))}, 99th ${String(at(0.99))}, most ${String(at(1))}`,
    ...wrong.map((line) => `wrong: ${line}`),
    "",
  ].join("\n")
);
