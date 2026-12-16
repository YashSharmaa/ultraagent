/**
 * OR-WATCH-LEASES (a), on the fake clock (`cadence.ts` is pure): each watch's place spread over its
 * whole interval, snapped both ways (decision RW7). 600 hourly watches set up over an hour, a sweep
 * every 5 minutes for a week. Pass: at most 80 fall due in any one sweep (today's rule puts all 600
 * in one), every gap between two checks of a watch is within 0.5 to 1.5 intervals, and a new watch
 * still looks within 5 minutes. The area's rule as first written, the whole spread with the one-way
 * snap, is run beside it to show the gap bound catches what the peak alone would let through: it
 * halves the check rate of about 8% of hourly watches (orchestration review F1).
 */
import { describe, expect, it } from "vitest";
import { firstCheckAt, nextCheckAt, offsetOf } from "../cadence";

const minute = 60_000;
const hour = 60 * minute;
const sweepMs = 5 * minute;
const start = Date.UTC(2026, 10, 2, 0, 0, 0);
const farAway = start + 365 * 24 * hour;

interface Rule {
  readonly first: (id: string, now: number, everyMinutes: number) => number;
  readonly next: (id: string, now: number, everyMinutes: number) => number;
}

const shipped: Rule = {
  first: (id, now, everyMinutes) => firstCheckAt({ id, now, everyMinutes }),
  next: (id, now, everyMinutes) =>
    nextCheckAt({ id, now, everyMinutes, expiresAt: farAway }),
};

/** The grid as it was before RW7: a phase of at most five minutes, snapped one way. */
const before: Rule = {
  first: shipped.first,
  next: (id, now, everyMinutes) => {
    const every = everyMinutes * minute;
    const target = now + every;
    const phase = Math.floor(offsetOf(id) * Math.min(5 * minute, every / 10));
    let slot = Math.floor(target / every) * every + phase;
    if (slot < target - every / 2) slot += every;
    return slot;
  },
};

/** Area 5(a) as first written: the whole interval, still snapped one way. */
const oneWay: Rule = {
  first: shipped.first,
  next: (id, now, everyMinutes) => {
    const every = everyMinutes * minute;
    const target = now + every;
    const phase = Math.floor(offsetOf(id) * every);
    let slot = Math.floor(target / every) * every + phase;
    if (slot < target - every / 2) slot += every;
    return slot;
  },
};

/** A fixed sequence, so the run is the same every time: mulberry32. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Run {
  /** The most that fell due in one sweep, after the first interval. */
  readonly peak: number;
  /** Every gap between two checks of one watch, in intervals. */
  readonly gaps: readonly number[];
  /** Watches with at least one gap over 1.5 intervals. */
  readonly skipping: number;
  /** Watches with a gap of two intervals: a check skipped. */
  readonly doubled: number;
  /** The longest from set-up to the first check. */
  readonly firstWithinMs: number;
}

/**
 * A sweep every 5 minutes takes what is due and checks it, oldest first. Unbounded, every check runs
 * at the sweep's time and the run counts what the schedule makes due in each sweep; held to
 * `perSweep`, each check runs a second after the one before and what is left waits for the next.
 */
function simulate(
  rule: Rule,
  input: {
    readonly watches: number;
    readonly everyMinutes: number;
    readonly days: number;
    readonly perSweep?: number;
  }
): Run {
  const every = input.everyMinutes * minute;
  const random = seeded(20_261_112);
  const watches = Array.from({ length: input.watches }, (_, index) => {
    const id = `watch-${String(index)}-${String(Math.floor(random() * 1e9))}`;
    const createdAt = start + Math.floor(random() * every);
    const next = rule.first(id, createdAt, input.everyMinutes);
    const checks: number[] = [];
    return { id, createdAt, next, checks };
  });
  const firstWithinMs = Math.max(
    ...watches.map(({ createdAt, next }) => next - createdAt)
  );
  let peak = 0;
  const end = start + input.days * 24 * hour;
  for (let at = start + sweepMs; at <= end; at += sweepMs) {
    const due = watches
      .filter(({ next, createdAt }) => createdAt <= at && next <= at)
      .toSorted((a, b) => a.next - b.next);
    if (at > start + every + sweepMs) peak = Math.max(peak, due.length);
    const taken = due.slice(0, input.perSweep ?? due.length);
    for (const [order, watch] of taken.entries()) {
      const checkedAt = at + (input.perSweep === undefined ? 0 : order * 1000);
      watch.checks.push(checkedAt);
      watch.next = rule.next(watch.id, checkedAt, input.everyMinutes);
    }
  }
  const gaps = watches.flatMap(({ checks }) =>
    checks.slice(1).map((at, index) => (at - (checks[index] ?? at)) / every)
  );
  const longest = watches.map(({ checks }) =>
    Math.max(
      0,
      ...checks
        .slice(1)
        .map((at, index) => (at - (checks[index] ?? at)) / every)
    )
  );
  return {
    peak,
    gaps,
    skipping: longest.filter((gap) => gap > 1.5).length,
    doubled: longest.filter((gap) => gap >= 1.9).length,
    firstWithinMs,
  };
}

