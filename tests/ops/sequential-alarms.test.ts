/**
 * BG4-A's sequential alarms, proved at $0 (consolidated plan 3.5; decisions SQ1, SQ5 and SQ6), each
 * through the shipped rule and the real pure judge, seeded so a run reads the same each time.
 *
 * - **TP-AL1-EWMA.** The research's model of India at the beta (telemetry-privacy math 3.8): testers'
 *   750 turns a day from 07:00 to 24:00 IST and the founders' 100 from 08:00, a message at $0.0017
 *   and a job at $0.15, walked minute by minute for 180 days after a week's warm-up through
 *   `replayBudget`, as built and on the 6-hour pace. Then 30 runaways each at +$1 and +$5 an hour.
 * - **DC-DRIFT-ALARM.** The stored answers of 6 and 7 November (AB3's route move), 50 turns a day,
 *   shuffled 1,000 times: a reference week of the first, then the second. And the 7 November run
 *   whole, then split, for 30 days, for false alarms.
 * - **EQ-STOP-CUSUM.** E12's stop chart on 10,000 streams a cell, a line at a time and a day at a
 *   time, against the rule as built.
 *
 * The numbers each one measured on this tree are in decisions SQ1, SQ5 and SQ6.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { alertRules } from "@config/settings";
import type { AlertRule } from "@core/control-plane/alerts";
import { decisionDriftOf, replayBudget } from "@core/telemetry/alerts";
import type { DriftShare } from "@core/telemetry/alerts";
import { bernoulliCusum, driftBound } from "@core/telemetry/cusum";
import { followUpStopAlarm, followUpStopChart } from "@core/telemetry/eq";

const minuteMs = 60_000;
const dayMinutes = 24 * 60;

/** Mulberry32: a small seeded generator, so a run is the same run every time. */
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
  if (mean <= 0) return 0;
  const floor = Math.exp(-mean);
  let count = 0;
  let product = random();
  while (product > floor) {
    count += 1;
    product *= random();
  }
  return count;
}

function normal(random: () => number) {
  return (
    Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
  );
}

/** A log-normal cost with this mean and coefficient of variation. */
function logNormal(random: () => number, mean: number, cv: number) {
  const variance = Math.log(1 + cv * cv);
  return Math.exp(
    Math.log(mean) - variance / 2 + Math.sqrt(variance) * normal(random)
  );
}

function median(values: readonly number[]) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

function shuffled<T>(random: () => number, values: readonly T[]) {
  const out = [...values];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const here = out[index];
    const there = out[other];
    if (here === undefined || there === undefined) continue;
    out[index] = there;
    out[other] = here;
  }
  return out;
}

/** `count` draws, each pass through `pool` a fresh shuffle of it, as the review's replay drew. */
function stream<T>(random: () => number, pool: readonly T[], count: number) {
  const out: T[] = [];
  while (out.length < count) out.push(...shuffled(random, pool));
  return out.slice(0, count);
}

// TP-AL1-EWMA ---------------------------------------------------------------------------------

const budgetRule = alertRules.find(
  (rule): rule is Extract<AlertRule, { kind: "budget" }> =>
    rule.kind === "budget"
);
if (!budgetRule) throw new Error("AL1 is not on the list.");
/**
 * The research's model leaves the month-to-date arm out, and so does this: at its $101 and $139
 * a month it would only add the same pages to both arms. The page line and the pace are as shipped.
 */
const paceRule = { ...budgetRule, pageMonthToDateOver: 1 };
const indiaBudget = 150_000_000;
/** IST is UTC+5:30, so a UTC minute of the day is this many minutes behind India's clock. */
const istOffset = 330;

/** India's spend each minute at the beta (telemetry-privacy math 3.8, appendix A), in micros. */
function indiaSpend(
  random: () => number,
  minutes: number,
  options: {
    readonly foundersJobShare: number;
    readonly extraFrom?: number | undefined;
    readonly extraMicrosPerHour?: number | undefined;
  }
) {
  const spend: number[] = [];
  for (let minute = 0; minute < minutes; minute += 1) {
    const ist = (minute + istOffset) % dayMinutes;
    const testers = ist >= 7 * 60 ? 750 / (17 * 60) : 0;
    const founders = ist >= 8 * 60 ? 100 / (16 * 60) : 0;
    let micros = 0;
    for (const [rate, jobShare] of [
      [testers, 0.015],
      [founders, options.foundersJobShare],
    ] as const) {
      for (let turn = poisson(random, rate); turn > 0; turn -= 1) {
        micros +=
          random() < jobShare
            ? logNormal(random, 150_000, 0.4)
            : logNormal(random, 1700, 1);
      }
    }
    if (options.extraFrom !== undefined && minute >= options.extraFrom) {
      micros += (options.extraMicrosPerHour ?? 0) / 60;
    }
    spend.push(micros);
  }
  return spend;
}

