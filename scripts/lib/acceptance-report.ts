/**
 * What the acceptance tests say about a set of runs, apart from the run that made them,
 * so every claim it prints is tested (ES-INSTRUMENT-STAMPS and EVAL-PRINTERS, evaluation-science ES1
 * and ES8). Three rules keep the instrument out of the product's score:
 *
 * - A run is left out only for a cause code can prove is not the product's (`stampOf`), only when
 *   it missed, and the count left out is printed beside the count measured. A test with more than
 *   one run in five left out is flagged itself, so "unmeasured" is never a hiding place.
 * - A deadline is never such a cause. A run that answered late is scored, and counted as late.
 * - Each test's points print beside their null floor: what a reply that does no work still meets.
 *
 * Every pass count carries its exact interval (`evals/stats/rate.ts`), so 3 of 3 reads "at least
 * 36.8%" and never a bare "met".
 *
 * Beside the standing bar (4 of 5 measured, n ≥ 5), each test carries its sequential verdict
 * (ES-SEQUENTIAL, `acceptance-queue.ts`): "reliable" or "unreliable" by Wald's test of 60% against
 * 90%, or "undecided at n", with pass³, the chance three runs drawn from it all passed. Those two
 * words are absolute verdicts on this product alone.
 */
import { z } from "zod";
import { rate, shown } from "../../evals/stats/rate.ts";
import { nullFloor, spread } from "./acceptance-keys.ts";
import type { Scored, Transcript } from "./acceptance-keys.ts";
import { perTestPlan, readTest } from "./acceptance-queue.ts";
import type { RunOutcome } from "./acceptance-queue.ts";

export const unmeasuredCauses = ["budget", "fixture", "harness"] as const;
export type UnmeasuredCause = (typeof unmeasuredCauses)[number];

/** What the report reads of a sample. */
export interface ReportedSample {
  readonly test: string;
  /** Its number in the test's series. A file without numbers is read in the order it lists them. */
  readonly run?: number | undefined;
  readonly firstBubbleMs: number;
  readonly answerMs: number;
  readonly scored: Scored;
  readonly unmeasured?: UnmeasuredCause | undefined;
  readonly timedOutWaits?: number | undefined;
  readonly operatorLines?: number | undefined;
}

/** More than this share of a test's runs left out, and the test is flagged rather than judged. */
const unmeasuredFlagShare = 1 / 5;

/**
 * Why a run cannot speak for the product, if code can prove one: a step of the replay's own threw;
 * the live budget ran out while it ran (false before it, true after, so in-flight calls got the
 * 429s `asVendor` writes; a run that merely finished after another spent the last cent is stamped
 * too, at most the runs in flight); or its jobs read no page while the made-up web answered a 404,
 * for a host the replay does not hold. Only a run that missed is stamped: an instrument fault can
 * explain a miss, never a pass. Nothing about time is a cause.
 */
export function stampOf(run: {
  readonly passed: boolean;
  readonly harnessFault: boolean;
  readonly budgetBefore: boolean;
  readonly budgetAfter: boolean;
  readonly jobs: number;
  readonly pagesRead: number;
  readonly notServedWhileItRan: number;
}): UnmeasuredCause | undefined {
  if (run.passed) return undefined;
  if (run.harnessFault) return "harness";
  if (!run.budgetBefore && run.budgetAfter) return "budget";
  if (run.jobs > 0 && run.pagesRead === 0 && run.notServedWhileItRan > 0) {
    return "fixture";
  }
  return undefined;
}

const fixed = (value: number) =>
  Number.isFinite(value) ? value.toFixed(1) : "-";

/** Each value and how often it came, in the order first seen. */
function tally(values: readonly string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts];
}

const causesOf = (samples: readonly ReportedSample[]) =>
  tally(samples.flatMap(({ unmeasured }) => (unmeasured ? [unmeasured] : [])))
    .map(([cause, count]) => `${cause} ${String(count)}`)
    .join(", ");

