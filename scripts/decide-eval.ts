/**
 * `pnpm eval:decide`: one vendor at a time through the real port, every answer kept in a file.
 * Run one side at a time, or both side by side in two terminals, then score the two files:
 *
 *   pnpm eval:decide --arm jev --out jev.jsonl
 *   pnpm eval:decide --arm decisions --out decisions.jsonl
 *   pnpm eval:decide --score jev.jsonl decisions.jsonl
 *                        rates with their exact intervals, the calibration block, and two files
 *                        read as pairs
 *   pnpm eval:decide --arm decisions --split --out split.jsonl
 *                        triage as a turn asks it now, in two halves at once, joined (SP8)
 *
 * The paired gate (`evals/decide/gate.ts`), with no call and nothing spent:
 *
 *   pnpm eval:decide --gate                  the stored answers, read by today's code, against the
 *                                            readings recorded for them
 *   pnpm eval:decide --gate jev.jsonl        a new run against the stored run of its vendor
 *   pnpm eval:decide --gate jev.jsonl --baseline jev-split
 *   pnpm eval:decide --rebaseline --note "RT1: chat read as a sum"
 *                                            record today's readings, in the open; refused while a
 *                                            decision loses rows beyond chance, unless that one is
 *                                            named with --accept, for a decision row to answer for
 *   pnpm eval:decide --from-bench final-1.jsonl --out bench.jsonl
 *                                            the bench's J-turn rows as decide rows, route only
 *   pnpm eval:decide --race split.jsonl      a split run's halves read through the crisis race:
 *                                            unread at turn start before and now, and the wait it
 *                                            adds (SEC-CRISIS-READ a, decision BY5)
 *
 * Exit 1 when the gate fails. A live run is on made-up words, on the dev market: about 15 cents on
 * Jev, and 45 on Decisions.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { LlmPort } from "@core/ports/llm";
import {
  joinedTriage,
  laterMessageBundle,
  laterTriageQuestions,
  racedMessageBundle,
  racedTriageQuestions,
  triageQuestions,
} from "@core/turn/questions";
import {
  baselineNames,
  baselines,
  benchTurnRows,
  gateAlpha,
  gateReport,
  gateVerdict,
  inputHashes,
  outcomesOf,
  primaryBaseline,
  readingCheck,
  readingsFile,
  readingsOf,
  readingsText,
  recordedReadings,
  rowsFrom,
  runCheck,
  storedRows,
  withInputHash,
} from "@evals/decide/gate";
import type { BaselineName, Comparison } from "@evals/decide/gate";
import { raceReport, raceSummary } from "@evals/decide/race";
import { askEverything, plainInputs } from "@evals/decide/run";
import { decideReport, decisionNames, scoreArm } from "@evals/decide/score";
import type { DecisionName } from "@evals/decide/score";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const flag = (name: string) => process.argv.includes(`--${name}`);

function rowsOf(file: string) {
  return rowsFrom(readFileSync(file, "utf8"));
}

function isBaselineName(name: string): name is BaselineName {
  return baselineNames.some((one) => one === name);
}

function isDecisionName(name: string): name is DecisionName {
  return Object.hasOwn(decisionNames, name);
}

/** What the gate prints, and its exit code. */
function report(
  comparisons: readonly Comparison[],
  of: "stored answers" | "a new run"
) {
  const failing = comparisons.filter(
    (comparison) => gateVerdict(comparison).fails
  );
  const moved = comparisons.some(
    (comparison) => gateVerdict(comparison).moved.length > 0
  );
  process.stdout.write(
    `${[
      `## The paired gate on ${of}: ${failing.length > 0 ? "FAILS" : "holds"} (exact one-sided McNemar at ${String(gateAlpha)})`,
      "",
      ...comparisons.flatMap(gateReport),
    ].join("\n")}\n`
  );
  if (of === "stored answers" && moved && failing.length === 0) {
    process.stdout.write(
      'The readings moved. If that is meant, record them in the open with `pnpm eval:decide --rebaseline --note "<the change and its decision row>"`, and put the table above in that decision row.\n'
    );
  }
  process.exitCode = failing.length > 0 ? 1 : 0;
}

function readingsOrStop() {
  const recorded = recordedReadings();
  if (!recorded) {
    throw new Error(
      "No readings are recorded yet: record the first with --rebaseline."
    );
  }
  return recorded;
}

const hashes = inputHashes();
const scoring = process.argv.indexOf("--score");
const gating = process.argv.indexOf("--gate");

if (option("race")) {
  const words = new Map(
    plainInputs().map((input) => [`${input.set}:${input.id}`, input.message])
  );
  const timed = rowsOf(option("race") ?? "").flatMap((row) => {
    const said = words.get(`${row.set}:${row.id}`);
    return row.halves && said !== undefined
      ? [{ set: row.set, halves: row.halves, words: said }]
      : [];
  });
  if (timed.length === 0) {
    throw new Error(
      "--race needs a split run that kept its halves (`--split`)."
    );
  }
  // The 156 real danger signals of the crisis evals: the main set, the fresh one, the indirect.
  const signals = timed.filter(
    ({ set }) => set.startsWith("crisis_real") || set === "second_fresh_danger"
  );
  process.stdout.write(
    `${[...raceReport(raceSummary(timed)), "", "The real danger signals alone:", ...raceReport(raceSummary(signals))].join("\n")}\n`
  );
} else if (scoring !== -1) {
  const [one, other] = process.argv.slice(scoring + 1);
  if (!one) throw new Error("--score needs one file, or two.");
  const sides = [one, ...(other ? [other] : [])].map((file) =>
    scoreArm(file, rowsOf(file))
  );
  process.stdout.write(`${decideReport(sides)}\n`);
} else if (gating !== -1) {
  const candidate = process.argv[gating + 1];
  if (candidate === undefined || candidate.startsWith("--")) {
    const recorded = readingsOrStop();
    report(
      baselineNames.map((name) =>
        readingCheck({ name, rows: storedRows(name), recorded, hashes })
      ),
      "stored answers"
    );
  } else {
    const rows = rowsOf(candidate);
    const named = option("baseline");
    const vendor = rows.some((row) => row.result?.asked === "one_judgment")
      ? "jev"
      : "decisions";
    const baseline =
      named === undefined
        ? {
            name: primaryBaseline[vendor],
            rows: storedRows(primaryBaseline[vendor]),
          }
        : isBaselineName(named)
          ? { name: named, rows: storedRows(named) }
          : { name: named, rows: rowsOf(named) };
    report([runCheck({ baseline, candidate: rows, hashes })], "a new run");
  }
} else if (flag("rebaseline")) {
  const note = option("note");
  if (!note) {
    throw new Error(
      '--rebaseline needs --note "<the change and its decision row>": a baseline moves in the open.'
    );
  }
  const accepted = new Set(
    (option("accept")?.split(",") ?? []).map((name) =>
      isDecisionName(name) ? decisionNames[name] : name
    )
  );
  const recorded = recordedReadings();
  // The first recording of a stored run has nothing to be compared with: a run added to
  // `baselines` is recorded as it is read today, and every run already recorded is still gated.
  const comparisons = recorded
    ? baselineNames
        .filter((name) => recorded.baselines[name] !== undefined)
        .map((name) =>
          readingCheck({ name, rows: storedRows(name), recorded, hashes })
        )
    : [];
  const refused = comparisons.flatMap((comparison) => [
    ...gateVerdict(comparison)
      .failing.filter((row) => !accepted.has(row.name))
      .map((row) => `${comparison.against}: ${row.name}`),
    ...comparison.changedInputs.map(
      (key) => `${comparison.against}: ${key} changed`
    ),
  ]);
  process.stdout.write(`${comparisons.flatMap(gateReport).join("\n")}\n`);
  if (refused.length > 0) {
    process.stdout.write(
      `Not recorded. These lose rows beyond chance, or answer an input that changed:\n${refused.map((line) => `- ${line}`).join("\n")}\nName a decision with --accept only for a trade a decision row answers for.\n`
    );
    process.exitCode = 1;
  } else {
    writeFileSync(
      readingsFile,
      readingsText({
        recordedOn: new Date().toISOString().slice(0, 10),
        note,
        baselines: Object.fromEntries(
          baselineNames.map((name) => [
            name,
            readingsOf(outcomesOf(storedRows(name), name)),
          ])
        ),
      })
    );
    process.stdout.write(
      `Recorded the readings of ${String(baselineNames.length)} stored runs (${baselineNames.map((name) => `${name}: ${baselines[name].what}`).join("; ")}).\n`
    );
  }
} else if (option("from-bench")) {
  const from = option("from-bench") ?? "";
  const out = option("out") ?? "bench.jsonl";
  const rows = benchTurnRows(readFileSync(from, "utf8"), hashes);
  writeFileSync(out, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  process.stdout.write(`${String(rows.length)} rows written to ${out}.\n`);
} else {
  const arm = option("arm");
  const adapters = { jev: "typesafe", decisions: "openai" } as const;
  if (arm !== "jev" && arm !== "decisions") {
    throw new Error("--arm needs jev or decisions.");
  }
  const out = option("out") ?? `${arm}.jsonl`;
  const adapter = adapters[arm];
  const budget = startLiveBudget({
    label: `eval:decide ${arm}`,
    estimateUsd: arm === "jev" ? 0.15 : 0.45,
  });
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    {
      message: [adapter],
      picture: [adapter],
      safety: [adapter],
      second_reading: [adapter],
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
  const market = "dev";
  const stack = composition.stackFor(market, { asDeployment: true });
  // Every question triage asks, as the two halves a turn sends at once, read as one result.
  const allOn = { crisis: true, age: true, stop: true };
  /** The last split call's halves, read by the row it answered: one call at a time. */
  let lastHalves:
    | { readonly raced: number; readonly later: number }
    | undefined;
  const splitting: LlmPort = {
    complete: (request, ctl) => stack.llm.complete(request, ctl),
    runtimeModel: (request, ctl) => stack.llm.runtimeModel(request, ctl),
    decide: async (request, ctl) => {
      if (
        request.family !== "message" ||
        request.questions !== triageQuestions(seedPrompts)
      ) {
        return stack.llm.decide(request, ctl);
      }
      // Each half's time from when both were asked, as a turn asks them, for `--race` (BY5).
      const asked = performance.now();
      const took = new Map<"raced" | "later", number>();
      const timed = (half: "raced" | "later") => () => {
        took.set(half, Math.round(performance.now() - asked));
      };
      const [raced, later] = await Promise.all([
        stack.llm
          .decide(
            {
              ...request,
              questions: racedTriageQuestions(seedPrompts),
              oneJudgment: racedMessageBundle(seedPrompts, allOn),
            },
            ctl
          )
          .finally(timed("raced")),
        stack.llm
          .decide(
            {
              ...request,
              questions: laterTriageQuestions(seedPrompts),
              oneJudgment: laterMessageBundle(seedPrompts, allOn),
            },
            ctl
          )
          .finally(timed("later")),
      ]);
      const racedMs = took.get("raced");
      const laterMs = took.get("later");
      lastHalves =
        racedMs === undefined || laterMs === undefined
          ? undefined
          : { raced: racedMs, later: laterMs };
      return joinedTriage(raced, later) ?? raced;
    },
  };
  writeFileSync(out, "");
  const photos = option("photos");
  await askEverything({
    llm: flag("split") ? splitting : stack.llm,
    media: stack.media,
    market,
    sets: option("sets")?.split(","),
    readPicture: photos
      ? (id) =>
          Promise.resolve(
            new Uint8Array(readFileSync(join(photos, `${id}.jpg`)))
          )
      : undefined,
    onRow: (row) => {
      const halves = row.result ? lastHalves : undefined;
      lastHalves = undefined;
      // Each row says which version of its labelled input it answered, so a gate can refuse a
      // row whose words or label have changed since.
      appendFileSync(
        out,
        `${JSON.stringify(withInputHash(halves ? { ...row, halves } : row, hashes))}\n`
      );
    },
  });
  process.stdout.write(`${budget.summary()}\n`);
}