/** A month's start, so the replay's months are whole. */
const modelStart = Date.UTC(2027, 0, 1);

describe("AL1 on a smoothed pace (TP-AL1-EWMA, decision SQ1)", () => {
  it("pages at least 90% less often on ordinary use, over 180 days of the research's model", () => {
    const warmDays = 7;
    const days = 180;
    // The founders' turns like testers', then the founders testing jobs at 10% of their turns.
    for (const [foundersJobShare, seed] of [
      [0.015, 91],
      [0.1, 92],
    ] as const) {
      const perMinute = indiaSpend(
        seeded(seed),
        (warmDays + days) * dayMinutes,
        {
          foundersJobShare,
        }
      );
      const walk = (smoothed: boolean) =>
        replayBudget({
          rule: paceRule,
          budgetMicros: indiaBudget,
          from: modelStart,
          perMinute,
          judgeFrom: modelStart + warmDays * dayMinutes * minuteMs,
          smoothed,
        });
      const built = walk(false);
      const paced = walk(true);
      const month =
        (perMinute
          .slice(warmDays * dayMinutes)
          .reduce((sum, spent) => sum + spent, 0) /
          days) *
        30;
      // The research: $101 and $139 a month, under the $150 budget, so the month-to-date arm
      // left out would not have paged either; 2.45 and 5.18 pages a day as built, 0.000 and
      // 0.003 on the pace (measured here: 2.644 and 4.983, then 0.000 and 0.017).
      expect(month / 1_000_000).toBeGreaterThan(90);
      expect(month / 1_000_000).toBeLessThan(150);
      expect(built.pages / days).toBeGreaterThan(2);
      expect(paced.pages).toBeLessThanOrEqual(0.1 * built.pages);
      expect(paced.pages / days).toBeLessThan(0.05);
    }
  }, 300_000);

  it("finds 30 runaways each at +$1 and +$5 an hour, the medians within 180 and 35 minutes", () => {
    for (const [extra, within] of [
      [1_000_000, 180],
      [5_000_000, 35],
    ] as const) {
      const built: number[] = [];
      const paced: number[] = [];
      for (let run = 0; run < 30; run += 1) {
        const random = seeded(500 + run + extra / 1_000_000);
        // Two days to warm the pace, then the runaway from a random minute of the third.
        const start = 2 * dayMinutes + Math.floor(random() * dayMinutes);
        const perMinute = indiaSpend(random, start + 2 * dayMinutes, {
          foundersJobShare: 0.015,
          extraFrom: start,
          extraMicrosPerHour: extra,
        });
        const from = modelStart;
        const startAt = from + start * minuteMs;
        for (const [smoothed, found] of [
          [false, built],
          [true, paced],
        ] as const) {
          const walked = replayBudget({
            rule: paceRule,
            budgetMicros: indiaBudget,
            from,
            perMinute,
            judgeFrom: startAt,
            smoothed,
          });
          found.push(
            walked.firstPageAt === undefined
              ? 2 * dayMinutes
              : (walked.firstPageAt - startAt) / minuteMs
          );
        }
      }
      expect(median(paced)).toBeLessThanOrEqual(within);
      expect(Math.max(...paced)).toBeLessThan(2 * dayMinutes);
    }
  }, 300_000);
});

// DC-DRIFT-ALARM ------------------------------------------------------------------------------

const driftRule = alertRules.find(
  (rule): rule is Extract<AlertRule, { kind: "decision_drift" }> =>
    rule.kind === "decision_drift"
);
if (!driftRule) throw new Error("AL19 is not on the list.");

