/**
 * Check-in (decision TR4). Online check-in opens a day before a flight on most airlines; where an
 * airline's own window is known from config it is used instead. It is said once a journey: on the
 * first flight, and on any flight after a stay of 12 hours or more on the ground, since connecting
 * flights on one booking are checked in together. Never once the flight is under 45 minutes away,
 * when check-in has closed. Pure.
 */
import { tripLimits } from "./model";
import type { TripLeg } from "./model";
import { arrivesAt, departsAt } from "./time";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
/** Ground time that makes the next flight a journey of its own. */
const stayMs = 12 * hourMs;
/** Online check-in has closed by this long before a flight leaves. */
const closesBeforeMs = 45 * minuteMs;

/** The legs that start a journey, by their places. */
export function journeyStarts(legs: readonly TripLeg[], zone: string) {
  return legs.flatMap((leg, index) => {
    if (index === 0) return [index];
    const previous = legs[index - 1];
    const landed = previous ? arrivesAt(previous, zone) : undefined;
    const leaves = departsAt(leg, zone);
    return landed === undefined ||
      leaves === undefined ||
      leaves - landed >= stayMs ||
      previous?.to !== leg.from
      ? [index]
      : [];
  });
}

/** When check-in opens for a leg. */
export function checkInOpensAt(
  leg: TripLeg,
  zone: string,
  hours: number = tripLimits.checkInHours
) {
  const leaves = departsAt(leg, zone);
  return leaves === undefined ? undefined : leaves - hours * hourMs;
}

/** The journey whose check-in has opened and not been said, while there is still time. */
export function checkInDue(input: {
  readonly legs: readonly TripLeg[];
  readonly said: readonly number[];
  readonly now: number;
  readonly zone: string;
  /** Hours before, by airline, where config knows it. */
  readonly hoursFor?: ((carrier: string) => number | undefined) | undefined;
}) {
  return journeyStarts(input.legs, input.zone).find((index) => {
    if (input.said.includes(index)) return false;
    const leg = input.legs[index];
    if (!leg) return false;
    const leaves = departsAt(leg, input.zone);
    const opens = checkInOpensAt(
      leg,
      input.zone,
      input.hoursFor?.(leg.carrier) ?? tripLimits.checkInHours
    );
    return (
      leaves !== undefined &&
      opens !== undefined &&
      input.now >= opens &&
      input.now < leaves - closesBeforeMs
    );
  });
}