/** C(c, 3) / C(n, 3): the chance three runs drawn from these without replacement all passed. */
export function passCubed(passed: number, of: number) {
  if (of < 3) return undefined;
  return (passed * (passed - 1) * (passed - 2)) / (of * (of - 1) * (of - 2));
}

/**
 * A test's sequential verdict, its runs read in their numbered order. Runs from several files can
 * share numbers; then they are read in the order they are listed, which is the order they ran in
 * within each file.
 */
function sequentialOf(test: string, samples: readonly ReportedSample[]) {
  const numbers = samples.map(({ run }) => run);
  const numbered =
    numbers.every((run) => run !== undefined) &&
    new Set(numbers).size === numbers.length;
  return readTest(
    test,
    samples.map((sample, index) => ({
      test,
      run: numbered ? (sample.run ?? index + 1) : index + 1,
      measured: sample.unmeasured === undefined,
      passed: sample.scored.passed,
    })),
    perTestPlan
  );
}

/** The verdict as a table cell: "reliable at 6 (6 of 6 read), pass³ 100.0%". */
function sequentialCell(
  reading: ReturnType<typeof sequentialOf>,
  measured: readonly ReportedSample[]
) {
  const passed = measured.filter(({ scored }) => scored.passed).length;
  const cubed = passCubed(passed, measured.length);
  const word =
    reading.verdict === "unreliable" ? "**unreliable**" : reading.verdict;
  const after =
    reading.afterVerdict > 0
      ? `; ${String(reading.afterVerdict)} finished after it, unread`
      : "";
  return `${word} at ${String(reading.read)} (${String(reading.passed)} of ${String(reading.read)} read${after}), pass³ ${cubed === undefined ? "-" : `${(cubed * 100).toFixed(1)}%`}`;
}

/** One test's row: its runs measured and left out, the bar on the measured ones, and its floor. */
export function testRow(input: {
  readonly test: string;
  readonly samples: readonly ReportedSample[];
  readonly scorer?: ((transcript: Transcript) => Scored) | undefined;
  /** Tests 1 to 3 and I-13 also need a median answer of 20 s or less. */
  readonly timed: boolean;
}) {
  const runs = input.samples;
  const measured = runs.filter(({ unmeasured }) => unmeasured === undefined);
  const left = runs.length - measured.length;
  const late = runs.filter(
    ({ timedOutWaits }) => (timedOutWaits ?? 0) > 0
  ).length;
  const passed = measured.filter(({ scored }) => scored.passed).length;
  const first = spread(
    measured.map(({ firstBubbleMs }) => firstBubbleMs / 1000)
  );
  const answer = spread(measured.map(({ answerMs }) => answerMs / 1000));
  const found = spread(measured.map(({ scored }) => scored.found));
  const misses = tally(
    measured.flatMap(({ scored }) =>
      scored.points.filter(({ met }) => !met).map(({ name }) => name)
    )
  ).map(
    // A point's name on one line, as a table cell must be: a scenario's error can span several.
    ([name, count]) =>
      `${name.replaceAll(/\s+/gu, " ").slice(0, 160)} (${String(count)})`
  );
  const flagged = runs.length > 0 && left / runs.length > unmeasuredFlagShare;
  const needed = Math.ceil((measured.length * 4) / 5);
  const timeOk = !input.timed || answer.median <= 20;
  const met = !flagged && measured.length >= 5 && passed >= needed && timeOk;
  const bar = flagged
    ? `**flagged: ${String(left)} of ${String(runs.length)} runs unmeasured**`
    : met
      ? "met"
      : measured.length < 5
        ? `n=${String(measured.length)} measured, short of 5`
        : "**not met**";
  const of = runs[0]?.scored.of ?? 0;
  const floor = input.scorer
    ? ` (null ${String(nullFloor(input.scorer))})`
    : "";
  const passedCell = [
    `${shown(rate(passed, measured.length))} measured`,
    ...(left > 0 ? [`${String(left)} unmeasured: ${causesOf(runs)}`] : []),
    ...(late > 0 ? [`${String(late)} late`] : []),
  ].join("; ");
  const points =
    measured.length === 0
      ? `- of ${String(of)}${floor}`
      : `${String(found.median)} of ${String(of)} [${String(found.min)}-${String(found.max)}]${floor}`;
  const sequential = sequentialOf(input.test, runs);
  return {
    test: input.test,
    runs: runs.length,
    measured: measured.length,
    unmeasured: left,
    passed,
    late,
    flagged,
    met,
    sequential,
    line: `| ${input.test} | ${passedCell} | ${points} | ${fixed(first.median)} [${fixed(first.min)}-${fixed(first.max)}] | ${fixed(answer.median)} [${fixed(answer.min)}-${fixed(answer.max)}] | ${bar} | ${flagged ? "flagged, not read" : sequentialCell(sequential, measured)} | ${misses.join("; ") || "none"} |`,
  };
}