/** A stored decide run's row: its set, its message, and the route question's answer. */
const storedRowSchema = z.object({
  set: z.string().optional(),
  id: z.string(),
  // A call that failed kept no result.
  result: z
    .object({
      answers: z.array(
        z.object({
          id: z.string(),
          value: z.union([z.string(), z.boolean()]),
          probability: z.number().optional(),
          options: z.record(z.string(), z.number()).optional(),
        })
      ),
    })
    .optional(),
});

const routeOf = new Map([
  ["general_knowledge", "chat"],
  ["quick_lookup_or_small_action", "tools"],
  ["many_steps", "work"],
]);

/**
 * Each message's route as production read it that day: the route option on top at 0.5 or more,
 * else the safe route; the trap option on top, which AB3 added on 7 November, read as no route,
 * so the safe route. It gives the review's 120/50/30 and 62/110/28.
 */
function storedRoutes(file: string) {
  const rows = gunzipSync(readFileSync(`evals/decide/baselines/${file}`))
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => storedRowSchema.parse(JSON.parse(line)))
    .filter((row) => row.set === "independent");
  return new Map(
    rows.map((row) => {
      const choice = row.result?.answers.find(
        (answer) => answer.id === "route_choice"
      );
      const options = Object.entries(choice?.options ?? {});
      const [top, chance] = options.reduce<[string, number]>(
        (best, entry) => (entry[1] > best[1] ? entry : best),
        ["none", -1]
      );
      return [row.id, chance >= 0.5 ? (routeOf.get(top) ?? "tools") : "tools"];
    })
  );
}

function tally(routes: readonly string[]) {
  const counts = new Map<string, number>();
  for (const route of routes) counts.set(route, (counts.get(route) ?? 0) + 1);
  return counts;
}

/**
 * The turn at which a watch stream first crosses AL19's route bound against a reference, or
 * undefined: each watched route share at the family's chance split evenly, as `decisionDriftOf`
 * splits it, read through `driftBound` turn by turn.
 */
function firstCrossing(reference: readonly string[], watch: readonly string[]) {
  const watched = ["chat", "tools"];
  const counted = tally(reference);
  const bounds = watched.map((route) =>
    driftBound({
      reference: { n: reference.length, k: counted.get(route) ?? 0 },
      alpha: (driftRule?.falseAlarm ?? 0) / watched.length,
      watchShare: driftRule?.watchShare ?? 0,
      rho: driftRule?.mixtureRho ?? 1,
    })
  );
  const hits = watched.map(() => 0);
  for (const [index, route] of watch.entries()) {
    for (const [slot, name] of watched.entries()) {
      if (route === name) hits[slot] = (hits[slot] ?? 0) + 1;
    }
    const n = index + 1;
    if (bounds.some((read, slot) => read({ n, k: hits[slot] ?? 0 }).drifted)) {
      return n;
    }
  }
  return undefined;
}

