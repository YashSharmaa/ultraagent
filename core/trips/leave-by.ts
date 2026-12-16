/**
 * The leave-by time (decision TR7, FL-10): from where they are now, by their live location (8F's
 * presence store, its newest point only), to the airport, so they are there an hour and a half
 * before a flight at home and three hours before one abroad. No routing vendor exists yet, so the
 * drive is a straight line made longer by a fixed factor at a city's speed, and every word of it is
 * "about" (as 9A's ETA lines are). A point older than a quarter of an hour, or one more than 150 km
 * from the airport, gives no time at all. Pure.
 */
import { isFresh, straightLineM } from "../presence/latest";
import type { PresencePoint } from "../presence/latest";
import type { Airport } from "./airports";

const minuteMs = 60_000;

const leaveByLimits = {
  /** Roads are longer than the crow's line. */
  roadFactor: 1.4,
  /** A city's average speed, door to kerb, in km/h: India's roads, and the rest. */
  kmPerHourIndia: 20,
  kmPerHour: 35,
  /** Getting out of the car and into the terminal. */
  kerbMinutes: 10,
  /** Be at the airport this long before a flight leaves. */
  homeMinutes: 90,
  abroadMinutes: 180,
  /** Further than this from the airport, a leave-by time means nothing. */
  farthestM: 150_000,
  /** Times are said to the 5 minutes before. */
  roundMinutes: 5,
} as const;

export interface LeaveBy {
  /** Epoch ms to leave by, rounded down. */
  readonly leaveAt: number;
  /** Epoch ms to be at the airport by. */
  readonly atAirportBy: number;
  /** The straight line, for "about 18 km". */
  readonly distanceM: number;
  readonly travelMinutes: number;
  /** The time to leave has gone by already. */
  readonly late: boolean;
}

/** When to leave for a flight, from where they are, or nothing where it cannot be said. */
export function leaveByFor(input: {
  readonly point: PresencePoint;
  readonly airport: Pick<Airport, "latitude" | "longitude" | "country">;
  /** Epoch ms the flight leaves. */
  readonly departsAt: number;
  readonly abroad: boolean;
  readonly now: number;
}): LeaveBy | undefined {
  if (!isFresh(input.point, input.now)) return undefined;
  const distanceM = straightLineM(input.point, input.airport);
  if (distanceM > leaveByLimits.farthestM) return undefined;
  const speed =
    input.airport.country === "IN"
      ? leaveByLimits.kmPerHourIndia
      : leaveByLimits.kmPerHour;
  const roadKm = (distanceM / 1000) * leaveByLimits.roadFactor;
  const travelMinutes =
    Math.ceil(((roadKm / speed) * 60 + leaveByLimits.kerbMinutes) / 5) * 5;
  const atAirportBy =
    input.departsAt -
    (input.abroad ? leaveByLimits.abroadMinutes : leaveByLimits.homeMinutes) *
      minuteMs;
  const exact = atAirportBy - travelMinutes * minuteMs;
  const step = leaveByLimits.roundMinutes * minuteMs;
  const leaveAt = Math.floor(exact / step) * step;
  return {
    leaveAt,
    atAirportBy,
    distanceM,
    travelMinutes,
    late: leaveAt < input.now,
  };
}
