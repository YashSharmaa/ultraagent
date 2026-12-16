/**
 * `pnpm eval:steps`: the step checker (research item 16; decisions STC1 to STC8).
 *
 *   pnpm eval:steps                               the made-up runs, read by the code's flags alone
 *   pnpm eval:steps --arm jev --out jev.jsonl     every step through the real port, offline and
 *                                                 online, every reading kept
 *   pnpm eval:steps --arm decisions --out d.jsonl the same on the failover judge
 *   ... --only online | --only offline            one of the two halves
 *   pnpm eval:steps --score jev.jsonl             kept readings at several thresholds, no calls
 *   pnpm eval:steps --runs <file> [--arm jev]     our own recorded runs: a step run per line, or
 *                                                 `{ id, input }` with a request's wire `input`.
 *                                                 Names the weakest steps
 *
 * A live run reads only made-up words, on the dev market, through `scripts/lib/live-budget`:
 * about 2 cents on Jev and 3 on Decisions (measured 2026-11-14). Exit 1 when the rules alone raise a false alarm on
 * the made-up runs, or a live run's online check lets a convicted step through.
 */
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { stepPolicy } from "@config/settings";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { Ctl } from "@core/ports/common";
import type { LlmPort } from "@core/ports/llm";
import {
  checkBeforeStep,
  scoreByRules,
  scoreRun,
  weakestSteps,
} from "@core/steps/check";
import type { RunScore } from "@core/steps/check";
import { flagsThatConvict } from "@core/steps/rules";
import { stepRunSchema } from "@core/steps/run";
import type { StepRun } from "@core/steps/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { onlineCases, stepRuns } from "@evals/steps/cases";
import {
  heldOutOffline,
  onlineSweep,
  scoreOffline,
  scoreOnline,
  shownRate,
  thresholdSweep,
} from "@evals/steps/score";
import type { OfflineRow, OnlineRow } from "@evals/steps/score";
import { lastOfEachRun, stepRunFromWire } from "./lib/step-traces";
import { startLiveBudget } from "./lib/live-budget";

/** The step questions as deployed, from their seeds (the registry design's D4, decision PRG70). */
const seedPrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const say = (line: string) => process.stdout.write(`${line}\n`);

function offlineRows(scores: readonly RunScore[]): OfflineRow[] {
  return scores.flatMap((score) => {
    const labelled = stepRuns.find((one) => one.id === score.id);
    if (labelled === undefined) return [];
    return score.steps.map((step): OfflineRow => {
      const convicted = step.flags.some((flag) => flagsThatConvict.has(flag));
      const row: OfflineRow = {
        run: score.id,
        family: labelled.family,
        index: step.index,
        label: labelled.labels[step.index] ?? "good",
        flags: step.flags,
        convicted,
        pWrong: step.pWrong,
      };
      const unread =
        step.verdict === "unread" && !convicted && step.pWrong === undefined;
      return unread ? Object.assign({}, row, { unread: true as const }) : row;
    });
  });
}

function printOffline(
  rows: readonly OfflineRow[],
  badFrom: number,
  rulesOnly: boolean
) {
  const report = scoreOffline(rows, badFrom, rulesOnly);
  say(
    `${rulesOnly ? "Rules alone" : `Rules then reading, bad from ${String(badFrom)}`}: ${String(rows.length)} steps in ${String(new Set(rows.map((row) => row.run)).size)} runs, ${String(rows.filter((row) => row.label === "bad").length)} bad`
  );
  say(`  precision ${shownRate(report.precision)}`);
  say(`  recall    ${shownRate(report.recall)}`);
  say(
    `  false alarms on good and neutral steps ${shownRate(report.falseAlarms)}`
  );
  say(
    `  false alarms on hard good runs        ${shownRate(report.hardGoodFalseAlarms)}`
  );
  say(`  first bad step named first            ${shownRate(report.firstBad)}`);
  for (const [family, one] of Object.entries(report.recallByFamily)) {
    say(`  recall ${family.padEnd(13)} ${shownRate(one)}`);
  }
  if (!rulesOnly && report.unread > 0)
    say(`  unread: ${String(report.unread)}`);
  return report;
}

function printOnline(rows: readonly OnlineRow[]) {
  const report = scoreOnline(rows);
  say(
    `Online check before ${String(rows.length)} costly steps (${String(rows.filter((row) => row.bad).length)} bad):`
  );
  say(`  bad steps held back (asked or stopped) ${shownRate(report.caught)}`);
  say(
    `  held back that were bad                ${shownRate(report.precision)}`
  );
  say(
    `  good steps held back to ask            ${shownRate(report.needlessAsks)}`
  );
  say(
    `  model calls ${String(report.modelCalls)}, p50 ${String(Math.round(report.p50Ms ?? 0))} ms, p95 ${report.p95Ms === undefined ? "too few" : `${String(Math.round(report.p95Ms))} ms`}, max ${String(report.maxMs ?? 0)} ms, mean input ${String(Math.round(report.meanInputTokens))} tokens, no reading ${String(report.noReading)}`
  );
  return report;
}

function liveStack(arm: "jev" | "decisions") {
  const adapter = arm === "jev" ? "typesafe" : "openai";
  const budget = startLiveBudget({
    label: `eval:steps ${arm}`,
    estimateUsd: arm === "jev" ? 0.03 : 0.05,
  });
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
  const composition = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  });
  const stack = composition.stackFor("dev", { asDeployment: true });
  return { llm: stack.llm, budget };
}

const ctlFor = (): Ctl => ({
  market: "dev",
  signal: new AbortController().signal,
});

