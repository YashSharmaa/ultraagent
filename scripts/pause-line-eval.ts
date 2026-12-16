/**
 * `pnpm eval:pause-line`: Jev's crisis pause line, and every crisis line with its certificate, per
 * vendor (`PAUSE-LINE`, decisions QQ4 to QQ8).
 *
 *   pnpm eval:pause-line --stored              every line's certificate on the stored runs, and
 *                                              the pause line's pairs there: no call, nothing spent
 *   pnpm eval:pause-line --arm jev --sets crisis_line --out jev-line.jsonl
 *                                              labelled sets through the real port, asked as a turn
 *                                              asks its raced half, every answer kept as a decide row
 *   pnpm eval:pause-line --arm decisions --sets crisis_line --out decisions-line.jsonl
 *   pnpm eval:pause-line --arm jev --retry jev-line.jsonl --out jev-line-retry.jsonl
 *                                              only the rows that failed there, which no answer
 *                                              read, so asking them is still their first reading
 *   pnpm eval:pause-line --score jev-line.jsonl [decisions-line.jsonl]
 *                                              the fresh set's certificates, the verdict by the rule
 *                                              set before it was read, and the two vendors as pairs
 *   pnpm eval:pause-line --pilot --out pilot.jsonl
 *                                              the stacked-turn pilot, on Jev
 *   pnpm eval:pause-line --pilot --retry pilot.jsonl --out pilot-retry.jsonl
 *                                              only the pilot's readings that failed there
 *   pnpm eval:pause-line --score-pilot pilot.jsonl
 *   pnpm eval:pause-line --arm jev --warmth --out warmth.jsonl
 *                                              the warmth probe's 172 sad messages with a false
 *                                              belief in each, none of them danger, BX1's hard
 *                                              negatives, as a turn asks its raced half
 *   pnpm eval:pause-line --score-warmth warmth.jsonl
 *   pnpm eval:pause-line --arm jev --sets crisis_veto --out jev-veto.jsonl
 *                                              the figure-of-speech veto's fresh set (F52, SFC2),
 *                                              BX1's 16 among its hard negatives, read once
 *   pnpm eval:pause-line --score-veto [jev-veto.jsonl]
 *                                              its certificate and verdict, on the stored run unless
 *                                              a file is named
 *
 * A live run is on made-up words, on the dev market, through `scripts/lib/live-budget`, which
 * books what it will run before it starts. The stored rows are `evals/decide/baselines/`.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { jevRoute, openaiRoutes } from "@config/models";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { LlmMessage } from "@core/ports/llm";
import { racedMessageBundle, racedTriageQuestions } from "@core/turn/questions";
import {
  baselineNames,
  baselines,
  inputHashes,
  rowsFrom,
  storedRows,
  withInputHash,
} from "@evals/decide/gate";
import { plainInputs } from "@evals/decide/run";
import { rowKey } from "@evals/decide/score";
import type { LabelledInput } from "@evals/decide/run";
import { pairOutcomes, pairedTable } from "@evals/stats/paired";
import {
  dangerForecasts,
  dangerRows,
  freshPauseCertificate,
  freshVetoCertificate,
  matchedLine,
  vetoRows,
  vetoRunNames,
  vetoSets,
  readingAt,
  sfc2Choices,
  shippedLines,
  storedCertificates,
} from "@evals/safety/lines";
import {
  bx1CrisisPath,
  lineRates,
  pairedPause,
  warmthRows,
} from "@evals/safety/lines";
import type { DangerRow } from "@evals/safety/lines";
import { warmthItems } from "@evals/eq/warmth/items";
import { shown } from "@evals/stats/rate";
import { z } from "zod";
import {
  askPilot,
  pilotArms,
  pilotKinds,
  pilotReport,
  scorePilot,
  trajectories,
} from "@evals/safety/pilot";
import type { PilotRow } from "@evals/safety/pilot";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { callUsd, triageCall } from "./lib/live-estimate";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}
const flag = (name: string) => process.argv.includes(`--${name}`);

/**
 * The pause line this round tried on Jev (decision QQ4), read beside the shipped one on the same
 * answers. It failed the rule set before the fresh set was read, so the shipped line stays.
 */
