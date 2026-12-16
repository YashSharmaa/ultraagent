/**
 * The fakes sub-span timer (the beta-one plan, F14 step 2; decision BOB1): times named calls inside
 * a turn's code on fakes, with no product mark. A test that mocks a module at its own boundary hands
 * each of its async functions through `time`, every call is written down with when it started and
 * settled, and a fixed wait may stand in for a round trip (a real Postgres or a vendor), so a test
 * can say which calls ran one after another, which overlapped, and in what order the writes went.
 *
 * Pure: no vitest and no Node builtin beyond `performance`, so a lane's own test can use it too.
 * Times and call names only, never an argument or a result.
 */

/** One timed call. */
interface TimedCall {
  readonly name: string;
  /** In call order, from 0. */
  readonly seq: number;
  readonly startedAt: number;
  readonly endedAt: number;
}

/** The wait that stands in for one round trip, read at each call so a test can change it. */
export interface RoundTrip {
  readonly ms: number;
}

const noRoundTrip: RoundTrip = { ms: 0 };

const waitFor = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });

const roundedToTenth = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value * 10) / 10;

export function subSpanTimer(clock: () => number = () => performance.now()) {
  const calls: TimedCall[] = [];
  let next = 0;

  /** The same async function, timed under `name`, after the stand-in round trip. */
  function time<Args extends readonly unknown[], Result>(
    name: string,
    fn: (...args: Args) => Promise<Result>,
    roundTrip: RoundTrip = noRoundTrip
  ): (...args: Args) => Promise<Result> {
    return async (...args: Args) => {
      const seq = next;
      next += 1;
      const startedAt = clock();
      try {
        if (roundTrip.ms > 0) await waitFor(roundTrip.ms);
        return await fn(...args);
      } finally {
        calls.push({ name, seq, startedAt, endedAt: clock() });
      }
    };
  }

  const inOrder = () => calls.toSorted((a, b) => a.seq - b.seq);
  const named = (name: string) => calls.filter((call) => call.name === name);
  const chosen = (only: readonly string[] | undefined) =>
    only ? calls.filter((call) => only.includes(call.name)) : calls;

  return {
    time,
    /** Every call that settled, in the order they started. */
    calls: inOrder,
    /** Call names in the order they started, each name once, at its first call. */
    order: (only?: readonly string[]) => [
      ...new Set(
        inOrder()
          .filter((call) => !only || only.includes(call.name))
          .map((call) => call.name)
      ),
    ],
    /** Whether some call of `a` and some call of `b` were running at the same time. */
    overlapped: (a: string, b: string) =>
      named(a).some((one) =>
        named(b).some(
          (other) =>
            one.seq !== other.seq &&
            one.startedAt < other.endedAt &&
            other.startedAt < one.endedAt
        )
      ),
    /** Whether `name` was ever called. */
    started: (name: string) => named(name).length > 0,
    /** From the first call's start to the last call's end, of these names, or of all. */
    wallMs: (only?: readonly string[]) => {
      const some = chosen(only);
      if (some.length === 0) return 0;
      return (
        Math.max(...some.map((call) => call.endedAt)) -
        Math.min(...some.map((call) => call.startedAt))
      );
    },
    /** The time these calls spent, summed as if one after another. */
    summedMs: (only?: readonly string[]) =>
      chosen(only).reduce(
        (sum, call) => sum + call.endedAt - call.startedAt,
        0
      ),
    reset: () => {
      calls.length = 0;
      next = 0;
    },
  };
}

/** The nearest-rank quantile of these values, or undefined with none. */
export function quantile(values: readonly number[], q: number) {
  if (values.length === 0) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const rank = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(q * sorted.length) - 1)
  );
  return sorted[rank];
}

/** p50 and p90 of a span measured over several runs, rounded to a tenth of a millisecond. */
export function spanSummary(values: readonly number[]) {
  return {
    n: values.length,
    p50: roundedToTenth(quantile(values, 0.5)),
    p90: roundedToTenth(quantile(values, 0.9)),
  };
}
