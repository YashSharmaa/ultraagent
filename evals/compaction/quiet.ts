/**
 * Who waits behind a summary (CX-QUIET-COMPACT, decision CS4): one conversation's messages
 * replayed through the channel's two ways of starting a compaction, as a turn ends or once the
 * conversation has been quiet, with the framework queueing whatever arrives while a summary is
 * written. It reads only times, never a word, so the founders' own gaps between messages can go
 * through it as they are (timestamps only) beside the bursty model's.
 *
 * The rule it replays is the channel's (`agent/lib/messaging/channel.ts`): `soon` waits out the
 * quiet spell, a newer message stands it down and its own turn asks again as it ends, and `now`
 * (the cap, where one more turn with a full-size tool result could take the framework past its
 * own line) goes at once. What was said grows by what each turn adds, and the lines are read
 * against it (`core/turn/compaction.ts`): in tokens for a replay, or in turns for the model, where
 * every turn adds one and the usual line comes `soonAt` turns after a compaction.
 */

export type QuietPolicy = "at_once" | "quiet";

interface QuietReplayInput {
  /** When each of their messages arrived, in order, epoch ms. One conversation. */
  readonly arrivals: readonly number[];
  /** From a message to its turn's end, ms. */
  readonly turnMs: number;
  /** How long a summary takes to write, ms (t_c). */
  readonly summaryMs: number;
  /** What the turn at this place in the conversation adds to what was said. */
  readonly growth: (turn: number) => number;
  /** What was said once a summary has replaced it: the summary and what it keeps after it. */
  readonly afterSummary: number;
  /** The usual line, where a turn's end asks for a compaction. */
  readonly soonAt: number;
  /** The cap: past it one more turn could take the framework over its own line. */
  readonly capAt: number;
  /** The framework's own line, where it compacts inside a turn while they wait. */
  readonly lineAt: number;
  readonly policy: QuietPolicy;
  /** How long the conversation must be quiet first, under `quiet`. */
  readonly quietMs: number;
}

interface QuietReplayResult {
  readonly turns: number;
  /** Turns whose message arrived while a summary was being written, so waited behind it. */
  readonly waited: number;
  /** Which turns those were, by their place in the conversation. */
  readonly waitedTurns: readonly number[];
  /** How long they waited in all, ms. */
  readonly waitedMs: number;
  readonly compactions: number;
  /** Turns that ran past the framework's own line, where it compacts while they wait. */
  readonly pastTheLine: number;
}

/** One conversation, replayed. Deterministic: the same times give the same result. */
export function replayQuiet(input: QuietReplayInput): QuietReplayResult {
  let said = input.afterSummary;
  let busyUntil = Number.NEGATIVE_INFINITY;
  let pendingAt: number | undefined;
  const waitedTurns: number[] = [];
  let waitedMs = 0;
  let compactions = 0;
  let pastTheLine = 0;
  const compactAt = (at: number) => {
    busyUntil = at + input.summaryMs;
    compactions += 1;
    said = input.afterSummary;
  };
  for (const [turn, arrival] of input.arrivals.entries()) {
    if (pendingAt !== undefined) {
      // The spell ran out before this message: the summary started then. Otherwise this message
      // stood it down, and its own turn asks again as it ends.
      if (pendingAt <= arrival) compactAt(pendingAt);
      pendingAt = undefined;
    }
    let start = arrival;
    if (arrival < busyUntil) {
      waitedTurns.push(turn);
      waitedMs += busyUntil - arrival;
      start = busyUntil;
    }
    said += input.growth(turn);
    if (said > input.lineAt) {
      // Over the line mid-turn: the framework compacts with them waiting on it.
      pastTheLine += 1;
      compactions += 1;
      said = input.afterSummary;
    }
    const settled = start + input.turnMs;
    const now = said >= input.capAt;
    const soon = said >= input.soonAt;
    if (now || (soon && input.policy === "at_once")) compactAt(settled);
    else if (soon) pendingAt = settled + input.quietMs;
  }
  return {
    turns: input.arrivals.length,
    waited: waitedTurns.length,
    waitedTurns,
    waitedMs,
    compactions,
    pastTheLine,
  };
}

/** Results added across conversations. Which turns waited stays with each conversation. */
export function totalOf(results: readonly QuietReplayResult[]) {
  return results.reduce(
    (sum, one) => ({
      turns: sum.turns + one.turns,
      waited: sum.waited + one.waited,
      waitedMs: sum.waitedMs + one.waitedMs,
      compactions: sum.compactions + one.compactions,
      pastTheLine: sum.pastTheLine + one.pastTheLine,
    }),
    { turns: 0, waited: 0, waitedMs: 0, compactions: 0, pastTheLine: 0 }
  );
}

/** A seeded generator, so a run of the model is the same run every time (mulberry32). */
export function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Bursty arrivals, the context review's model: after each turn ends, the next
 * message comes within the burst with probability `burstShare`, after an exponential gap of mean
 * `burstGapMs`, and otherwise after a long gap (hours, mean `longGapMs`). Gaps run from a turn's
 * end, as the model's P(wait) = π_b·(1 − e^(−t_c/μ_b)) reads them.
 */
export function burstyArrivals(input: {
  readonly turns: number;
  readonly burstShare: number;
  readonly burstGapMs: number;
  readonly longGapMs: number;
  readonly turnMs: number;
  readonly random: () => number;
}) {
  const arrivals: number[] = [];
  let at = 0;
  for (let turn = 0; turn < input.turns; turn += 1) {
    arrivals.push(at);
    const mean =
      input.random() < input.burstShare ? input.burstGapMs : input.longGapMs;
    at += input.turnMs - mean * Math.log(1 - input.random());
  }
  return arrivals;
}
