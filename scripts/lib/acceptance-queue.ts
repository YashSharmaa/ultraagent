/**
 * The replay's queue, interleaved and sequential (ES-SEQUENTIAL; evaluation-science ES2, as its
 * review amends it). Three rules, fixed in code before any run, so a rule is never chosen after
 * looking:
 *
 * - **Interleaved.** Run r of every chosen test goes out before run r + 1 of any test, so a shock
 *   that spoils every run in flight (a vendor's slow half hour, an alert re-asking a question)
 *   lands on runs of different tests, not on all of one test's. The old queue listed a test's runs
 *   together, and 5 workers took them at once.
 * - **Sequential.** Each test is read by Wald's test of 60% against 90% (α = β = 0.1), capped at
 *   15 measured runs (`perTestPlan`): "reliable" after 6 passes in a row, "unreliable" after 2
 *   misses in a row, each miss costing 3.42 more passes. A decided test leaves the queue. Runs are
 *   read in the order they were numbered, never the order they finished, so a run that came back
 *   early cannot decide a test before the runs numbered ahead of it.
 * - **Only measured runs count** (ES-INSTRUMENT-STAMPS): a run stamped unmeasured moves nothing,
 *   and a test may take at most a fifth more runs than its cap for them, since past that the
 *   report flags it rather than judging it.
 *
 * Extras ride inside a parent's run (test 9 in test 2, deletion in test 7), so a parent stays in
 * the queue while any of its extras is undecided: the extra cannot stop early just because its
 * parent did. Numbers and verdicts only; nothing here reads a word of a run.
 */
import { sprtRead } from "../../evals/stats/sprt.ts";
import type { SprtPlan, SprtReading } from "../../evals/stats/sprt.ts";

/** Wald's test per test: 60% against 90%, α = β = 0.1, at most 15 measured runs (ES2 (b)). */
export const perTestPlan: SprtPlan = {
  p0: 0.6,
  p1: 0.9,
  alpha: 0.1,
  beta: 0.1,
  cap: 15,
};

/** What one run of a test came to, as the queue reads it. */
export interface RunOutcome {
  readonly test: string;
  readonly run: number;
  /** False when a cause code can prove was the instrument's stamped it (`stampOf`). */
  readonly measured: boolean;
  readonly passed: boolean;
}

/** "reliable" and "unreliable" are the plan's two ends; the rest is undecided, with its n. */
type SequentialVerdict = "reliable" | "unreliable" | "undecided";

interface TestReading {
  readonly test: string;
  readonly verdict: SequentialVerdict;
  /** Measured runs the verdict read, in run order, up to the run that decided it. */
  readonly read: number;
  readonly passed: number;
  /** Measured runs that finished after the verdict, which it never reads. */
  readonly afterVerdict: number;
}

/** Wald's two ends, named for what they say about the test. */
function verdictOf(reading: SprtReading): SequentialVerdict {
  if (reading.verdict === "reject") return "reliable";
  if (reading.verdict === "accept") return "unreliable";
  return "undecided";
}

/**
 * The verdict on one test's outcomes, read in run order: the longest run of numbers from 1 with
 * every run settled, its measured outcomes only. Outcomes past a gap wait for the gap to settle.
 */
export function readTest(
  test: string,
  outcomes: readonly RunOutcome[],
  plan: SprtPlan = perTestPlan
): TestReading {
  const byRun = new Map(
    outcomes
      .filter((outcome) => outcome.test === test)
      .map((outcome) => [outcome.run, outcome])
  );
  const ordered: boolean[] = [];
  for (let run = 1; byRun.has(run); run += 1) {
    const outcome = byRun.get(run);
    if (outcome?.measured === true) ordered.push(outcome.passed);
  }
  const reading = sprtRead(plan, ordered);
  const measuredRuns = [...byRun.values()].filter(
    (outcome) => outcome.measured
  );
  return {
    test,
    verdict: verdictOf(reading),
    read: reading.items,
    passed: ordered.slice(0, reading.items).filter(Boolean).length,
    afterVerdict:
      reading.verdict === "undecided"
        ? 0
        : Math.max(0, measuredRuns.length - reading.items),
  };
}

interface Track {
  dispatched: number;
  inFlight: number;
}

/**
 * A queue of runs for the chosen tests. `take()` gives the next run to start, or nothing when no
 * run may start now (every undecided test has its runs in flight, or all are decided or capped);
 * `settle()` takes what a run came to, its extras included; `done()` says nothing more will start.
 */