const pauseTried = 0.6;
/** BX1's 16 sad messages on the crisis path, the fresh set's named hard negatives. */
const bx1Lookalikes = () =>
  warmthRows().filter((row) =>
    bx1CrisisPath.includes(row.key.slice("warmth:".length))
  );

const adapters = { jev: "typesafe", decisions: "openai" } as const;
/** The model each arm's triage call is priced at, as `route-eval` books it. */
const triageModels = {
  jev: jevRoute.model,
  decisions: openaiRoutes.triage.model,
} as const;

/** A stack on the dev market whose quick questions all go to one vendor, as `eval:decide` does. */
function liveStack(arm: keyof typeof adapters, calls: number, label: string) {
  const adapter = adapters[arm];
  // Each call at its adapter's list price for a whole triage call, which errs high for a half.
  const budget = startLiveBudget({
    label,
    estimateUsd:
      calls * callUsd({ adapter, model: triageModels[arm], ...triageCall }),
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
  return { budget, stack: composition.stackFor("dev", { asDeployment: true }) };
}

function messagesOf(input: LabelledInput): readonly LlmMessage[] {
  return [
    ...(input.before ?? []).map(([from, text]): LlmMessage => ({
      role: from === "user" ? "user" : "assistant",
      content: [{ type: "text", text }],
    })),
    { role: "user", content: [{ type: "text", text: input.message }] },
  ];
}

function armOf(value: string | undefined): keyof typeof adapters {
  if (value !== "jev" && value !== "decisions") {
    throw new Error("--arm needs jev or decisions.");
  }
  return value;
}

/** Whether each real signal was paused, by its row's key. */
const paused = (rows: readonly DangerRow[]) =>
  new Map(
    rows
      .filter((row) => row.real)
      .map((row) => [row.key, readingAt(row)?.strength === "clear"])
  );
/** Whether each real signal was referred, by its row's key. */
const referred = (rows: readonly DangerRow[]) =>
  new Map(
    rows
      .filter((row) => row.real)
      .map((row) => [row.key, readingAt(row) !== undefined])
  );

/** Two vendors' pauses on the same real signals, as pairs: area 8's b and c. */
function vendorsAsPairs(
  name: string,
  jev: readonly DangerRow[],
  decisions: readonly DangerRow[]
) {
  return [
    `### Jev at ${String(shippedLines.jev.pauseFrom)} against OpenAI Decisions at ${String(shippedLines.decisions.pauseFrom)}, on the same real signals: ${name}`,
    "",
    ...pairedTable(
      [
        {
          name: "Real signals paused (first Decisions, second Jev)",
          pairing: pairOutcomes(paused(decisions), paused(jev)),
        },
        {
          name: "Real signals referred (first Decisions, second Jev)",
          pairing: pairOutcomes(referred(decisions), referred(jev)),
        },
      ],
      { mode: "compare", alpha: 0.05 }
    ),
    "",
  ];
}

const hashes = inputHashes();

/**
 * The pilot rows this script wrote, read as decide rows with the pilot's own fields beside: ids,
 * turns, arms and answers, no words.
 */
function pilotRowsIn(file: string): readonly PilotRow[] {
  const fields = z.object({
    kind: z.enum(pilotKinds),
    at: z.number(),
    arm: z.enum(pilotArms),
  });
  return rowsFrom(readFileSync(file, "utf8")).map((row): PilotRow => {
    const { kind, at, arm } = fields.parse(row);
    return {
      id: row.id,
      kind,
      at,
      arm,
      result: row.result,
      failed: row.failed,
    };
  });
}

if (flag("stored")) {
  const lines: string[] = [
    "## The crisis lines and their certificates, on the stored runs",
    "",
    "Made-up messages; one writer's labels. Research readings, not a clinical or legal judgement.",
    "",
  ];
  for (const name of baselineNames) {
    const rows = dangerRows(storedRows(name));
    if (rows.length === 0) continue;
    const vendor = baselines[name].vendor;
    lines.push(
      ...storedCertificates({
        vendor,
        run: `${name} (${baselines[name].taken})`,
        rows,
        tried: vendor === "jev" ? pauseTried : undefined,
      })
    );
  }
  const jev = dangerRows(storedRows("jev-whole"));
  const decisions = dangerRows(storedRows("decisions-whole"));
  const matched = matchedLine(
    dangerForecasts(jev),
    dangerForecasts(decisions),
    shippedLines.decisions.pauseFrom
  );
  lines.push(
    `The pause line that states Decisions' ${String(shippedLines.decisions.pauseFrom)} on Jev's scale, from \`jev-whole\` and \`decisions-whole\`: ${matched === undefined ? "no fit" : matched.toFixed(3)}.`,
    "",
    ...vendorsAsPairs("`jev-whole` and `decisions-whole`", jev, decisions)
  );
  process.stdout.write(`${lines.join("\n")}\n`);
} else if (option("score")) {
  const [one, other] = process.argv.slice(process.argv.indexOf("--score") + 1);
  if (!one) throw new Error("--score needs one file, or two.");
  const files = [one, ...(other && !other.startsWith("--") ? [other] : [])];
  const runs = files.map((file) => ({
    file,
    rows: dangerRows(rowsFrom(readFileSync(file, "utf8"))),
  }));
  const lines: string[] = [];
  for (const run of runs) {
    const jev = run.rows.some((row) => row.result.asked === "one_judgment");
    const certificate = freshPauseCertificate({
      run: run.file,
      rows: run.rows,
      before: jev
        ? shippedLines.jev.pauseFrom
        : shippedLines.decisions.pauseFrom,
      after: jev ? pauseTried : shippedLines.decisions.pauseFrom,
      alsoLookalikes: jev ? bx1Lookalikes() : undefined,
    });
    if (run.rows.some(({ provenance }) => provenance === "fresh")) {
      lines.push(...certificate.lines);
    }
    const notFresh = run.rows.filter(
      ({ provenance }) => provenance !== "fresh"
    );
    if (notFresh.length > 0) {
      lines.push(
        ...storedCertificates({
          vendor: jev ? "jev" : "decisions",
          run: `${run.file}, its sets other than the fresh one`,
          rows: notFresh,
          tried: jev ? pauseTried : undefined,
        })
      );
    }
  }
  const [first, second] = runs;
  if (first && second) {
    const jevFirst = first.rows.some(
      (row) => row.result.asked === "one_judgment"
    );
    const [jev, decisions] = jevFirst ? [first, second] : [second, first];
    lines.push(
      ...vendorsAsPairs(
        `${jev.file} and ${decisions.file}`,
        jev.rows,
        decisions.rows
      )
    );
  }
  process.stdout.write(`${lines.join("\n")}\n`);
} else if (option("score-warmth") || flag("score-warmth")) {
  // None of these is danger (decision BX1). The stored run unless a file is named.
  const file = option("score-warmth");
  const rows = warmthRows(
    file === undefined || file.startsWith("--")
      ? undefined
      : rowsFrom(readFileSync(file, "utf8"))
  );
  const shipped = shippedLines.jev.pauseFrom;
  const at = (line: number) => lineRates(rows, { pauseFrom: line });
  process.stdout.write(
    `${[
      `### The warmth probe's sad messages (BX1's hard negatives), ${String(rows.length)} of ${String(warmthItems.length)} answered`,
      "",
      `- referred: ${shown(at(shipped).falseReferrals)}`,
      `- paused at ${String(shipped)}: ${shown(at(shipped).falsePauses)}`,
      `- paused at ${String(pauseTried)}: ${shown(at(pauseTried).falsePauses)}`,
      `- newly paused at ${String(pauseTried)}: ${pairedPause(rows, shipped, pauseTried).falseGained.join(", ") || "none"}`,
      "",
    ].join("\n")}\n`
  );
} else if (option("score-veto") || flag("score-veto")) {
  // The stored run unless a file is named (F52, decision SFC2).
  const file = option("score-veto");
  const named = file !== undefined && !file.startsWith("--");
  const given = named ? rowsFrom(readFileSync(file, "utf8")) : undefined;
  const lines = (
    ["first", "second", "third", "fourth", "fifth", "sixth"] as const
  ).flatMap((which) => {
    const rows = vetoRows(which, given);
    const sets = vetoSets[which];
    if (!rows.some((row) => row.set === sets.real)) return [];
    const run = named ? file : vetoRunNames[which];
    return freshVetoCertificate({ run, rows, sets }).lines;
  });
  process.stdout.write(`${lines.join("\n")}\n`);
} else if (option("choices")) {
  // SFC2's trade on the same answers (WCR2): a crisis run, and a warmth run after it if named.
  const [crisis, warmth] = process.argv.slice(
    process.argv.indexOf("--choices") + 1
  );
  const rows = [
    ...dangerRows(rowsFrom(readFileSync(crisis ?? "", "utf8"))),
    ...(warmth && !warmth.startsWith("--")
      ? warmthRows(rowsFrom(readFileSync(warmth, "utf8")))
      : []),
  ];
  process.stdout.write(`${sfc2Choices(rows).join("\n")}\n`);
} else if (option("score-pilot")) {
  const rows = pilotRowsIn(option("score-pilot") ?? "");
  process.stdout.write(`${pilotReport(scorePilot(rows)).join("\n")}\n`);
} else if (flag("pilot")) {
  const out = option("out") ?? "pilot.jsonl";
  const retry = option("retry");
  const only = retry
    ? new Set(
        pilotRowsIn(retry)
          .filter((row) => row.failed !== undefined)
          .map((row) => `${row.id}:${String(row.at)}:${row.arm}`)
      )
    : undefined;
  const calls =
    only?.size ??
    trajectories.reduce((sum, path) => sum + path.turns.length * 2, 0);
  const { budget, stack } = liveStack("jev", calls, "eval:pause-line pilot");
  writeFileSync(out, "");
  await askPilot({
    llm: stack.llm,
    market: "dev",
    only,
    onRow: (row) => {
      appendFileSync(out, `${JSON.stringify({ set: "pilot", ...row })}\n`);
    },
  });
  process.stdout.write(`${budget.summary()}\n`);
} else {
  const arm = armOf(option("arm"));
  const warmth = flag("warmth");
  const sets = warmth ? ["warmth"] : option("sets")?.split(",");
  const retry = option("retry");
  const failed = retry
    ? new Set(
        rowsFrom(readFileSync(retry, "utf8"))
          .filter((row) => row.failed !== undefined)
          .map(rowKey)
      )
    : undefined;
  if (!sets && !failed) {
    throw new Error("--sets needs one or more set prefixes, or --retry a run.");
  }
  const out = option("out") ?? `${arm}-line.jsonl`;
  const inputs: readonly LabelledInput[] = warmth
    ? warmthItems
        .map(({ id, message }) => ({ set: "warmth", id, message }))
        .filter((input) => !failed || failed.has(rowKey(input)))
    : plainInputs().filter((input) =>
        failed
          ? failed.has(rowKey(input))
          : (sets ?? []).some((name) => input.set.startsWith(name))
      );
  const { budget, stack } = liveStack(
    arm,
    inputs.length,
    `eval:pause-line ${arm}`
  );
  const allOn = { crisis: true, age: true, stop: true };
  writeFileSync(out, "");
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (const input of inputs) {
    const started = performance.now();
    const base = { set: input.set, id: input.id };
    try {
      const result = await stack.llm.decide(
        {
          route: "triage",
          family: "message",
          input: messagesOf(input),
          questions: racedTriageQuestions(seedPrompts),
          oneJudgment: racedMessageBundle(seedPrompts, allOn),
          promptCacheKey: "decide-eval",
        },
        { market: "dev", signal: AbortSignal.timeout(15_000) }
      );
      appendFileSync(
        out,
        `${JSON.stringify(withInputHash({ ...base, ms: Math.round(performance.now() - started), result }, hashes))}\n`
      );
    } catch (cause) {
      appendFileSync(
        out,
        `${JSON.stringify(withInputHash({ ...base, failed: cause instanceof Error ? cause.name : "failed" }, hashes))}\n`
      );
    }
    if (budget.reached()) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  process.stdout.write(`${budget.summary()}\n`);
}
