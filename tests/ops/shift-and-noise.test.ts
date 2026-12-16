/**
 * AL5's CUSUM and AL7's percentiles on series that should and should not alert (F22, decision
 * DOP3): each walked minute by minute through the real evaluator, on seeded streams. AL5 reads
 * errors out of tries on a window-limited Bernoulli CUSUM whose line a moving-block bootstrap of
 * the adapter's own 28 days sets; the streams are over-dispersed as `vendor.errors` is (a
 * gamma-mixed rate, D well over 1.3), so the Poisson line would be too low. AL7 reads the quarter
 * hour's median and 95th percentile of made-up reply times against a 2,000 ms target.
 */
import { describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import type { AlertRule } from "@core/control-plane/alerts";
import { evaluateAlerts, vendorErrorChart } from "@core/telemetry/alerts";
import type {
  AlertEvent,
  AlertMeasure,
  AlertState,
} from "@core/telemetry/alerts";
import { bootstrapCusumLine } from "@core/telemetry/cusum";
import type { MinuteCount } from "@core/telemetry/cusum";

const minute = 60_000;
const start = Date.parse("2026-11-10T00:00:00Z");
const day = 24 * 60;

/** The values `config/settings.ts` gives AL5's chart, until it has them. */
const requestedCusum = {
  p1Cap: 0.5,
  h: 9.5,
  windowMinutes: 360,
  blockMinutes: 60,
  replicates: 2000,
  windowFalseShare: 1 / 360,
} as const;

type VendorRule = Extract<AlertRule, { kind: "vendor_errors" }>;
const fileRule = alertRules.find(
  (rule): rule is VendorRule => rule.kind === "vendor_errors"
);
if (!fileRule) throw new Error("No AL5 in the settings.");
const al5: VendorRule = fileRule.cusum
  ? fileRule
  : { ...fileRule, cusum: requestedCusum };
const cusum = al5.cusum ?? requestedCusum;
const rules: readonly AlertRule[] = alertRules.map((rule) =>
  rule.id === "AL5" ? al5 : rule
);

/** A seeded stream of uniforms (mulberry32), its own, so the fixture never moves. */
function uniforms(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function poisson(random: () => number, mean: number) {
  const limit = Math.exp(-mean);
  let count = 0;
  let product = random();
  while (product > limit) {
    count += 1;
    product *= random();
  }
  return count;
}

/** Gamma(k) by Marsaglia and Tsang through gammaK + 1, scaled to mean 1. */
function burstiness(random: () => number, gammaK: number) {
  const d = gammaK + 1 - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const u1 = random() || 1e-12;
    const normal =
      Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * random());
    const v = (1 + c * normal) ** 3;
    if (
      v > 0 &&
      Math.log(random() || 1e-12) <
        0.5 * normal ** 2 + d - d * v + d * Math.log(v)
    ) {
      return (d * v * (random() || 1e-12) ** (1 / gammaK)) / gammaK;
    }
  }
}

/**
 * One adapter's minutes: 20 tries a minute and an error share of `share`. With `burstGammaK`, the
 * error rate is gamma-mixed by the hour (gammaK 0.5 gives about D = 1.5 a minute, near the founders'
 * 1.78), so errors come in bursts as the founders' `vendor.errors` do; without it, Poisson. A share
 * of a half or more is an outage, and an outage is not mixed.
 */
function vendorMinutes(input: {
  readonly minutes: number;
  readonly share: (index: number) => number;
  readonly seed: number;
  readonly burstGammaK?: number | undefined;
}) {
  const random = uniforms(input.seed);
  const out: MinuteCount[] = [];
  const gammaK = input.burstGammaK;
  let mix = 1;
  for (let index = 0; index < input.minutes; index += 1) {
    if (gammaK !== undefined && index % 60 === 0)
      mix = burstiness(random, gammaK);
    const trials = poisson(random, 20);
    const share = input.share(index);
    const events = Math.min(
      trials,
      poisson(random, trials * share * (share >= 0.5 ? 1 : mix))
    );
    out.push({ trials, events });
  }
  return out;
}

const restShare = 0.01;

/** The per-minute dispersion of errors, which the bootstrap is there for. */
function dispersion(minutes: readonly MinuteCount[]) {
  const counts = minutes.map((each) => each.events);
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  const variance =
    counts.reduce((sum, count) => sum + (count - mean) ** 2, 0) /
    (counts.length - 1);
  return variance / mean;
}

