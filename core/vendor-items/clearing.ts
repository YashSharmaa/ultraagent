/**
 * Clearing what we made at a vendor (round 3d, decisions DVC1 to DVC4): when a recorded item is
 * due, what one delete's outcome means for it, when a failed one is tried again, and what the
 * report and the doctor say about what is still kept. Pure.
 *
 * "Deleted daily", the value the history attestation expects, means every item of ours is gone
 * from the vendor within a day of being made. The doctor allows twice that before it fails, so a
 * vendor's bad afternoon is retried and not paged, and a job that has stopped is caught the next
 * day (`overdueAfterMs`).
 *
 * Sound effects and songs are another matter (the sound round, SNA5): the vendor's API can neither
 * list nor delete them, and the operator's attestation accepts that they stay until someone clears
 * them by hand on its website. So they are `byHandKinds`: counted apart, never held against the
 * history attestation, and named in the operators' digest once there are many or they are old.
 */
import type { ForgetOutcome, VendorItemKind } from "../ports/vendor-items";

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** The kinds only someone in the vendor's account can clear, by hand on its website (SNA5). */
export const byHandKinds = [
  "sound",
  "music",
] as const satisfies readonly VendorItemKind[];
export type ByHandKind = (typeof byHandKinds)[number];

function clearedByHand(kind: VendorItemKind): kind is ByHandKind {
  return byHandKinds.some((one) => one === kind);
}

/** What "Deleted daily" promises: an item of ours is gone from the vendor within a day. */
export const clearWithinMs = 24 * hourMs;
/** Past this, an item still kept fails the doctor's check of the history attestation. */
export const overdueAfterMs = 48 * hourMs;

/** The attestation a vendor's clearing stands behind. */
function historyAttestationOf(vendor: string) {
  return vendor === "elevenlabs"
    ? "elevenlabs-history-cleared"
    : `${vendor} history`;
}

/** How the job paces itself. Every figure is from `vendorItems` in `config/settings.ts`. */
export interface ClearingLimits {
  /** How long after it is made an item is first deleted: the vendor writes it a moment later. */
  readonly settleMs: number;
  /** Before this age, "nothing by that id" means not written yet, and is tried again. */
  readonly absentAfterMs: number;
  /** The most items one run deletes. */
  readonly batch: number;
  /** The wait after a first failure, doubled after each one after it. */
  readonly retryBaseMs: number;
  /** The longest wait between tries. */
  readonly retryMostMs: number;
  /** How long a cleared item's row stays, for the report, before it goes too. */
  readonly keepClearedMs: number;
}

/** One recorded item as the job and the report read it. */
export interface RecordedItem {
  readonly kind: VendorItemKind;
  readonly ref: string | undefined;
  readonly madeAt: number;
  readonly attempts: number;
  readonly lastOutcome: ForgetOutcome | undefined;
}

/** The wait before the next try, after `attempts` tries that did not clear it. */
function retryAfterMs(attempts: number, limits: ClearingLimits) {
  const doubled = limits.retryBaseMs * 2 ** Math.max(0, attempts - 1);
  return Math.min(limits.retryMostMs, doubled);
}

/** What one delete's outcome does to an item. */
export type Clearing =
  | { readonly cleared: true; readonly how: "deleted" | "absent" | "by_hand" }
  | { readonly cleared: false; readonly nextTryAt: number };

/**
 * One delete's outcome, for an item of a given age that has now been tried `attempts` times. Only
 * a delete the vendor confirmed, or an old enough item it has nothing of, clears; everything else
 * stays recorded and kept, and is tried again.
 */
export function clearingOf(
  outcome: ForgetOutcome,
  input: {
    readonly ageMs: number;
    readonly attempts: number;
    readonly now: number;
  },
  limits: ClearingLimits
): Clearing {
  if (outcome === "deleted") return { cleared: true, how: "deleted" };
  if (outcome === "by_hand") return { cleared: true, how: "by_hand" };
  if (outcome === "absent" && input.ageMs >= limits.absentAfterMs) {
    return { cleared: true, how: "absent" };
  }
  // A kind nobody can delete by its id is looked at again only at the longest wait, so a run does
  // not spend itself on it; it stays kept, and the report counts it.
  const wait =
    outcome === "unsupported"
      ? limits.retryMostMs
      : retryAfterMs(input.attempts, limits);
  return { cleared: false, nextTryAt: input.now + wait };
}

/** One group of kept items: how many, how old the oldest, and why they are still there. */
interface KeptGroup {
  readonly kept: number;
  /** Kept with no id the vendor gave, so no job can delete them. */
  readonly withoutId: number;
  /** Kept whose last try said the vendor gives no way to delete them. */
  readonly undeletable: number;
  /** Kept whose last try failed, and will be tried again. */
  readonly failing: number;
  readonly oldestMadeAt: number | undefined;
  readonly oldestKind: VendorItemKind | undefined;
}

