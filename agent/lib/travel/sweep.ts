/**
 * The travel desk's hold sweep, whole, for its schedule (`agent/schedules/travel-holds.ts`) and for
 * the route a host with no runner calls (cold audit 29, A2V14). Off with the desk there are no
 * holds, but what has lapsed still leaves the offer store on time (cold audit 232).
 */
import { travelDeskFor } from "@compose/production";
import { sweepTravelHolds, tripStore } from "./trips";

export async function sweepTravelDesk(now = Date.now()) {
  const built = await travelDeskFor();
  if (built === undefined) {
    return { lapsed: 0, gone: await (await tripStore()).sweep(now) };
  }
  return sweepTravelHolds(built.desk, await tripStore(), now);
}
