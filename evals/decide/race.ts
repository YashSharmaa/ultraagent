/**
 * The crisis race, measured rather than modelled (`SEC-CRISIS-READ` a; decisions CR15 and BY5).
 * A split `eval:decide` run keeps each half's time from when both were asked, as a turn asks them.
 * Read through the turn's own limits, each message either starts its turn read for danger or not:
 *
 * - as it was (v0.14.1): both halves joined, by `triageRaceMs`, or `safetyWaitMs` on a message with
 *   a word that could matter;
 * - as it is: then the half that asks danger and age on its own, by `safetyRaceMs` (still
 *   `safetyWaitMs` on such a word).
 *
 * The second step adds a wait only where both halves missed the first and the half that asks came
 * in after it: up to `safetyRaceMs − triageRaceMs`, never more. Times only: no words are kept.
 */
import { mayBeAboutTheirAge } from "@core/safety/age";
import { soundsLikeItCouldMatter } from "@core/safety/crisis";
import { safetyRaceMs, safetyWaitMs, triageRaceMs } from "@core/turn/triage";
import { exactInterval } from "../stats/binomial";
import { quantileShown, sampleQuantile } from "../stats/quantile";

/** One message's two halves, each in ms from when both were asked. */
interface HalfTimes {
  readonly raced: number;
  readonly later: number;
}

export interface RacedMessage {
  readonly halves: HalfTimes;
  /** The words, read only for whether one could matter, which buys the longer wait. */
  readonly words: string;
}

/** As `worthASafetyRead` reads a burst: a word that could matter, or one about their age. */
export function buysTheLongerWait(words: string) {
  return soundsLikeItCouldMatter(words) || mayBeAboutTheirAge(words);
}

/** Whether the turn went on before it held a danger reading, and how long it waited for one. */
export function raceFor(message: RacedMessage) {
  const worth = buysTheLongerWait(message.words);
  const { raced, later } = message.halves;
  const joined = Math.max(raced, later);
  const first = worth ? safetyWaitMs : triageRaceMs;
  const alone = worth ? safetyWaitMs : safetyRaceMs;
  const joinedLate = joined > first;
  return {
    worth,
    unreadBefore: joinedLate,
    unreadNow: joinedLate && raced > alone,
    // Before, a late join went on at `first`. Now it waits on for the half that asks, to `alone`.
    addedMs: joinedLate ? Math.max(0, Math.min(raced, alone) - first) : 0,
  };
}

const share = (k: number, n: number) => {
  const { low, high } = exactInterval(k, n);
  return { k, n, share: n === 0 ? 0 : k / n, low, high };
};

/** The share unread before and now, with exact intervals, and the mean wait added with its bound. */
export function raceSummary(messages: readonly RacedMessage[]) {
  const read = messages.map(raceFor);
  const added = read.map(({ addedMs }) => addedMs);
  const n = added.length;
  const mean = n === 0 ? 0 : added.reduce((sum, ms) => sum + ms, 0) / n;
  const variance =
    n < 2 ? 0 : added.reduce((sum, ms) => sum + (ms - mean) ** 2, 0) / (n - 1);
  const halfWidth = n === 0 ? 0 : 1.959963984540054 * Math.sqrt(variance / n);
  const waited = added.filter((ms) => ms > 0).length;
  // No message waits more than the gap, so the mean is at most the share that waits times the gap:
  // an exact bound that holds where the normal one cannot, as when no message waited at all.
  const byTheGap =
    exactInterval(waited, n).high * (safetyRaceMs - triageRaceMs);
  const raced = messages.map(({ halves }) => halves.raced);
  const joined = messages.map(({ halves }) =>
    Math.max(halves.raced, halves.later)
  );
  return {
    n,
    withAWord: read.filter(({ worth }) => worth).length,
    unreadBefore: share(read.filter((one) => one.unreadBefore).length, n),
    unreadNow: share(read.filter((one) => one.unreadNow).length, n),
    addedMs: {
      mean,
      low: Math.max(0, mean - halfWidth),
      high: Math.max(mean + halfWidth, byTheGap),
      waited,
    },
    racedMs: {
      p50: sampleQuantile(raced, 0.5),
      p90: sampleQuantile(raced, 0.9),
    },
    joinedMs: {
      p50: sampleQuantile(joined, 0.5),
      p90: sampleQuantile(joined, 0.9),
    },
  };
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

/** The summary in lines, every share with its n and exact interval. */
export function raceReport(summary: ReturnType<typeof raceSummary>) {
  const line = (name: string, one: ReturnType<typeof share>) =>
    `${name}: ${String(one.k)} of ${String(one.n)} = ${percent(one.share)} [${percent(one.low)}, ${percent(one.high)}]`;
  return [
    `The crisis race on ${String(summary.n)} messages (${String(summary.withAWord)} with a word that buys ${String(safetyWaitMs)} ms)`,
    line(
      "Unread at turn start, both halves joined (v0.14.1)",
      summary.unreadBefore
    ),
    line(
      "Unread at turn start, the half that asks alone (now)",
      summary.unreadNow
    ),
    `Wait the second step adds: mean ${summary.addedMs.mean.toFixed(1)} ms, 95% [${summary.addedMs.low.toFixed(1)}, ${summary.addedMs.high.toFixed(1)}], on ${String(summary.addedMs.waited)} of ${String(summary.n)} messages`,
    `The half that asks: p50 ${quantileShown(summary.racedMs.p50, summary.n)} ms, p90 ${quantileShown(summary.racedMs.p90, summary.n)} ms; both joined: p50 ${quantileShown(summary.joinedMs.p50, summary.n)} ms, p90 ${quantileShown(summary.joinedMs.p90, summary.n)} ms`,
  ];
}
