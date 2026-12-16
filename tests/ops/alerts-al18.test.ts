/**
 * AL18's calibration (`OR-INSTRUMENTS`, orchestration I7; decision AA3): a count of failed jobs
 * pages more often the busier the cell, so AL18 also asks whether that many failures are unlikely
 * at the usual share. The proof is the plan's synthetic R2 day: 3,000 jobs a day, one in ten
 * failing on an ordinary day, and every minute's last ten minutes judged by the real
 * `evaluateAlerts` with the shipped rule. Before, three failures paged in 34.6% of those windows;
 * after, the share sits within 1 point of the chosen chance. Seeded, so it reads the same each run.
 */
import { describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import {
  chanceOfAtLeast,
  evaluateAlerts,
  pagesNow,
} from "@core/telemetry/alerts";
import type { AlertMeasure, AlertState } from "@core/telemetry/alerts";

const minute = 60_000;
const start = Date.parse("2026-11-12T00:00:00Z");
const rule = alertRules.find((each) => each.kind === "failed_jobs");
if (rule?.kind !== "failed_jobs") throw new Error("AL18 is not on the list.");
const { pageBelowChance: alpha, usualFailedShare, failed: floor } = rule;
/** The plan's R2 day: 3,000 jobs a day, one in ten failing (orchestration math C11). */
const jobsPerDay = 3000;
const ordinaryShare = 0.1;

/** Mulberry32: a small seeded generator, so a day is the same day every run. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function poisson(random: () => number, mean: number) {
  const floorAt = Math.exp(-mean);
  let count = 0;
  let product = random();
  while (product > floorAt) {
    count += 1;
    product *= random();
  }
  return count;
}

/** One minute's jobs: how many finished, and how many of them failed. */
interface Minute {
  readonly ended: number;
  readonly failed: number;
}

/** Jobs finishing at R2's pace, each failing at the ordinary share unless a fault says more. */
function jobDay(
  random: () => number,
  options: {
    readonly minutes?: number;
    readonly shareAt?: (index: number) => number;
  } = {}
): Minute[] {
  const perMinute = jobsPerDay / 1440;
  return Array.from({ length: options.minutes ?? 1440 }, (_, index) => {
    const ended = poisson(random, perMinute);
    const share = options.shareAt?.(index) ?? ordinaryShare;
    let failed = 0;
    for (let job = 0; job < ended; job += 1) {
      if (random() < share) failed += 1;
    }
    return { ended, failed };
  });
}

/** Each minute's window, its ten minutes up to and including that one, from the tenth on. */
function windowsOf(day: readonly Minute[]) {
  return day.slice(9).map((_, index) => {
    const window = day.slice(index, index + 10);
    return {
      ended: window.reduce((sum, each) => sum + each.ended, 0),
      failed: window.reduce((sum, each) => sum + each.failed, 0),
    };
  });
}

function measureOf(window: {
  readonly ended: number;
  readonly failed: number;
}): AlertMeasure {
  return {
    rule: "AL18",
    scope: "cell",
    failedJobs: window.failed,
    endedJobs: window.ended,
    traces: [],
  };
}

/** Whether the real judge pages on one window, with nothing firing before it. */
function pagesOn(window: { readonly ended: number; readonly failed: number }) {
  const { events } = evaluateAlerts({
    rules: alertRules,
    measures: [measureOf(window)],
    states: [],
    now: start,
  });
  return events.some(pagesNow);
}

/** Page episodes through the stateful engine, minute after minute, as the job runs it. */
function episodes(day: readonly Minute[]) {
  let states: readonly AlertState[] = [];
  let pages = 0;
  for (const [index, window] of windowsOf(day).entries()) {
    const result = evaluateAlerts({
      rules: alertRules,
      measures: [measureOf(window)],
      states,
      now: start + index * minute,
    });
    states = result.states;
    pages += result.events.filter(
      (event) => event.kind === "fired" && pagesNow(event)
    ).length;
  }
  return pages;
}

/** The exact share of windows that page at a Poisson number of finished jobs. */
function expectedShare(meanJobs: number) {
  let share = 0;
  let poissonAt = Math.exp(-meanJobs);
  for (let jobs = 0; jobs <= 120; jobs += 1) {
    if (jobs > 0) poissonAt *= meanJobs / jobs;
    let firstPaging: number | undefined;
    for (let fails = floor; fails <= jobs; fails += 1) {
      if (chanceOfAtLeast(fails, jobs, usualFailedShare) < alpha) {
        firstPaging = fails;
        break;
      }
    }
    if (firstPaging !== undefined) {
      share += poissonAt * chanceOfAtLeast(firstPaging, jobs, usualFailedShare);
    }
  }
  return share;
}

describe("AL18 on the failed share, calibrated on a synthetic R2 day (AA3)", () => {
  it("pages in about the chosen share of ordinary windows, where the count paged in a third", () => {
    const windows = windowsOf(jobDay(seeded(20_261_112)));
    const before = windows.filter((each) => each.failed >= floor).length;
    const after = windows.filter(pagesOn).length;
    // The count alone pages in about a third: Poisson(2.08) at three or more is 34.6%, and one
    // day's overlapping windows sit within a few points of it.
    expect(before / windows.length).toBeGreaterThan(0.25);
    // One day, as the plan has it: within 1 point of the chosen 1%.
    expect(Math.abs(after / windows.length - alpha)).toBeLessThanOrEqual(0.01);
  });

  it("holds the share over thirty days, at most the chosen chance as the exact test promises", () => {
    const random = seeded(42);
    let windows = 0;
    let counted = 0;
    let paged = 0;
    for (let day = 0; day < 30; day += 1) {
      const each = windowsOf(jobDay(random));
      windows += each.length;
      counted += each.filter((window) => window.failed >= floor).length;
      paged += each.filter(pagesOn).length;
    }
    // The count's closed form, and the new rule's: an exact test never pages more than it says.
    expect(Math.abs(counted / windows - 0.346)).toBeLessThan(0.03);
    const exact = expectedShare(jobsPerDay / 144);
    expect(exact).toBeLessThanOrEqual(alpha);
    expect(Math.abs(exact - alpha)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(paged / windows - exact)).toBeLessThan(0.003);
  });

  it("pages a handful of times an ordinary day, where the count paged dozens", () => {
    const random = seeded(7);
    let after = 0;
    let before = 0;
    for (let day = 0; day < 10; day += 1) {
      const jobs = jobDay(random);
      after += episodes(jobs);
      let firing = false;
      let clear = 0;
      for (const window of windowsOf(jobs)) {
        if (window.failed >= floor) {
          clear = 0;
          if (!firing) before += 1;
          firing = true;
        } else if (firing) {
          clear += 1;
          if (clear >= 5) {
            firing = false;
            clear = 0;
          }
        }
      }
    }
    expect(before / 10).toBeGreaterThan(30);
    expect(after / 10).toBeLessThan(5);
  });

  it("still pages three failures at a founder's volume, and a real fault at R2 within minutes", () => {
    // The P0 rule's jobs half where few jobs run: 3 of up to 5 finished pages; 2 never does.
    for (const ended of [3, 4, 5]) {
      expect(pagesOn({ ended, failed: 3 })).toBe(true);
    }
    expect(pagesOn({ ended: 6, failed: 3 })).toBe(false);
    expect(pagesOn({ ended: 6, failed: 4 })).toBe(true);
    expect(pagesOn({ ended: 2, failed: 2 })).toBe(false);
    // Nothing finished but the failures: the failures are the jobs.
    expect(pagesOn({ ended: 0, failed: 3 })).toBe(true);
    // Half of every job failing from minute 300: paged within a quarter hour.
    const day = jobDay(seeded(99), {
      minutes: 600,
      shareAt: (index) => (index >= 300 ? 0.5 : ordinaryShare),
    });
    const firstPage = windowsOf(day).findIndex(
      (window, index) => index + 9 >= 300 && pagesOn(window)
    );
    expect(firstPage).toBeGreaterThanOrEqual(0);
    expect(firstPage + 9 - 300).toBeLessThanOrEqual(15);
  });
});