describe("a watch's place, spread over its whole interval (OR-WATCH-LEASES)", () => {
  it("puts at most 80 of 600 hourly watches in one sweep, where today's grid puts all 600 in one", () => {
    const after = simulate(shipped, {
      watches: 600,
      everyMinutes: 60,
      days: 7,
    });
    const today = simulate(before, {
      watches: 600,
      everyMinutes: 60,
      days: 7,
    });
    expect(today.peak).toBe(600);
    expect(after.peak).toBeLessThanOrEqual(80);
    // A new watch still looks soon.
    expect(after.firstWithinMs).toBeLessThan(5 * minute);
  });

  it("keeps every gap within 0.5 to 1.5 intervals, for hourly and 2-hourly watches", () => {
    for (const everyMinutes of [60, 120]) {
      const run = simulate(shipped, { watches: 600, everyMinutes, days: 7 });
      expect(run.gaps.length).toBeGreaterThan(600 * 6);
      expect(Math.min(...run.gaps)).toBeGreaterThanOrEqual(0.5);
      expect(Math.max(...run.gaps)).toBeLessThanOrEqual(1.5);
      expect(run.skipping).toBe(0);
    }
  });

  it("adds no more than a full sweep's carry-over when 50 a sweep is the limit, and never skips a check", () => {
    // 600 hourly watches are 50 a sweep on average, the sweep's own limit, so some wait a sweep.
    // That lateness is the sweep's, not the grid's: no gap reaches two intervals.
    for (const everyMinutes of [60, 120]) {
      const run = simulate(shipped, {
        watches: 600,
        everyMinutes,
        days: 7,
        perSweep: 50,
      });
      expect(Math.min(...run.gaps)).toBeGreaterThanOrEqual(0.5);
      // One sweep late at most, and the sweep's own 50 seconds of checks.
      expect(Math.max(...run.gaps)).toBeLessThanOrEqual(
        1.5 + (sweepMs + 50_000) / (everyMinutes * minute)
      );
      expect(run.doubled).toBe(0);
    }
  });

  it("would halve the check rate of about 8% of hourly watches snapped one way, which the peak alone would not show", () => {
    const run = simulate(oneWay, { watches: 2000, everyMinutes: 60, days: 2 });
    // The peak passes (at most 80 for each 600), so a test of the peak alone would ship it.
    expect(run.peak).toBeLessThanOrEqual((80 * 2000) / 600);
    const share = run.doubled / 2000;
    expect(share).toBeGreaterThan(0.05);
    expect(share).toBeLessThan(0.12);
    expect(Math.max(...run.gaps)).toBeGreaterThanOrEqual(1.99);
    // Two-hourly fares lose every other check too (4.7% in the review's run).
    const fares = simulate(oneWay, {
      watches: 2000,
      everyMinutes: 120,
      days: 2,
    });
    expect(fares.doubled / 2000).toBeGreaterThan(0.02);
    // The same watches on the shipped rule: none.
    expect(
      simulate(shipped, { watches: 2000, everyMinutes: 60, days: 2 }).skipping
    ).toBe(0);
  });

  it("brings a watch placed in the hour's last sweep, run just past the hour, back to its place, where the one-way snap skipped an hour", () => {
    const id = Array.from(
      { length: 400 },
      (_, index) => `late-${String(index)}`
    ).find((each) => offsetOf(each) > 0.95);
    if (id === undefined)
      throw new Error("no id in the last sweep of the hour");
    const place = Math.floor(offsetOf(id) * hour);
    // Due at :57 or later, run at the next sweep past the hour.
    const ranAt = start + hour + 2 * minute;
    expect(
      nextCheckAt({ id, now: ranAt, everyMinutes: 60, expiresAt: farAway })
    ).toBe(start + hour + place);
    expect(oneWay.next(id, ranAt, 60)).toBe(start + 2 * hour + place);
  });
});