/** Walk the evaluator over `stream` after its first 28 days, and keep AL5's events. */
function walkAl5(
  stream: readonly MinuteCount[],
  from: number,
  lineOverride?: number
) {
  const history = stream.slice(0, from);
  const share = history.reduce(
    (sum, each) => ({ n: sum.n + each.trials, k: sum.k + each.events }),
    { n: 0, k: 0 }
  );
  const chart = vendorErrorChart(share, {
    factor: al5.baselineFactor,
    p1Cap: cusum.p1Cap,
    h: cusum.h,
  });
  if (!chart) throw new Error("No chart for the fixture's adapter.");
  const bootstrapped = bootstrapCusumLine({
    history,
    chart,
    windowMinutes: cusum.windowMinutes,
    blockMinutes: cusum.blockMinutes,
    replicates: cusum.replicates,
    windowFalseShare: cusum.windowFalseShare,
    floor: cusum.h,
    seed: 0x41_4c_35,
  });
  const line = lineOverride ?? bootstrapped;
  let states: readonly AlertState[] = [];
  const events: AlertEvent[] = [];
  for (let index = from; index < stream.length; index += 1) {
    const at = start + index * minute;
    const window = stream.slice(
      Math.max(0, index - cusum.windowMinutes + 1),
      index + 1
    );
    const lastTen = stream.slice(Math.max(0, index - 9), index + 1);
    const measure: AlertMeasure = {
      rule: "AL5",
      scope: "adapter:openai",
      errors: lastTen.reduce((sum, each) => sum + each.events, 0),
      calls: lastTen.reduce((sum, each) => sum + each.trials, 0),
      // The week-back windows' mean at rest, 20 tries a minute for ten minutes: the arm the chart
      // replaces from day 28, which on these streams pages on noise alone.
      baseline: restShare * 20 * 10,
      historyDays: 30,
      cusum: { perMinute: window, history: share, line },
    };
    const result = evaluateAlerts({
      rules,
      measures: [measure],
      states,
      now: at,
    });
    states = result.states;
    events.push(...result.events.filter((event) => event.rule === "AL5"));
  }
  return { events, line, chart };
}

const fired = (events: readonly AlertEvent[]) =>
  events.filter((event) => event.kind === "fired");

describe("AL5's CUSUM (DOP3)", () => {
  const historyMinutes = 28 * day;

  /** How long after `shiftAt` the first page came, in minutes; never, as infinity. */
  function delay(events: readonly AlertEvent[], shiftAt: number) {
    const first = fired(events).find((event) => event.severity === "page");
    return first === undefined
      ? Number.POSITIVE_INFINITY
      : (first.at - (start + shiftAt * minute)) / minute;
  }

  it("on steady errors keeps the nominal line, stays quiet, and finds a tripling within 130 minutes", () => {
    const quiet = vendorMinutes({
      minutes: historyMinutes + 3 * day,
      share: () => restShare,
      seed: 5,
    });
    expect(quiet.slice(historyMinutes).some((each) => each.events > 0)).toBe(
      true
    );
    const rest = walkAl5(quiet, historyMinutes);
    expect(rest.line).toBeLessThan(cusum.h + 1);
    expect(fired(rest.events)).toEqual([]);

    const shiftAt = historyMinutes + day;
    const shifted = vendorMinutes({
      minutes: shiftAt + 6 * 60,
      share: (index) => (index >= shiftAt ? 3 * restShare : restShare),
      seed: 5,
    });
    const found = delay(walkAl5(shifted, historyMinutes).events, shiftAt);
    // Never before the shift, and inside the plan's 130 minutes for a tripling (I1 section 5).
    expect(found).toBeGreaterThanOrEqual(0);
    expect(found).toBeLessThanOrEqual(130);

    const tenfold = vendorMinutes({
      minutes: shiftAt + 6 * 60,
      share: (index) => (index >= shiftAt ? 10 * restShare : restShare),
      seed: 5,
    });
    const tenfoldFound = delay(
      walkAl5(tenfold, historyMinutes).events,
      shiftAt
    );
    // And inside its 25 minutes for a tenfold rise.
    expect(tenfoldFound).toBeGreaterThanOrEqual(0);
    expect(tenfoldFound).toBeLessThanOrEqual(25);
  });

  it("on bursty errors raises its own line, where the nominal one would page on noise", () => {
    const stream = vendorMinutes({
      minutes: historyMinutes + 3 * day,
      share: () => restShare,
      seed: 5,
      burstGammaK: 0.5,
    });
    // Never vacuous: the stream is over-dispersed as `vendor.errors` is.
    expect(dispersion(stream)).toBeGreaterThan(1.3);
    const { events, line } = walkAl5(stream, historyMinutes);
    expect(line).toBeGreaterThan(cusum.h);
    expect(fired(events)).toEqual([]);
    // The same three days against the Poisson model's 9.5 page falsely: why the line is bootstrapped.
    expect(
      fired(walkAl5(stream, historyMinutes, cusum.h).events).length
    ).toBeGreaterThan(0);
  });

  // Lorden's trade on bursts: a line high enough to stay quiet on them is slower to cross. The
  // plan's bars are for steady errors; here the rise has to be found inside the chart's own window
  // (measured: 108 minutes on this seed, DOP3).
  it("on bursty errors still finds a tenfold rise inside the chart's window", () => {
    const shiftAt = historyMinutes + day;
    const stream = vendorMinutes({
      minutes: shiftAt + 6 * 60,
      share: (index) => (index >= shiftAt ? 10 * restShare : restShare),
      seed: 5,
      burstGammaK: 0.5,
    });
    const found = delay(walkAl5(stream, historyMinutes).events, shiftAt);
    expect(found).toBeGreaterThanOrEqual(0);
    expect(found).toBeLessThanOrEqual(cusum.windowMinutes);
  });

  it("pages on an outage through the share arm within minutes, whatever the chart says", () => {
    const outageAt = historyMinutes + 60;
    const stream = vendorMinutes({
      minutes: historyMinutes + 90,
      share: (index) => (index >= outageAt ? 0.9 : restShare),
      seed: 7,
      burstGammaK: 0.5,
    });
    const found = delay(walkAl5(stream, historyMinutes).events, outageAt);
    expect(found).toBeGreaterThanOrEqual(0);
    expect(found).toBeLessThanOrEqual(3);
  });
});

