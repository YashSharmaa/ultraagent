/**
 * The sign-up page's funnel (wave 7 leftover 13, design 6.8): how many opened the page, tapped its
 * button, were turned away there, proved their number from their own chat, and let the visit run
 * out. Counts of closed names only, from the metrics the page and the door already record
 * (`portal.view`, `portal.tap`, `portal.start_refused`, `portal.proof`, `portal.expired`), never
 * who. Read the same way by `pnpm ctl portal funnel` and the console's Sign-up page. Pure.
 */

export const funnelMetrics = [
  "portal.view",
  "portal.tap",
  "portal.start_refused",
  "portal.proof",
  "portal.expired",
] as const;

export interface FunnelCounts {
  readonly views: number;
  readonly taps: number;
  readonly refused: number;
  readonly proofs: number;
  readonly expired: number;
  /** Taps by the device the page saw: phone or desktop. */
  readonly tapsByDevice: Readonly<Record<string, number>>;
  /** Proofs by how they ended: bound, waitlisted or declined. */
  readonly proofsByOutcome: Readonly<Record<string, number>>;
  /** Proofs by the channel the number was proved on. */
  readonly proofsByChannel: Readonly<Record<string, number>>;
  /**
   * Some counts came from hourly rollups, or the window reached past the 35 days the points and
   * the hourly rollups are kept, so it was counted from the part still kept.
   */
  readonly estimated: boolean;
}

export interface FunnelStep {
  readonly step: "viewed" | "tapped" | "proved" | "let in";
  readonly count: number;
  /** Of the step before it, as a whole percentage; none for the first or when the one before is 0. */
  readonly ofPrevious?: number | undefined;
}

function share(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 100) : undefined;
}

/** The steps in order, each against the one before it. */
export function funnelSteps(counts: FunnelCounts): readonly FunnelStep[] {
  const letIn = counts.proofsByOutcome.bound ?? 0;
  return [
    { step: "viewed", count: counts.views },
    {
      step: "tapped",
      count: counts.taps,
      ofPrevious: share(counts.taps, counts.views),
    },
    {
      step: "proved",
      count: counts.proofs,
      ofPrevious: share(counts.proofs, counts.taps),
    },
    { step: "let in", count: letIn, ofPrevious: share(letIn, counts.proofs) },
  ];
}

/** The lines the command prints, and the console's caption, in the same words. */
export function funnelLines(counts: FunnelCounts) {
  const steps = funnelSteps(counts).map(
    ({ step, count, ofPrevious }) =>
      `${step.padEnd(8)} ${String(count).padStart(6)}${ofPrevious === undefined ? "" : `  (${String(ofPrevious)}% of the step before)`}`
  );
  const devices = Object.entries(counts.tapsByDevice)
    .map(([device, count]) => `${device} ${String(count)}`)
    .join(", ");
  const channels = Object.entries(counts.proofsByChannel)
    .map(([channel, count]) => `${channel} ${String(count)}`)
    .join(", ");
  return [
    ...steps,
    `turned away at the page ${String(counts.refused)}, ran out before a message ${String(counts.expired)}`,
    ...(devices === "" ? [] : [`taps by device: ${devices}`]),
    ...(channels === "" ? [] : [`proofs by channel: ${channels}`]),
    ...(counts.estimated
      ? [
          "(an estimate: some counts may be from hourly rollups, and this count reads nothing older than 35 days)",
        ]
      : []),
  ];
}