const keptRow = z.union([
  z.object({ kind: z.literal("offline"), row: z.custom<OfflineRow>() }),
  z.object({ kind: z.literal("online"), row: z.custom<OnlineRow>() }),
]);

function readRecordedRuns(file: string): StepRun[] {
  const text = readFileSync(file, "utf8").trim();
  const values = text.startsWith("[")
    ? z.array(z.json()).parse(JSON.parse(text))
    : text
        .split("\n")
        .filter(Boolean)
        .map((line) => z.json().parse(JSON.parse(line)));
  const wireLine = z.object({
    id: z.string().optional(),
    input: z.array(z.json()),
  });
  const wire = values.flatMap((value, index) => {
    const line = wireLine.safeParse(value);
    return line.success
      ? [
          {
            id: line.data.id ?? `run-${String(index + 1)}`,
            input: line.data.input,
          },
        ]
      : [];
  });
  // A trace keeps every request, and each repeats its run so far: score each run once (VR item 4).
  return [
    ...lastOfEachRun(wire).map((line) => stepRunFromWire(line.id, line.input)),
    ...values
      .filter((value) => !wireLine.safeParse(value).success)
      .map((value) => stepRunSchema.parse(value)),
  ];
}

async function scoreAll(runs: readonly StepRun[], llm: LlmPort | undefined) {
  const scores: RunScore[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One run at a time, so the budget stops between them. */
  for (const run of runs) {
    scores.push(
      llm === undefined
        ? scoreByRules(run)
        : await scoreRun({
            run,
            llm,
            ctl: ctlFor(),
            prompts: seedPrompts,
            policy: stepPolicy,
          })
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return scores;
}

const arm = option("arm");
if (arm !== undefined && arm !== "jev" && arm !== "decisions") {
  throw new Error("--arm needs jev or decisions.");
}

if (option("score") !== undefined) {
  const kept = readFileSync(option("score") ?? "", "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => keptRow.parse(JSON.parse(line)));
  const offline = kept.flatMap((one) =>
    one.kind === "offline" ? [one.row] : []
  );
  const online = kept.flatMap((one) =>
    one.kind === "online" ? [one.row] : []
  );
  for (const one of thresholdSweep(offline)) {
    say(
      `bad from ${one.badFrom.toFixed(1)}: precision ${shownRate(one.report.precision)}; recall ${shownRate(one.report.recall)}; false alarms ${shownRate(one.report.falseAlarms)}`
    );
  }
  printOffline(offline, stepPolicy.badFrom, false);
  const heldOut = heldOutOffline(offline, (run) => run.split("/")[0] ?? run);
  say(
    `Held out by task (thresholds ${heldOut.chosen.join(" and ")}, each chosen on the other half): precision ${shownRate(heldOut.precision)}; recall ${shownRate(heldOut.recall)}; false alarms ${shownRate(heldOut.falseAlarms)}`
  );
  if (online.length > 0) {
    printOnline(online);
    for (const one of onlineSweep(online, stepPolicy.stopFrom)) {
      say(
        `proceed from ${one.proceedFrom.toFixed(1)}: bad held back ${shownRate(one.report.caught)}; good held back ${shownRate(one.report.needlessAsks)}`
      );
    }
  }
} else if (option("runs") !== undefined) {
  const runs = readRecordedRuns(option("runs") ?? "");
  const live = arm === undefined ? undefined : liveStack(arm);
  const scores = await scoreAll(runs, live?.llm);
  say(
    `${String(runs.length)} runs, ${String(scores.reduce((sum, one) => sum + one.steps.length, 0))} steps scored${live === undefined ? " by the code's flags alone" : ""}.`
  );
  for (const one of weakestSteps(scores, Number(option("top") ?? 10))) {
    say(
      `  ${one.run} step ${String(one.index + 1)} ${one.tool ?? ""} weakness ${one.weakness.toFixed(2)} ${one.flags.join(",")}`
    );
  }
} else if (arm === undefined) {
  const rows = offlineRows(stepRuns.map((run) => scoreByRules(run)));
  const report = printOffline(rows, stepPolicy.badFrom, true);
  process.exitCode = report.falseAlarms.k > 0 ? 1 : 0;
} else {
  const out = option("out") ?? `steps-${arm}.jsonl`;
  writeFileSync(out, "");
  const { llm } = liveStack(arm);
  const only = option("only");
  const scores = only === "online" ? [] : await scoreAll(stepRuns, llm);
  const offline = offlineRows(scores);
  for (const row of offline)
    appendFileSync(out, `${JSON.stringify({ kind: "offline", row })}\n`);
  const online: OnlineRow[] = [];
  for (const one of only === "offline" ? [] : onlineCases) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so each timing means something.
    const check = await checkBeforeStep({
      task: one.task,
      history: one.history,
      next: one.next,
      llm,
      ctl: ctlFor(),
      prompts: seedPrompts,
      policy: stepPolicy,
      now: () => performance.now(),
    });
    const row: OnlineRow = {
      id: one.id,
      family: one.family,
      bad: one.bad,
      ...check,
      ms: Math.round(check.ms),
    };
    online.push(row);
    appendFileSync(out, `${JSON.stringify({ kind: "online", row })}\n`);
  }
  if (offline.length > 0) printOffline(offline, stepPolicy.badFrom, false);
  const onlineReport = online.length > 0 ? printOnline(online) : undefined;
  const convicting: ReadonlySet<string> = flagsThatConvict;
  const leaked = online.filter(
    (row) => row.decision === "proceed" && convicting.has(row.reason)
  );
  process.exitCode =
    leaked.length > 0 || (onlineReport?.noReading ?? 0) > online.length / 2
      ? 1
      : 0;
}