/** What is still kept at a vendor, from the record alone. */
export interface ClearingReport extends KeptGroup {
  readonly byKind: Readonly<Record<VendorItemKind, number>>;
  /** The kinds the job deletes by id (speech, transcripts, isolations): what the doctor checks. */
  readonly byJob: KeptGroup;
  /** Sound effects and songs, kept until someone clears them by hand on the vendor's website. */
  readonly byHand: {
    readonly kept: number;
    readonly oldestMadeAt: number | undefined;
  };
}

function keptGroup(kept: readonly RecordedItem[]): KeptGroup {
  let oldest: RecordedItem | undefined;
  for (const item of kept) {
    if (oldest === undefined || item.madeAt < oldest.madeAt) oldest = item;
  }
  return {
    kept: kept.length,
    withoutId: kept.filter((item) => item.ref === undefined).length,
    undeletable: kept.filter((item) => item.lastOutcome === "unsupported")
      .length,
    failing: kept.filter((item) => item.lastOutcome === "failed").length,
    oldestMadeAt: oldest?.madeAt,
    oldestKind: oldest?.kind,
  };
}

/** The report over the items still kept. */
export function clearingReport(kept: readonly RecordedItem[]): ClearingReport {
  const byKind: Record<VendorItemKind, number> = {
    speech: 0,
    transcript: 0,
    sound: 0,
    music: 0,
    isolation: 0,
  };
  for (const item of kept) byKind[item.kind] += 1;
  const byHand = keptGroup(kept.filter((item) => clearedByHand(item.kind)));
  return {
    ...keptGroup(kept),
    byKind,
    byJob: keptGroup(kept.filter((item) => !clearedByHand(item.kind))),
    byHand: { kept: byHand.kept, oldestMadeAt: byHand.oldestMadeAt },
  };
}

/** When the operators' digest names what is kept by hand. From `vendorItems.byHand` in settings. */
export interface ByHandLimits {
  readonly digestAtCount: number;
  readonly digestAtDays: number;
}

/** Sound effects and songs kept at the vendor, by count and the oldest's age in whole days. */
export interface KeptAtVendor {
  readonly count: number;
  readonly oldestDays: number;
}

/** What is kept by hand, as the digest and the note read it. */
export function keptAtVendorOf(
  report: ClearingReport,
  now: number
): KeptAtVendor {
  const { kept, oldestMadeAt } = report.byHand;
  return {
    count: kept,
    oldestDays:
      oldestMadeAt === undefined
        ? 0
        : Math.max(0, Math.floor((now - oldestMadeAt) / dayMs)),
  };
}

/**
 * The digest's line about what is kept by hand, once `digestAtCount` are kept or the oldest is
 * `digestAtDays` days old, and nothing before. Counts and days only.
 */
export function keptAtVendorLine(
  kept: KeptAtVendor,
  limits: ByHandLimits
): string | undefined {
  if (kept.count === 0) return undefined;
  if (
    kept.count < limits.digestAtCount &&
    kept.oldestDays < limits.digestAtDays
  )
    return undefined;
  return `• Kept at the audio vendor: ${String(kept.count)} sound effects and songs, oldest ${String(kept.oldestDays)} days. Clear them on its website, then pnpm ctl vendor-items cleared.`;
}

/** The same line from a report, for the digest and `pnpm ctl vendor-items`. */
export function byHandNote(
  report: ClearingReport,
  now: number,
  limits: ByHandLimits
): string | undefined {
  return keptAtVendorLine(keptAtVendorOf(report, now), limits);
}

function hoursText(ms: number) {
  return `${(ms / hourMs).toFixed(1)} hours`;
}

/**
 * The doctor's say on one vendor's clearing: nothing while every item of ours the job deletes is
 * younger than `overdueAfterMs`, and otherwise which attestation no longer holds and why. Sound
 * effects and songs are left out: no job can delete them, and the operator's attestation accepts
 * that they are cleared by hand (`byHandKinds`, SNA5), so they never fail the history attestation.
 */
export function overdueProblem(
  vendor: string,
  report: ClearingReport,
  now: number
): string | undefined {
  const group = report.byJob;
  if (group.oldestMadeAt === undefined) return undefined;
  const age = now - group.oldestMadeAt;
  if (age <= overdueAfterMs) return undefined;
  const attestation = historyAttestationOf(vendor);
  const why = [
    group.withoutId > 0
      ? `${String(group.withoutId)} came back with no id to delete them by`
      : undefined,
    group.undeletable > 0
      ? `${String(group.undeletable)} are of a kind its API cannot delete`
      : undefined,
    group.failing > 0
      ? `${String(group.failing)} failed their last try`
      : undefined,
  ].filter((part) => part !== undefined);
  return `Attestation "${attestation}" does not hold: ${String(group.kept)} items of ours are still kept at ${vendor}, the oldest (${group.oldestKind ?? "item"}) made ${hoursText(age)} ago, past the ${hoursText(overdueAfterMs)} the check allows${why.length > 0 ? `; ${why.join(", ")}` : ""}. pnpm ctl vendor-items says which; pnpm ctl vendor-items sweep deletes what can be deleted.`;
}
