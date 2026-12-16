/**
 * What a status read changes, and what is worth saying (decisions TR5 and TR6). A delay of a
 * quarter of an hour or more is said, and said again only when it moves by another quarter; a
 * cancellation and a diversion are said once; a new gate is said where one was known before; a
 * flight that is on time again after a delay that was said is said to be. A delay of two hours or
 * more, or a cancellation, brings a card of other flights that day, once a leg. A connection is at
 * risk when the delayed flight now lands less than an hour before the next one leaves. Every line
 * cites the page and the time it was read. Pure.
 */
import { tripLimits } from "./model";
import type { LegStatus, LegTold, TripLeg } from "./model";
import type { StatusRead } from "./status";
import { arrivesAt, departsAt } from "./time";

const minuteMs = 60_000;

/** One thing worth saying about a leg, in the order a line says them. */
export type StatusNews =
  | { readonly kind: "cancelled" }
  | { readonly kind: "diverted" }
  | {
      readonly kind: "delayed";
      readonly delayMinutes: number;
      /** "HH:MM" it now leaves, where the page said. */
      readonly departs?: string | undefined;
    }
  | { readonly kind: "back_on_time"; readonly departs?: string | undefined }
  | {
      readonly kind: "gate";
      readonly gate: string;
      readonly was?: string | undefined;
    }
  | {
      readonly kind: "connection";
      /** The next leg, by its place in the trip. */
      readonly next: number;
      /** How long they would have to change planes now, in minutes; under zero, it has gone. */
      readonly minutes: number;
    };

export interface StatusJudgement {
  /** The read, as the trip keeps it. */
  readonly status: LegStatus;
  /** What has been said of the leg, with this read's news in it. */
  readonly told: LegTold;
  readonly news: readonly StatusNews[];
  /** A card of other flights goes with the news. */
  readonly card: boolean;
}

/** One read of one leg, against what was said of it before. */
export function judgeStatus(input: {
  readonly legs: readonly TripLeg[];
  readonly index: number;
  readonly read: Extract<StatusRead, { outcome: "read" }>;
  readonly told: LegTold | undefined;
  readonly site: string;
  readonly now: number;
  /** Their own zone, for an airport we do not know. */
  readonly zone: string;
}): StatusJudgement | undefined {
  const leg = input.legs[input.index];
  if (!leg) return undefined;
  const { read } = input;
  const before = input.told ?? {};
  const told: LegTold = { ...before };
  const news: StatusNews[] = [];
  const status: LegStatus = {
    state: read.state,
    readAt: input.now,
    site: input.site.slice(0, 80),
  };
  // Each only where the page said it, so a gap never reads as a value.
  if (read.departs !== undefined) status.departs = read.departs;
  if (read.delayMinutes !== undefined) status.delayMinutes = read.delayMinutes;
  if (read.gate !== undefined) status.gate = read.gate;
  if (read.terminal !== undefined) status.terminal = read.terminal;
  let card = false;
  if (read.state === "cancelled") {
    if (before.cancelled !== true) {
      news.push({ kind: "cancelled" });
      told.cancelled = true;
    }
    if (before.card !== true) {
      card = true;
      told.card = true;
    }
    return { status, told, news, card };
  }
  // A diversion is said once, as a cancellation is; a card of flights is no help in the air.
  if (read.state === "diverted" && before.diverted !== true) {
    news.push({ kind: "diverted" });
    told.diverted = true;
  }
  const delay = read.delayMinutes ?? 0;
  const said = before.delayMinutes;
  if (delay >= tripLimits.tellDelayMinutes) {
    if (
      said === undefined ||
      Math.abs(delay - said) >= tripLimits.tellChangeMinutes
    ) {
      news.push({
        kind: "delayed",
        delayMinutes: delay,
        departs: read.departs,
      });
      told.delayMinutes = delay;
    }
    if (delay >= tripLimits.cardDelayMinutes && before.card !== true) {
      card = true;
      told.card = true;
    }
  } else if (
    said !== undefined &&
    read.state !== "departed" &&
    read.state !== "landed"
  ) {
    news.push({ kind: "back_on_time", departs: read.departs });
    delete told.delayMinutes;
  }
  if (read.gate !== undefined && read.gate !== before.gate) {
    if (before.gate !== undefined) {
      news.push({ kind: "gate", gate: read.gate, was: before.gate });
    }
    told.gate = read.gate;
  }
  // A connection is at risk when the delayed flight lands too close to the next one.
  const next = input.legs[input.index + 1];
  if (
    next &&
    delay >= tripLimits.tellDelayMinutes &&
    before.connection !== true
  ) {
    const lands = arrivesAt(leg, input.zone);
    const leaves = departsAt(next, input.zone);
    if (lands !== undefined && leaves !== undefined) {
      const minutes = Math.round(
        (leaves - (lands + delay * minuteMs)) / minuteMs
      );
      // Only a connection: the next flight leaves from where this one lands, within a day.
      const connects =
        next.from === leg.to && leaves - lands < 24 * 60 * minuteMs;
      if (connects && minutes < tripLimits.connectionMinutes) {
        news.push({ kind: "connection", next: input.index + 1, minutes });
        told.connection = true;
      }
    }
  }
  return { status, told, news, card };
}