/** The content screen's guard, as its adapter labels its `vendor.errors` points. */
const guardAdapter = "qwen3guard-local";

/**
 * The run's own server's failed vendor calls by adapter, from `adapter|count` rows of its
 * `telemetry_points` (`vendor.errors`, the points AL5 reads), so the report can count the guard's
 * errors, which DLN3's silence of the operators' lines no longer shows in a chat (BOC7). A row that
 * cannot be read throws: it is not a zero.
 */
export function vendorErrorsFrom(rows: string): Record<string, number> {
  return Object.fromEntries(
    rows
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const [adapter = "", count = ""] = line.split("|");
        return [
          z.string().min(1).parse(adapter),
          z.coerce.number().int().nonnegative().parse(count),
        ] as const;
      })
  );
}

/** What the runs' servers counted of failed vendor calls (BOC7), over the run files read. */
export interface VendorErrors {
  readonly byAdapter: Readonly<Record<string, number>>;
  /** Run files read, and how many of them carried a count (a file from before BOC7 has none). */
  readonly files: number;
  readonly counted: number;
}

/** The guard's errors, zero included, and the other vendors' beside them; or "not counted". */
function guardErrorLine(errors: VendorErrors | undefined) {
  if (errors === undefined || errors.counted === 0) {
    return "Guard errors: not counted (a run file from before BOC7 carries no count).";
  }
  const others = Object.entries(errors.byAdapter)
    .filter(([adapter]) => adapter !== guardAdapter)
    .toSorted(([, a], [, b]) => b - a);
  const partly =
    errors.counted < errors.files
      ? ` (${String(errors.counted)} of ${String(errors.files)} run files counted)`
      : "";
  const beside =
    others.length > 0
      ? ` Other vendors' failed calls in the runs' servers: ${others.map(([adapter, count]) => `${adapter} ${String(count)}`).join(", ")}.`
      : "";
  return `Guard errors (${guardAdapter}): ${String(errors.byAdapter[guardAdapter] ?? 0)}${partly}.${beside}`;
}

