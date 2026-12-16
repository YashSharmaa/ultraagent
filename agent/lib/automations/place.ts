/**
 * A place reminder's look, for the monitor sweep (decisions AT9 and AT10; GAP-34, LC-03): the newest
 * point of a live share of theirs, from 8F's presence store (`latestPointOf`), judged against the
 * place in code (`judgePlace`), and where they are
 * not sharing, the time they gave standing in. It reads one row and keeps which side of the edge they
 * were on, never where. Its alert goes as every watch's does, through `reachPerson`.
 */
import type { MonitorJudgement } from "@core/monitors/check";
import type { MonitorState, MonitorTarget } from "@core/monitors/model";
import { judgePlace, nextPlaceLookAt } from "@core/presence/geofence";
import { latestPointOf } from "../presence/live";

export async function lookAtPlace(input: {
  /** The person, as their account holds them: their newest point is theirs across every chat. */
  readonly userId: string;
  readonly target: Extract<MonitorTarget, { kind: "place" }>;
  readonly state: MonitorState;
  readonly zone: string;
  readonly now: number;
}): Promise<MonitorJudgement> {
  // 8F's presence store: the newest point of a live share of theirs, never a trail (LOC1).
  const point = await latestPointOf(input.userId, input.now);
  const judged = judgePlace({
    place: input.target.place,
    on: input.target.on,
    state: input.state.place ?? {},
    point,
    fallbackAt: input.target.fallbackAt,
    days: input.target.days,
    zone: input.zone,
    now: input.now,
  });
  const state: MonitorState = { ...input.state, place: judged.state };
  return judged.outcome === "fire"
    ? { outcome: "hit", state, hit: { kind: "place", how: judged.how } }
    : { outcome: "quiet", state };
}

/** When a place reminder looks next with no move: its fallback time, or a quarter hour on. */
export function placeLookAt(
  target: Extract<MonitorTarget, { kind: "place" }>,
  state: MonitorState,
  zone: string,
  now: number
) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    now
  );
  return nextPlaceLookAt({
    fallbackAt: target.fallbackAt,
    zone,
    now,
    firedToday: state.place?.firedDay === today,
  });
}
