/**
 * A cap per person per day, and a few at once (the speed design's section 6; decision
 * SXS2-S1-3): what a read ahead may start within, from counts its caller keeps and the limits in
 * `speculation` (`config/settings.ts`). Pure: the counts come in, a closed code comes out where a
 * cap stops it. A person near their spend ceiling, or at it, reads nothing ahead.
 */
import type { SpendState } from "../../telemetry/spend";

export const speculationCaps = [
  "reads_day",
  "paid_day",
  "micros_day",
  "person_at_once",
  "process_at_once",
  "turn_reads",
  "turn_pages",
  "spend",
] as const;
type SpeculationCap = (typeof speculationCaps)[number];

/** What has been read ahead so far: today for the person, now at once, and in this turn. */
export interface SpeculationLoad {
  readonly readsToday: number;
  readonly paidToday: number;
  readonly microsToday: number;
  readonly personAtOnce: number;
  readonly processAtOnce: number;
  readonly turnReads: number;
  readonly turnPages: number;
}

export interface SpeculationLimits {
  readonly readsPerDay: number;
  readonly paidReadsPerDay: number;
  readonly microsPerDay: number;
  readonly atOncePerPerson: number;
  readonly atOncePerProcess: number;
  readonly readsPerTurn: number;
  readonly nextPagesPerTurn: number;
}

/** The first cap one more read ahead would pass, or nothing where it may start. */
export function speculationCappedBy(input: {
  readonly load: SpeculationLoad;
  readonly limits: SpeculationLimits;
  /** Whether a vendor bills us for this one. */
  readonly paid: boolean;
  /** Whether it is the next page of a search rather than a first read. */
  readonly nextPage: boolean;
  readonly spend: SpendState;
}): SpeculationCap | undefined {
  const { load, limits } = input;
  if (input.spend !== "ok") return "spend";
  if (load.readsToday >= limits.readsPerDay) return "reads_day";
  if (input.paid && load.paidToday >= limits.paidReadsPerDay) {
    return "paid_day";
  }
  if (input.paid && load.microsToday >= limits.microsPerDay) {
    return "micros_day";
  }
  if (load.personAtOnce >= limits.atOncePerPerson) return "person_at_once";
  if (load.processAtOnce >= limits.atOncePerProcess) return "process_at_once";
  if (input.nextPage) {
    return load.turnPages >= limits.nextPagesPerTurn ? "turn_pages" : undefined;
  }
  return load.turnReads >= limits.readsPerTurn ? "turn_reads" : undefined;
}
