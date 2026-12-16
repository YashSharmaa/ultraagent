/**
 * A trip is an errand with its own #n (decisions ER1 and TR1): "status" lists it, the board shows it,
 * and "pause #4", its button or a model's `errand_control` pause, resume or stop it through its own
 * row, as an automation's are. Its state is read from the trip every time; the errand row adds only
 * the handle and how it ended. Stopping it unpins its itinerary.
 */
import type { ErrandCopy } from "@core/errands/copy";
import type { ErrandState, ErrandView } from "@core/errands/model";
import { errandLine } from "@core/errands/words";
import { nextLegIndex } from "@core/trips/itinerary";
import { flightOf, tripLegsSchema } from "@core/trips/model";
import { departsAt } from "@core/trips/time";
import { clockWords, dayWords } from "@core/trips/words";
import { db } from "@db";
import type { ErrandRow } from "@db/services/errands";
import { markErrandEnded, noteErrandEvent } from "@db/services/errands";
import { setTripStatus } from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { showTrip } from "./pinned";

function stateOf(trip: Pick<TripRow, "status">): ErrandState {
  switch (trip.status) {
    case "active":
      return "watching";
    case "paused":
      return "paused";
    case "done":
      return "done";
    default:
      return "cancelled";
  }
}

/** A trip errand's view, from its row; one whose row is gone has ended as its errand says. */
export function tripErrandView(input: {
  readonly base: Pick<
    ErrandView,
    "id" | "handle" | "kind" | "label" | "createdAt" | "sourceId"
  >;
  readonly errand: ErrandRow;
  readonly trip: TripRow | undefined;
  readonly now: number;
}): ErrandView {
  const { trip, errand, base, now } = input;
  if (!trip) {
    const state: ErrandState = errand.outcome ?? "cancelled";
    return { ...base, state, endedAt: errand.endedAt?.getTime() ?? now };
  }
  const state = stateOf(trip);
  const ended = state === "done" || state === "cancelled";
  const legs = tripLegsSchema.safeParse(trip.legs);
  const next = legs.success
    ? legs.data[nextLegIndex(legs.data, now, trip.zone)]
    : undefined;
  return {
    ...base,
    state,
    detail:
      next === undefined
        ? undefined
        : `${flightOf(next)} ${dayWords(next.departs.slice(0, 10))}, ${clockWords(next.departs.slice(11, 16))}`,
    nextAt: next === undefined ? undefined : departsAt(next, trip.zone),
    endedAt: ended
      ? (errand.endedAt?.getTime() ?? trip.updatedAt.getTime())
      : undefined,
  };
}

/** Pause, resume or stop one by its #n, through its own row, in fixed words. */
export async function controlTripErrand(input: {
  readonly errand: ErrandView;
  readonly action: "pause" | "resume" | "cancel";
  readonly conversationId: string;
  readonly copy: ErrandCopy;
  readonly now: number;
}) {
  const { errand, copy, now } = input;
  const said = (template: string) => errandLine(template, errand, {});
  if (input.action === "pause" && errand.state === "paused") {
    return {
      done: false as const,
      line: said(copy.alreadyPaused),
      reason: "already_paused" as const,
    };
  }
  if (input.action === "resume" && errand.state !== "paused") {
    return {
      done: false as const,
      line: said(copy.notPaused),
      reason: "not_paused" as const,
    };
  }
  const changed = await setTripStatus(db, {
    id: errand.sourceId,
    status:
      input.action === "cancel"
        ? "cancelled"
        : input.action === "pause"
          ? "paused"
          : "active",
    from: input.action === "resume" ? ["paused"] : ["active", "paused"],
    nextCheckAt:
      input.action === "resume"
        ? now
        : input.action === "pause"
          ? null
          : undefined,
    now,
  });
  if (!changed) {
    return {
      done: false as const,
      line: said(copy.ended),
      reason: "ended" as const,
    };
  }
  // Stopped, it comes down from the top of their chat; paused or resumed, it says so in place.
  await showTrip(changed.id, { now });
  if (input.action === "cancel") {
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    return { done: true as const, line: said(copy.cancelled) };
  }
  await noteErrandEvent(db, {
    conversationId: input.conversationId,
    errandId: errand.id,
    code: input.action === "pause" ? "paused" : "resumed",
    now,
  });
  return {
    done: true as const,
    line: said(input.action === "pause" ? copy.paused : copy.resumed),
  };
}