describe("AL19 on the stored answers (DC-DRIFT-ALARM, decision SQ5)", () => {
  const bench = storedRoutes("jev-bench-turn.jsonl.gz");
  const whole = storedRoutes("jev-whole.jsonl.gz");
  const split = storedRoutes("jev-split.jsonl.gz");

  it("reads the route mixes the review read: 120/50/30 on 6 November, 62/110/28 on 7 November", () => {
    const mix = (routes: ReadonlyMap<string, string>) => {
      const counts = tally([...routes.values()]);
      return [counts.get("chat"), counts.get("tools"), counts.get("work")];
    };
    expect(mix(bench)).toEqual([120, 50, 30]);
    expect(mix(whole)).toEqual([62, 110, 28]);
    expect(mix(split)).toEqual([62, 110, 28]);
    const discordant = [...whole].filter(
      ([id, route]) => split.get(id) !== route
    );
    expect(discordant.length).toBeLessThanOrEqual(2);
  });

  it("crosses within 100 turns of AB3's switch in at least 95% of 1,000 shuffles", () => {
    const random = seeded(19);
    const reference = [...bench.values()];
    const after = [...whole.values()];
    const found: number[] = [];
    let missed = 0;
    for (let replay = 0; replay < 1000; replay += 1) {
      // A reference week at 50 turns a day, then the switch.
      const crossed = firstCrossing(
        stream(random, reference, 7 * 50),
        stream(random, after, 100)
      );
      if (crossed === undefined) missed += 1;
      else found.push(crossed);
    }
    const share = found.length / 1000;
    expect(share).toBeGreaterThanOrEqual(0.95);
    expect(missed).toBe(1000 - found.length);
  }, 120_000);

  it("never says more than 5% of the time that two runs of one day drifted, over 30 days", () => {
    const random = seeded(20);
    const reference = [...whole.values()];
    const after = [...split.values()];
    let alarms = 0;
    for (let replay = 0; replay < 1000; replay += 1) {
      if (
        firstCrossing(
          stream(random, reference, 7 * 50),
          stream(random, after, 30 * 50)
        ) !== undefined
      ) {
        alarms += 1;
      }
    }
    expect(alarms / 1000).toBeLessThanOrEqual(0.05);
  }, 120_000);

  it("reads each stream's last turn as the rule's own judge does", () => {
    const random = seeded(21);
    for (let replay = 0; replay < 50; replay += 1) {
      const reference = stream(random, [...bench.values()], 350);
      const pool = replay % 2 === 0 ? [...whole.values()] : [...bench.values()];
      const watch = stream(random, pool, 20 + replay * 4);
      const shares = (["chat", "tools"] as const).map((name): DriftShare => ({
        family: "route",
        name,
        reference: {
          n: reference.length,
          k: reference.filter((route) => route === name).length,
        },
        watch: {
          n: watch.length,
          k: watch.filter((route) => route === name).length,
        },
      }));
      const judged = decisionDriftOf(driftRule, shares);
      const atLast = shares.some(
        (share) =>
          driftBound({
            reference: share.reference,
            alpha: driftRule.falseAlarm / 2,
            watchShare: driftRule.watchShare,
            rho: driftRule.mixtureRho,
          })(share.watch).drifted
      );
      expect(judged.judged).toBe(2);
      expect(judged.drifted.length > 0).toBe(atLast);
      // Past the bound at the last turn means it crossed by then.
      expect(!atLast || firstCrossing(reference, watch) !== undefined).toBe(
        true
      );
    }
  });

  it("says nothing until a reference has 50 turns", () => {
    const judged = decisionDriftOf(driftRule, [
      {
        family: "route",
        name: "chat",
        reference: { n: 49, k: 40 },
        watch: { n: 500, k: 10 },
      },
    ]);
    expect(judged).toMatchObject({ judged: 0, drifted: [] });
  });
});

// EQ-STOP-CUSUM -------------------------------------------------------------------------------

const hit = Math.log(followUpStopChart.p1 / followUpStopChart.p0);
const miss = Math.log((1 - followUpStopChart.p1) / (1 - followUpStopChart.p0));

/**
 * Lines to the first alarm from zero, one line at a time. Only a stop can take the chart up, so
 * it jumps from stop to stop: the lines between are geometric, and each takes `miss` off, floored
 * at zero, exactly as `cusumStep` does one at a time.
 */
function linesToAlarm(random: () => number, share: number) {
  const perLine = Math.log(1 - share);
  let statistic = 0;
  let lines = 0;
  for (;;) {
    const quiet = Math.floor(Math.log(1 - random()) / perLine);
    lines += quiet + 1;
    statistic = Math.max(0, statistic + quiet * miss) + hit;
    if (statistic >= followUpStopChart.h) return lines;
  }
}

function binomial(random: () => number, trials: number, share: number) {
  let count = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    if (random() < share) count += 1;
  }
  return count;
}

/** Days to the first alarm, a day's lines at a time (Poisson around `perDay`), as the fold has them. */
function daysToAlarm(random: () => number, share: number, perDay: number) {
  let statistic = 0;
  let lines = 0;
  for (let day = 1; ; day += 1) {
    const sent = poisson(random, perDay);
    const stopped = binomial(random, sent, share);
    lines += sent;
    statistic = Math.max(
      0,
      statistic + stopped * hit + (sent - stopped) * miss
    );
    if (statistic >= followUpStopChart.h) return { day, lines };
  }
}