/** Made-up reply times: lognormal around a median, as a quarter hour's sample holds them. */
function replyTimes(random: () => number, median: number, count: number) {
  return Array.from({ length: count }, () => {
    const u1 = random() || 1e-12;
    const normal =
      Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * random());
    return median * Math.exp(0.35 * normal);
  }).toSorted((left, right) => left - right);
}

function percentile(sorted: readonly number[], share: number) {
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0
  );
}

function walkAl7(medianAt: (index: number) => number, minutes: number) {
  const random = uniforms(11);
  let states: readonly AlertState[] = [];
  const events: AlertEvent[] = [];
  for (let index = 0; index < minutes; index += 1) {
    const sample = replyTimes(random, medianAt(index), 60);
    const result = evaluateAlerts({
      rules,
      measures: [
        {
          rule: "AL7",
          scope: "target:tool_free_reply",
          targetMs: 2000,
          p50: percentile(sample, 0.5),
          p95: percentile(sample, 0.95),
          samples: sample.length,
        },
      ],
      states,
      now: start + index * minute,
    });
    states = result.states;
    events.push(...result.events.filter((event) => event.rule === "AL7"));
  }
  return events;
}

describe("AL7's percentiles (F22)", () => {
  it("stays quiet on noise around a met target", () => {
    expect(fired(walkAl7(() => 1700, 3 * day))).toEqual([]);
  });

  it("pages on a planted doubling of the median, and quotes the median", () => {
    const shiftAt = 600;
    const pages = fired(
      walkAl7((index) => (index >= shiftAt ? 3400 : 1700), 900)
    ).filter((event) => event.severity === "page");
    expect(pages.length).toBeGreaterThan(0);
    expect(pages[0]?.at).toBeGreaterThanOrEqual(start + shiftAt * minute);
    expect(pages[0]?.quoted).toBe("p50");
  });

  it("pages on a tail alone and quotes the 95th percentile", () => {
    const random = uniforms(13);
    let states: readonly AlertState[] = [];
    const events: AlertEvent[] = [];
    for (let index = 0; index < 120; index += 1) {
      const sample = replyTimes(random, 1700, 60);
      const tail = index >= 30;
      const result = evaluateAlerts({
        rules,
        measures: [
          {
            rule: "AL7",
            scope: "target:tool_free_reply",
            targetMs: 2000,
            p50: percentile(sample, 0.5),
            p95: tail ? 7000 : percentile(sample, 0.95),
            samples: sample.length,
          },
        ],
        states,
        now: start + index * minute,
      });
      states = result.states;
      events.push(...result.events.filter((event) => event.rule === "AL7"));
    }
    const page = fired(events).find((event) => event.severity === "page");
    expect(page?.quoted).toBe("p95");
    expect(page?.value).toBe(7000);
  });
});
