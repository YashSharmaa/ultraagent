/**
 * When a leg happens. A ticket prints each time on the clock of the airport it is at, so a leg's
 * moment is its wall time in that airport's zone, and an airport we do not know is read on the
 * person's own clock, which is where most of their flights leave from. Pure.
 */
import { localInstant } from "../monitors/chase";
import { airportOf } from "./airports";
import type { TripLeg } from "./model";

const minuteMs = 60_000;
/** A leg with no landing time on its ticket is taken to be in the air this long. */
const assumedFlightMs = 2 * 60 * minuteMs;

export function zoneAt(code: string, fallbackZone: string) {
  return airportOf(code)?.zone ?? fallbackZone;
}

/** The moment it leaves. */
export function departsAt(
  leg: Pick<TripLeg, "from" | "departs">,
  fallbackZone: string
) {
  return localInstant(leg.departs, zoneAt(leg.from, fallbackZone));
}

/** The moment it lands: the ticket's, else two hours after it leaves. */
export function arrivesAt(
  leg: Pick<TripLeg, "from" | "to" | "departs" | "arrives">,
  fallbackZone: string
) {
  const landed =
    leg.arrives === undefined
      ? undefined
      : localInstant(leg.arrives, zoneAt(leg.to, fallbackZone));
  if (landed !== undefined) return landed;
  const left = departsAt(leg, fallbackZone);
  return left === undefined ? undefined : left + assumedFlightMs;
}

/** A wall time's clock part, "09:15". */
export function clockOfWall(wall: string) {
  return wall.slice(11, 16);
}

/** Minutes after midnight of a "HH:MM" clock. */
export function minutesOfClock(clock: string) {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** The legs in the order they fly, by their moments. */
export function inFlyingOrder<T extends Pick<TripLeg, "from" | "departs">>(
  legs: readonly T[],
  fallbackZone: string
) {
  return legs.toSorted(
    (one, other) =>
      (departsAt(one, fallbackZone) ?? 0) -
      (departsAt(other, fallbackZone) ?? 0)
  );
}
