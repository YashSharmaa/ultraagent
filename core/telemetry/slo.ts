/**
 * The speed targets of docs/architecture.md section 6, as data, so `pnpm ctl slo` compares
 * against the contract and not against a second copy of it. Each is a p50 on a warm path, and a
 * target may carry a bar on its tail at the same line (SPEED-CERT, decision SS1).
 *
 * A verdict is a certificate from exact counts, never a percentile read off a histogram: how many
 * samples were at or under the target, of how many, in each hour. "Certified" needs the bar to hold
 * at 95% by an exact binomial test, and "missed" needs it to fail at 95%; anything between is
 * "undecided", and a sample too small to ever carry the bar is "not_enough". Neither of those two
 * is ever read as met (AGENTS.md: never mark a goal met while we are below it).
 */
import { binomialAtLeast, binomialCdf } from "./binomial";
import type {
  MetricLabels,
  MetricName,
  SpanName,
  SpanOutcome,
} from "../ports/telemetry";

export interface SloTarget {
  readonly id: string;
  readonly what: string;
  readonly metric: MetricName;
  readonly labels: MetricLabels;
  /** At the 50th percentile, in the metric's own unit. */
  readonly targetP50: number;
  readonly unit: "ms" | "s";
  /**
   * A bar on the tail at the same line, read off the same exact counts: at least `share` of the
   * samples at or under `targetP50` (0.9 is a p90). `gates` says whether a miss fails `pnpm ctl
   * slo`, or is reported beside the bar that does (SPEED-CERT).
   */
  readonly tail?:
    | { readonly share: number; readonly gates: boolean }
    | undefined;
}

export const sloTargets: readonly SloTarget[] = [
  {
    id: "typing",
    what: "Typing or read signal after webhook",
    metric: "presence.latency",
    labels: {},
    targetP50: 150,
    unit: "ms",
  },
  {
    id: "reaction",
    what: "Reaction after webhook",
    metric: "reaction.latency",
    labels: {},
    targetP50: 500,
    unit: "ms",
  },
  {
    id: "tool_free_reply",
    what: "Tool-free reply fully delivered",
    metric: "turn.delivered",
    labels: { kind: "tool_free" },
    targetP50: 2000,
    unit: "ms",
    // The last bubble's p90, reported beside the first bubble's, which is the founders' target.
    tail: { share: 0.9, gates: false },
  },
  {
    // The founders' p90 under 2 s, on the first bubble (SPEED-CERT): webhook to the first bubble
    // landing. A reply of several bubbles that the channel cannot time one by one is counted at
    // its last, which can only overstate it.
    id: "tool_free_first_bubble",
    what: "Tool-free reply's first bubble delivered",
    metric: "turn.first_bubble",
    labels: { kind: "tool_free" },
    targetP50: 2000,
    unit: "ms",
    tail: { share: 0.9, gates: true },
  },
  {
    id: "voice_reply",
    what: "Voice note to a tool-free reply",
    metric: "turn.delivered",
    labels: { kind: "voice" },
    targetP50: 3500,
    unit: "ms",
  },
  {
    id: "one_tool_reply",
    what: "One-tool reply fully delivered, plus the tool's own time",
    metric: "turn.delivered_beside_tools",
    labels: { kind: "one_tool" },
    targetP50: 5000,
    unit: "ms",
  },
  {
    id: "background_silence",
    what: "Background job with no news",
    metric: "job.silence_seconds",
    labels: {},
    targetP50: 60,
    unit: "s",
  },
];

/**
 * Objectives counted as good against total, so a burn rate is exact (observability plan 3.5).
 * `turn_ok` is counted from the same `turn` spans the status page's messaging component reads
 * (`core/status/model.ts`), so the public page and the alert can never disagree: a turn is good
 * unless it failed. Its level is the founders' to set, and 99% is the suggestion.
 */
export interface AvailabilityTarget {
  readonly id: string;
  readonly what: string;
  readonly span: SpanName;
  /** Outcomes that count against it. A refusal by policy is not a fault. */
  readonly bad: readonly SpanOutcome[];
  readonly objective: number;
}

export const availabilityTargets: readonly AvailabilityTarget[] = [
  {
    id: "turn_ok",
    what: "Turns that did not fail",
    span: "turn",
    bad: ["failed"],
    objective: 0.99,
  },
];

/** One sample is good for a latency target when it is at or under the target. */
export function goodForTarget(target: SloTarget, value: number) {
  return value <= target.targetP50;
}

