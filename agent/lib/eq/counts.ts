/**
 * How the turn, the voice layer, the follow-ups, memory and the stops count what EQ did (plan
 * 7.4; decisions EQ17 and EQ62). Two calls, never mixed up:
 *
 * - `eqPoint`, for what we did: a sentence trimmed, a warm line swapped in, a follow-up sent or
 *   held, check-ins stopped or resumed, a moment done. A point, timestamped, with the market, the
 *   trace's population and one closed code.
 * - `countEqDay`, for anything that comes from someone's words: the mode a reply took, the `ties`
 *   line, a boilerplate trim, a swap by mode, a follow-up withheld and why, an objection, a moment
 *   kept. A day count per market, with no subject, trace or time of day.
 *
 * Neither throws, and neither is ever awaited by someone waiting on a reply. A count that could
 * not be kept is logged, as a crisis count is.
 */
import type { EqDayCount, EqPoint } from "@core/telemetry/eq";
import { db } from "@db";
import { countEqDay as writeEqDay } from "@db/services/eq-counts";
import { logFailure, traceMetric } from "../messaging/trace";

/** One point for what we did, in a market. Its labels are closed again by the telemetry hub. */
export function eqPoint(point: EqPoint & { readonly market: string }) {
  const { name, market, ...labels } = point;
  traceMetric(name, 1, { market, ...labels });
}

/** One more of a closed code on today's day count for a market. Never throws. */
export async function countEqDay(
  count: EqDayCount & { readonly market: string }
) {
  try {
    await writeEqDay(db, { ...count, at: Date.now() });
  } catch (cause) {
    logFailure("eq day count", cause);
  }
}
