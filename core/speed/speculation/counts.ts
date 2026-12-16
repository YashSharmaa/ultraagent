/**
 * The codes the held-read store and the reads done ahead are counted by (decision SXS2-S1-4), each
 * a closed list `core/telemetry/counters.ts` holds every label to. Counts, times and codes only:
 * never a query, an address, an account or what was read.
 */
import { speculationCaps } from "./caps";
import { speculationHolds } from "./holds";

/** What the store keeps, as `read.cache`'s `kind`. A page's is counted only as it is dropped. */
export const heldStoreKinds = [
  "search",
  "page",
  "calendar",
  "free_busy",
  "mail",
  // A place's forecast (step S2).
  "forecast",
] as const;
export type HeldStoreKind = (typeof heldStoreKinds)[number];

/** The connections whose reads a disconnect, a push or a write drops alone. */
export type HeldConnection = "calendar" | "mail";

/** How a person's own read was served (`read.cache`'s `outcome`): kept, on its way, read, or a drop. */
export const readCacheOutcomes = ["hit", "joined", "miss", "dropped"] as const;

/**
 * What drops kept reads: a write through the account, a mailbox's push, and the person's own
 * request, a forget, a disconnect or an erasure.
 */
type HeldDropReasons = readonly [
  "write",
  "ping",
  "forget",
  "disconnect",
  "erasure",
];
export type HeldDropReason = HeldDropReasons[number];

/**
 * The drops counted (`read.cache`'s `reason`): a write's and a push's. A drop the person's own
 * request caused is one person's request, like a rights request, so it is no count, as
 * `forget.rows` is served nowhere.
 */
export const countedDropReasons = [
  "write",
  "ping",
] as const satisfies readonly HeldDropReason[];

/**
 * What came of a read ahead (`speculation.outcome`'s `outcome`): taken by a call of theirs for its
 * own use (since EVA11 no read ahead goes in the turn's note), left untaken past its time, pushed
 * out by newer reads or dropped, refused before it started, failed, or not needed, since the same
 * read was kept or on its way already.
 */
export const speculationOutcomes = [
  "used_reuse",
  "expired",
  "evicted",
  "dropped",
  "refused",
  "failed",
  "skipped",
] as const;

/**
 * Why a read ahead was refused (`speculation.outcome`'s `reason`): the switch, the kind's own
 * switch, a typed question below its bar, a plane that could not be read, an account they have not
 * connected, a sign-in due for renewal, which a read ahead never renews (SXS2-S1-6), the gated port
 * or the gate itself, a hold, or a cap.
 */
export const speculationRefusals = [
  "off",
  "kind_off",
  "below_bar",
  // The kind the typed question named has no request to make from their message: no place, not
  // one plain question of their own, no clock to read a day on (step S2).
  "no_arguments",
  "unreadable",
  "not_connected",
  "renewal",
  "port",
  ...speculationHolds,
  ...speculationCaps,
] as const;
export type SpeculationRefusal = (typeof speculationRefusals)[number];

/**
 * The band a chance falls in, for `triage.first_read` (step S2): its tenth, `0.0` to `0.9`, a
 * chance of 1 in the top band. A release reads the fifth part's calibration from these, per kind.
 */
export const chanceBands = [
  "0.0",
  "0.1",
  "0.2",
  "0.3",
  "0.4",
  "0.5",
  "0.6",
  "0.7",
  "0.8",
  "0.9",
] as const;

export function chanceBandOf(chance: number): (typeof chanceBands)[number] {
  const tenth = Number.isFinite(chance)
    ? Math.min(9, Math.max(0, Math.floor(chance * 10)))
    : 0;
  return chanceBands[tenth] ?? "0.0";
}

/** What `triage.first_read`'s `kind` holds: a kind the part named likeliest, or none. */
export const firstReadNamed = [
  "weather",
  "public_lookup",
  "calendar_day",
  "calendar_free",
  "none",
] as const;