/** Whether a point is one this target measures: its name, and every label the target names. */
export function pointMatchesTarget(
  target: SloTarget,
  point: {
    readonly name: string;
    readonly labels: Readonly<Record<string, string | undefined>>;
  }
) {
  return (
    point.name === target.metric &&
    Object.entries(target.labels).every(
      ([label, value]) => point.labels[label] === value
    )
  );
}

export interface SloSample {
  readonly count: number;
  readonly p50: number | undefined;
}

export type SloVerdict = "met" | "missed" | "no_data";

/**
 * The old reading, a p50 off merged histograms against the target, "met" from one sample. It reads
 * "met" at any count and judges the 2,000 ms target at its bucket's edge, 2,048 ms
 * (telemetry-privacy I6). Nothing shows it any more: `pnpm ctl slo`, the operator API, the
 * dashboard and `/ops/slo` all read `certifyTarget` (decision B2X4). It stays as the "before" the
 * certificate's tests measure its false "met" against.
 */
export function sloVerdict(target: SloTarget, sample: SloSample): SloVerdict {
  if (sample.count === 0 || sample.p50 === undefined) return "no_data";
  return sample.p50 <= target.targetP50 ? "met" : "missed";
}

// The certificate (SPEED-CERT) ---------------------------------------------------------------

/** One block of exact counts: samples at or under a target, of how many, in one hour. */
export interface SloBlock {
  readonly good: number;
  readonly total: number;
}

export type SloCertificateVerdict =
  | "certified"
  | "missed"
  | "undecided"
  | "not_enough"
  | "no_data";

/** One bar's reading, with everything a person needs to check it by hand. */
export interface SloCertificate {
  readonly verdict: SloCertificateVerdict;
  /** The share the bar asks for at or under the target: 0.5 for a median, 0.9 for a p90. */
  readonly share: number;
  readonly good: number;
  readonly total: number;
  /** Hour blocks with any sample in them. */
  readonly blocks: number;
  /** How much the blocks' clustering shrinks the sample (Kish's design effect), at least 1. */
  readonly designEffect: number;
  /** The sample the test ran on once clustering is counted, rounded down. */
  readonly effectiveTotal: number;
  /** The fewest samples that could ever carry this bar: 5 for a median, 29 for a p90, 59 for a p95. */
  readonly minRuns: number;
}

/** One-sided, in each direction: certified at 95%, missed at 95%. */
const certificateAlpha = 0.05;

/**
 * The fewest samples at which this bar could be certified at all: the smallest n with
 * shareⁿ ≤ α, since n of n at or under the line is the best a sample can do (order statistics,
 * evaluation-science ES8). A p90 needs 29 and a p95 59; no sample of 20 can say a p90 is under.
 */
export function minRunsFor(share: number, alpha = certificateAlpha) {
  if (!(share > 0 && share < 1) || !(alpha > 0 && alpha < 1)) {
    throw new RangeError(
      "A bar's share and its α are each strictly between 0 and 1."
    );
  }
  let runs = 1;
  while (share ** runs > alpha) runs += 1;
  return runs;
}

/**
 * Kish's design effect from the blocks: the between-block variance of the share at or under the
 * line (the ratio estimator's, with B/(B − 1)) over the binomial's. Slowness comes in runs, not
 * call by call (F7: 24 of 34 messages in one 20-minute slowdown), so 200 turns in clustered hours
 * certify like fewer. At least 1, because a sample never says more than independent turns would;
 * 1 where a single block, or an all-good or all-bad sample, leaves nothing to measure it by.
 */
export function designEffectOf(blocks: readonly SloBlock[]) {
  const used = blocks.filter((block) => block.total > 0);
  const total = used.reduce((sum, block) => sum + block.total, 0);
  const good = used.reduce((sum, block) => sum + block.good, 0);
  if (used.length < 2 || total === 0) return 1;
  const share = good / total;
  if (share === 0 || share === 1) return 1;
  const spread = used.reduce(
    (sum, block) => sum + (block.good - share * block.total) ** 2,
    0
  );
  const between = (used.length / (used.length - 1)) * (spread / total ** 2);
  const binomial = (share * (1 - share)) / total;
  return Math.max(1, between / binomial);
}