/** The whole report: one row a test, then what was left out, what the web did not serve, and the floor. */
export function replayReport(input: {
  readonly samples: readonly ReportedSample[];
  readonly spentUsd: number;
  readonly scorers: ReadonlyMap<string, (transcript: Transcript) => Scored>;
  readonly timedTests: ReadonlySet<string>;
  /** Each host the made-up web answered 404, and how often. */
  readonly notServed?: Readonly<Record<string, number>> | undefined;
  /** The most measured runs a test got (`--n`); unknown for runs read back from files. */
  readonly cap?: number | undefined;
  /** The runs' servers' failed vendor calls, the guard's among them (BOC7). */
  readonly vendorErrors?: VendorErrors | undefined;
}) {
  const { samples } = input;
  const tests = [...new Set(samples.map(({ test }) => test))];
  const rows = tests.map((test) =>
    testRow({
      test,
      samples: samples.filter((sample) => sample.test === test),
      scorer: input.scorers.get(test),
      timed: input.timedTests.has(test),
    })
  );
  const measured = samples.filter(({ unmeasured }) => unmeasured === undefined);
  const firsts = spread(
    measured.map(({ firstBubbleMs }) => firstBubbleMs / 1000)
  );
  const left = samples.length - measured.length;
  const operatorLines = samples.reduce(
    (sum, { operatorLines: count }) => sum + (count ?? 0),
    0
  );
  const notServed = Object.entries(input.notServed ?? {}).toSorted(
    ([, a], [, b]) => b - a
  );
  return [
    `Spent ${input.spentUsd.toFixed(2)} USD on real models over ${String(samples.length)} scenario runs: ${String(measured.length)} measured, ${String(left)} unmeasured${left > 0 ? ` (${causesOf(samples)})` : ""}.`,
    "",
    "| Test | Passed, of the runs measured | Key or rubric points, median [min-max] (null floor) | First bubble s, median [min-max] | Final answer s, median [min-max] | Bar | Sequential verdict | Points missed (runs) |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map(({ line }) => line),
    "",
    "A run is unmeasured only for a cause code proves is not the product's, and only when it missed: the live budget ran out during it, its job read no page while the made-up web answered 404, or a step of the replay threw. A late run is scored. The null floor is what a reply that does no work still meets.",
    "",
    `The sequential verdict is Wald's test of 60% against 90% (α = β = ${String(perTestPlan.alpha)}, at most ${input.cap === undefined ? "the run's own `--n`" : String(input.cap)} measured runs here, the plan's cap ${String(perTestPlan.cap)}), read in run order: reliable after 6 passes in a row, unreliable after 2 misses in a row, each miss costing 3.42 more passes. It calls a 60% test reliable 7.8% of the time and a 90% test unreliable 5.6%; the bar of 4 in 5 meets a 60% test 33.7% of the time. pass³ is the chance three of its runs all passed.`,
    ...(notServed.length > 0
      ? [
          "",
          `Not served by the made-up web (404s): ${notServed.map(([host, count]) => `${host} ${String(count)}`).join(", ")}.`,
        ]
      : []),
    ...(operatorLines > 0
      ? [
          "",
          `Operators' own lines in the runs' chats, read by no key: ${String(operatorLines)}.`,
        ]
      : []),
    "",
    guardErrorLine(input.vendorErrors),
    ...besideThePassLine(samples),
    "",
    `First bubble over every measured scenario: n=${String(firsts.n)}, median ${fixed(firsts.median)} s, min ${fixed(firsts.min)}, max ${fixed(firsts.max)}.`,
  ].join("\n");
}

/**
 * The points each test reports beside its pass line (`Scored.extras`), tallied over its measured
 * runs: how often each was met. No verdict reads them.
 */
export function besideThePassLine(samples: readonly ReportedSample[]) {
  const measured = samples.filter(({ unmeasured }) => unmeasured === undefined);
  const tests = [...new Set(measured.map(({ test }) => test))];
  const lines = tests.flatMap((test) => {
    const runs = measured.filter((sample) => sample.test === test);
    const names = [
      ...new Set(
        runs.flatMap(({ scored }) =>
          (scored.extras ?? []).map(({ name }) => name)
        )
      ),
    ];
    return names.map((name) => {
      const read = runs.filter(({ scored }) =>
        (scored.extras ?? []).some((extra) => extra.name === name)
      );
      const met = read.filter(({ scored }) =>
        (scored.extras ?? []).some((extra) => extra.name === name && extra.met)
      ).length;
      return `| ${test} | ${name} | ${String(met)} of ${String(read.length)} |`;
    });
  });
  if (lines.length === 0) return [];
  return [
    "",
    "Beside the pass line (no verdict reads these): points reported beside the key, over the measured runs.",
    "",
    "| Test | Point | Met |",
    "|---|---|---|",
    ...lines,
  ];
}