/** The rule as built: more than 5% of 20 or more in the last 7 days, read each day. */
function builtFiresWithin(
  random: () => number,
  share: number,
  perWeek: number,
  days: number
) {
  const week: { sent: number; stopped: number }[] = [];
  for (let day = 0; day < days; day += 1) {
    const sent = poisson(random, perWeek / 7);
    week.push({ sent, stopped: binomial(random, sent, share) });
    if (week.length > 7) week.shift();
    const sent7 = week.reduce((sum, each) => sum + each.sent, 0);
    const stopped7 = week.reduce((sum, each) => sum + each.stopped, 0);
    if (sent7 >= 20 && stopped7 / sent7 > 0.05) return true;
  }
  return false;
}

describe("E12's stop chart (EQ-STOP-CUSUM, decision SQ6)", () => {
  it("goes about 5,100 lines or more between false alarms at 2%, and alarms within about 137 at 6% (10,000 streams a cell)", () => {
    const random = seeded(6);
    const mean = (share: number) =>
      Array.from({ length: 10_000 }, () => linesToAlarm(random, share)).reduce(
        (sum, lines) => sum + lines,
        0
      ) / 10_000;
    const atRest = mean(0.02);
    const doubled = mean(0.04);
    const tripled = mean(0.06);
    // The standard error at 2% is about 1% of the mean. Measured here: 5,292, 365 and 138.0;
    // the review's exact table at h = 4.2 gave 5,143, 360 and 137.
    expect(atRest).toBeGreaterThan(5100);
    expect(doubled).toBeGreaterThan(320);
    expect(doubled).toBeLessThan(410);
    expect(tripled).toBeLessThan(145);
    expect(tripled).toBeGreaterThan(125);
  });

  it("jumps from stop to stop exactly as the chart steps a line at a time", () => {
    const lines = Array.from({ length: 4000 }, (_, index) => ({
      trials: 1,
      events: index % 40 === 7 || (index > 3000 && index % 12 === 0) ? 1 : 0,
    }));
    const stepped = bernoulliCusum(lines, followUpStopChart);
    // The same lines, as runs of quiet lines ending in a stop.
    let statistic = 0;
    let quiet = 0;
    let first: number | undefined;
    for (const [index, line] of lines.entries()) {
      if (line.events === 0) {
        quiet += 1;
        continue;
      }
      statistic = Math.max(0, statistic + quiet * miss) + hit;
      quiet = 0;
      if (first === undefined && statistic >= followUpStopChart.h)
        first = index;
    }
    expect(first).toBe(stepped.firstAlarm);
  });

  it("read a day at a time at 200 lines a week, still goes months between false alarms and alarms within days", () => {
    const random = seeded(7);
    const perDay = 200 / 7;
    const run = (share: number, streams: number) => {
      const found = Array.from({ length: streams }, () =>
        daysToAlarm(random, share, perDay)
      );
      return {
        days: found.reduce((sum, each) => sum + each.day, 0) / streams,
        lines: found.reduce((sum, each) => sum + each.lines, 0) / streams,
      };
    };
    const atRest = run(0.02, 10_000);
    const tripled = run(0.06, 10_000);
    expect(atRest.lines).toBeGreaterThan(5100);
    expect(tripled.days).toBeLessThan(10);
  }, 120_000);

  it("fires within 28 days on a third or fewer of the healthy markets the rule as built does (19% to 43% in the review)", () => {
    const random = seeded(8);
    for (const perWeek of [21, 70, 200]) {
      let built = 0;
      let chart = 0;
      for (let market = 0; market < 2000; market += 1) {
        if (builtFiresWithin(random, 0.02, perWeek, 28)) built += 1;
        const days = Array.from({ length: 28 }, () => {
          const sent = poisson(random, perWeek / 7);
          return { trials: sent, events: binomial(random, sent, 0.02) };
        });
        if (bernoulliCusum(days, followUpStopChart).firstAlarm !== undefined) {
          chart += 1;
        }
      }
      // A chart that goes 5,000 lines between false alarms still has one within 800 lines (28
      // days at 200 a week) now and then; the point is how much rarer than the rule as built.
      expect(chart).toBeLessThan(built / 3);
    }
  }, 120_000);

  it("stays dark below 20 accounts", () => {
    const loud = Array.from({ length: 14 }, () => ({ sent: 30, stopped: 6 }));
    expect(followUpStopAlarm(loud, 19)).toBeUndefined();
    expect(followUpStopAlarm(loud, 20)).toMatchObject({ alarmed: true });
  });
});