/**
 * Whether at least `share` of samples sit at or under the line, from exact counts by block. An
 * exact binomial test each way (Clopper and Pearson, 1934), on the sample the design effect leaves,
 * rounded each way so the rounding never helps a verdict: certified when P(Bin(n, share) ≥ good)
 * ≤ α, missed when P(Bin(n, share) ≤ good) ≤ α, else undecided. For a median this is the sign test.
 * Below `minRunsFor(share)` effective samples it is "not_enough" either way: a sample that could
 * not certify the bar if every sample met it does not carry a verdict on it.
 */
export function certifyShare(
  blocks: readonly SloBlock[],
  share: number,
  alpha = certificateAlpha
): SloCertificate {
  for (const block of blocks) {
    if (
      !Number.isInteger(block.good) ||
      !Number.isInteger(block.total) ||
      block.good < 0 ||
      block.good > block.total
    ) {
      throw new RangeError("A block holds whole counts, good at most total.");
    }
  }
  const minRuns = minRunsFor(share, alpha);
  const good = blocks.reduce((sum, block) => sum + block.good, 0);
  const total = blocks.reduce((sum, block) => sum + block.total, 0);
  const used = blocks.filter((block) => block.total > 0).length;
  const base = { share, good, total, blocks: used, minRuns };
  if (total === 0) {
    return { ...base, verdict: "no_data", designEffect: 1, effectiveTotal: 0 };
  }
  const designEffect = designEffectOf(blocks);
  const effectiveTotal = Math.floor(total / designEffect);
  if (effectiveTotal < minRuns) {
    return { ...base, verdict: "not_enough", designEffect, effectiveTotal };
  }
  // For the certificate: fewer good and more samples. For a miss: more good and fewer samples.
  const certifiedOn = {
    good: Math.floor(good / designEffect),
    total: Math.ceil(total / designEffect),
  };
  const missedOn = {
    good: Math.min(effectiveTotal, Math.ceil(good / designEffect)),
    total: effectiveTotal,
  };
  const verdict: SloCertificateVerdict =
    binomialAtLeast(certifiedOn.good, certifiedOn.total, share) <= alpha
      ? "certified"
      : binomialCdf(missedOn.good, missedOn.total, share) <= alpha
        ? "missed"
        : "undecided";
  return { ...base, verdict, designEffect, effectiveTotal };
}

/** A target's median bar, and its tail bar where it has one, from the same counts. */
export interface TargetCertificate {
  readonly target: SloTarget;
  readonly median: SloCertificate;
  readonly tail?: SloCertificate | undefined;
}

export function certifyTarget(
  target: SloTarget,
  blocks: readonly SloBlock[]
): TargetCertificate {
  return {
    target,
    median: certifyShare(blocks, 0.5),
    tail: target.tail ? certifyShare(blocks, target.tail.share) : undefined,
  };
}

/**
 * Whether a target fails `pnpm ctl slo`: a miss on its median, or on a tail that gates. Only a
 * miss fails it. "Undecided" and "not_enough" don't, and neither reads as met: they print as
 * what they are, with their n.
 */
export function targetMissed(certificate: TargetCertificate) {
  return (
    certificate.median.verdict === "missed" ||
    (certificate.target.tail?.gates === true &&
      certificate.tail?.verdict === "missed")
  );
}

/**
 * A target's one word: missed when it fails; certified only when every bar that gates it is;
 * otherwise what holds it back, the tail first, since a tail needs the larger sample.
 */
export function targetVerdict(
  certificate: TargetCertificate
): SloCertificateVerdict {
  if (targetMissed(certificate)) return "missed";
  const gating = [
    ...(certificate.target.tail?.gates === true && certificate.tail
      ? [certificate.tail]
      : []),
    certificate.median,
  ];
  return (
    gating.find((bar) => bar.verdict !== "certified")?.verdict ?? "certified"
  );
}

/** One bar's reading in a line: "certified (31 of 33 at or under, 2 hours)". */
export function certificateShown(certificate: SloCertificate) {
  const counted = `${String(certificate.good)} of ${String(certificate.total)} at or under`;
  const hours =
    certificate.blocks === 1 ? "1 hour" : `${String(certificate.blocks)} hours`;
  const clustered =
    certificate.designEffect > 1
      ? `, counted as ${String(certificate.effectiveTotal)} for clustering`
      : "";
  const floor =
    certificate.verdict === "not_enough"
      ? `, a bar here needs ${String(certificate.minRuns)}`
      : "";
  return `${certificate.verdict.replace("_", " ")} (${counted}, ${hours}${clustered}${floor})`;
}