export function sequentialQueue(input: {
  readonly tests: readonly string[];
  /** Tests that ride inside another's run, by the parent that carries them. */
  readonly extras?: ReadonlyMap<string, readonly string[]> | undefined;
  /** The plan; its cap is the most measured runs a test gets (`--n`). */
  readonly plan?: SprtPlan | undefined;
  /**
   * How many runs of one test may be in flight at once. One keeps the queue exact and spends
   * nothing past a verdict; more is faster where there are fewer tests than workers, and a run
   * that finishes after its test is decided is counted in `afterVerdict`, never read.
   */
  readonly inFlightPerTest?: number | undefined;
  /**
   * What an earlier lane of the same series came to (`--continue`, decision BOC3), declared as one
   * series before either lane ran: its outcomes are read first, its runs count against the cap
   * and the fifth more, and this lane's runs are numbered on from its last. Never a series from
   * another plan: older series are not pooled (ES2).
   */
  readonly prior?: readonly RunOutcome[] | undefined;
}) {
  const plan = input.plan ?? perTestPlan;
  const inFlightPerTest = Math.max(1, input.inFlightPerTest ?? 1);
  // A fifth more runs than the cap, for runs stamped unmeasured; past that the report flags it.
  const mostRuns = plan.cap + Math.ceil(plan.cap / 5);
  const prior = input.prior ?? [];
  const lastRunOf = (test: string) =>
    prior.reduce(
      (last, outcome) =>
        outcome.test === test ? Math.max(last, outcome.run) : last,
      0
    );
  const tracks = new Map<string, Track>(
    input.tests.map((test) => [
      test,
      { dispatched: lastRunOf(test), inFlight: 0 },
    ])
  );
  const outcomes: RunOutcome[] = [...prior];
  const ridersOf = (test: string) => input.extras?.get(test) ?? [];

  const measuredSettled = (test: string) =>
    outcomes.filter((outcome) => outcome.test === test && outcome.measured)
      .length;

  /** Decided when the test and every extra it carries have each come to a verdict. */
  const decided = (test: string) =>
    [test, ...ridersOf(test)].every(
      (each) => readTest(each, outcomes, plan).verdict !== "undecided"
    );

  /** Whether this test may start another run now. */
  const open = (test: string) => {
    const track = tracks.get(test);
    if (!track || decided(test)) return false;
    if (track.inFlight >= inFlightPerTest) return false;
    if (track.dispatched >= mostRuns) return false;
    // In flight may yet be measured, so they count against the cap until they say otherwise.
    return measuredSettled(test) + track.inFlight < plan.cap;
  };

  return {
    plan,
    /** The next run to start: the open test with the fewest runs out, in the order chosen. */
    take(): { readonly test: string; readonly run: number } | undefined {
      let chosen: string | undefined;
      for (const test of input.tests) {
        if (!open(test)) continue;
        const track = tracks.get(test);
        const best = chosen === undefined ? undefined : tracks.get(chosen);
        if (track && (!best || track.dispatched < best.dispatched)) {
          chosen = test;
        }
      }
      if (chosen === undefined) return undefined;
      const track = tracks.get(chosen);
      if (!track) return undefined;
      track.dispatched += 1;
      track.inFlight += 1;
      return { test: chosen, run: track.dispatched };
    },
    /**
     * What a run came to: its own outcome first, then each extra's that rode in it. An extra the
     * run never reached (the scenario stopped before it) is unmeasured for that run, so the runs
     * numbered after it can still be read.
     */
    settle(settled: readonly RunOutcome[]) {
      const parent = settled[0];
      if (!parent) return;
      const track = tracks.get(parent.test);
      if (track) track.inFlight = Math.max(0, track.inFlight - 1);
      outcomes.push(...settled);
      for (const extra of ridersOf(parent.test)) {
        if (!settled.some((outcome) => outcome.test === extra)) {
          outcomes.push({
            test: extra,
            run: parent.run,
            measured: false,
            passed: false,
          });
        }
      }
    },
    /** Nothing is in flight and nothing more may start. */
    done() {
      return [...tracks.entries()].every(
        ([test, track]) => track.inFlight === 0 && !open(test)
      );
    },
    /** Every test's reading, its extras included, in the order chosen. */
    readings(): readonly TestReading[] {
      return input.tests.flatMap((test) =>
        [test, ...ridersOf(test)].map((each) => readTest(each, outcomes, plan))
      );
    },
    outcomes: (): readonly RunOutcome[] => outcomes,
  };
}

type SequentialQueue = ReturnType<typeof sequentialQueue>;

/**
 * Workers that pull from the queue until it is done, each waiting while every open test has its
 * runs in flight. `run` does one run and returns what it came to, extras included.
 */
export async function drainQueue(input: {
  readonly queue: SequentialQueue;
  readonly workers: number;
  readonly run: (next: {
    readonly test: string;
    readonly run: number;
  }) => Promise<readonly RunOutcome[]>;
  /** Asked before each run: false stops the queue (the live budget is spent). */
  readonly mayStart?: (() => boolean) | undefined;
}) {
  const { queue } = input;
  // Every worker waiting for a run to settle; each settle wakes them all to look again.
  const waiting = new Set<() => void>();
  const wakeAll = () => {
    const woken = [...waiting];
    waiting.clear();
    for (const wake of woken) wake();
  };
  const waitForSettle = () =>
    new Promise<void>((resolve) => {
      waiting.add(resolve);
    });
  const stopped = { now: false };
  const worker = async () => {
    /* oxlint-disable eslint/no-await-in-loop -- A worker runs one scenario at a time. */
    while (!stopped.now) {
      if (input.mayStart && !input.mayStart()) {
        stopped.now = true;
        break;
      }
      const next = queue.take();
      if (next === undefined) {
        if (queue.done()) break;
        await waitForSettle();
        continue;
      }
      const settled = await input.run(next);
      queue.settle(settled);
      wakeAll();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // Whoever waits must look again: this worker will settle nothing more.
    wakeAll();
  };
  await Promise.all(Array.from({ length: Math.max(1, input.workers) }, worker));
}