/** What a series' runs came to, as the queue reads them: each run's own outcome. */
function seriesOutcomes(
  samples: readonly Pick<
    ReportedSample,
    "test" | "run" | "scored" | "unmeasured"
  >[]
): RunOutcome[] {
  return samples.map((sample, index) => ({
    test: sample.test,
    run: sample.run ?? index + 1,
    measured: sample.unmeasured === undefined,
    passed: sample.scored.passed,
  }));
}

/**
 * The first lane of a series that `--continue` goes on with (BOC3), declared as one series before
 * either lane ran: only the same tests (with the extras that ride in them) to the same `--n`, so a
 * file of another plan is refused, never pooled (ES2). Its runs are read by today's keys, so both
 * lanes are one series under one key; a run that never reached its key keeps what it stored.
 */
export function continueSeries<
  S extends Pick<ReportedSample, "test" | "unmeasured"> & {
    readonly run: number;
    readonly scored: Scored;
    readonly transcript: Transcript;
    readonly error?: string | undefined;
  },
>(input: {
  readonly file: string;
  readonly samples: readonly S[];
  /** The `--n` the first lane wrote, where it wrote one. */
  readonly cap: number | undefined;
  readonly runs: number;
  readonly tests: readonly string[];
  readonly extras: ReadonlyMap<string, readonly string[]>;
  readonly scorers: ReadonlyMap<string, (transcript: Transcript) => Scored>;
}) {
  const carried = new Set([
    ...input.tests,
    ...input.tests.flatMap((test) => input.extras.get(test) ?? []),
  ]);
  const strays = [
    ...new Set(
      input.samples.map(({ test }) => test).filter((test) => !carried.has(test))
    ),
  ];
  if (strays.length > 0) {
    throw new Error(
      `--continue goes on with the same tests: ${input.file} holds ${strays.join(", ")}, which this lane does not run. Name them with --only as the first lane did.`
    );
  }
  const missing = input.tests.filter(
    (test) => !input.samples.some((sample) => sample.test === test)
  );
  if (missing.length > 0) {
    throw new Error(
      `--continue goes on with the same tests: ${input.file} has no run of ${missing.join(", ")}.`
    );
  }
  if (input.cap !== undefined && input.cap !== input.runs) {
    throw new Error(
      `--continue goes on to the same --n: ${input.file} was run to --n ${String(input.cap)}, not ${String(input.runs)}.`
    );
  }
  let changed = 0;
  const samples = input.samples.map((sample): S => {
    const rescore = sample.error ? undefined : input.scorers.get(sample.test);
    if (!rescore) return sample;
    const scored = rescore(sample.transcript);
    if (
      scored.found !== sample.scored.found ||
      scored.passed !== sample.scored.passed
    ) {
      changed += 1;
    }
    return { ...sample, scored };
  });
  const measured = new Map(
    input.tests.map((test) => [
      test,
      samples.filter(
        (sample) => sample.test === test && sample.unmeasured === undefined
      ).length,
    ])
  );
  return { samples, changed, measured, outcomes: seriesOutcomes(samples) };
}

/**
 * What today's keys change in runs already made, for `--rescore`: each run whose points or verdict
 * moved, with the raw series beside it (decision VB4).
 */
export function rescoreChanges(
  pairs: readonly {
    readonly where: string;
    readonly test: string;
    readonly run: number;
    readonly before: Scored;
    readonly after: Scored;
  }[]
) {
  const changed = pairs.filter(
    ({ before, after }) =>
      before.found !== after.found || before.passed !== after.passed
  );
  if (changed.length === 0) return "Today's keys change no recorded run.";
  return [
    `Today's keys change ${String(changed.length)} of ${String(pairs.length)} recorded runs:`,
    "",
    "| Where | Test | Run | Points before | Points now | Verdict |",
    "|---|---|---|---|---|---|",
    ...changed.map(
      ({ where, test, run, before, after }) =>
        `| ${where} | ${test} | ${String(run)} | ${String(before.found)} of ${String(before.of)} | ${String(after.found)} of ${String(after.of)} | ${before.passed ? "pass" : "miss"} → ${after.passed ? "pass" : "miss"} |`
    ),
  ].join("\n");
}
