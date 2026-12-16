/**
 * A tap on a trip's own button (`j:<eight of its id>:<letter>`), read with no model and only from
 * the person the trip is for, in their own chat (decisions TR4 to TR9): every 15 minutes or hourly on
 * the day, the expenses album, the workbook, a trip offered from their mail taken up or left, a
 * receipt that was not the trip's, and the group's flights put back or kept off. A provider's retry
 * of the same tap does it once. A tap in a group never arrives here (GR7).
 */
import type { ChannelEvent } from "@core/ports/channel";
import { nextLegIndex, readTripKey } from "@core/trips/itinerary";
import { flightOf, tripLimits } from "@core/trips/model";
import { fillTrip, tripWords } from "@core/trips/words";
import { db } from "@db";
import { claimDoorEvent } from "@db/services/onboarding";
import {
  readTrip,
  removeTripExpense,
  setTripStatus,
  setTripWatch,
  settleTripInGroup,
  tripOfShort,
} from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import type { ChannelDoor } from "@compose/door";
import { groupById } from "@db/services/groups";
import { provenOwnerOf } from "../messaging/board";
import { sendOwed } from "../messaging/delivery";
import { traceMetric } from "../messaging/trace";
import { groupWords, nameOf } from "../groups/room";
import { ownerOf, viewOf } from "./context";
import type { TripOwner } from "./context";
import { sendExpenses, startExpensesWorkbook } from "./expenses";
import { takeUpTrip } from "./intake";
import { showTrip } from "./pinned";
import { lookAtTripNow } from "./sweep";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

function sayTo(owner: TripOwner, key: string, text: string) {
  return sendOwed({
    conversationId: owner.conversationId,
    conversation: owner.conversation,
    market: owner.market,
    subjectHash: owner.subjectHash,
    key,
    body: text,
    bubbles: [text],
  });
}

/** The flight a "faster" or "hourly" answer is about: the next one still to fly. */
function nextFlight(trip: TripRow, now: number) {
  const { legs } = viewOf(trip);
  const leg = legs[nextLegIndex(legs, now, trip.zone)];
  return leg === undefined ? trip.title : flightOf(leg);
}

export async function passTripTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const { door, event } = input;
  const key = readTripKey(event.optionId);
  if (!key) return "not_ours";
  const proven = await provenOwnerOf(door, event);
  if (!proven) return "not_ours";
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return "handled";
  }
  const now = Date.now();
  traceMetric("trip.said", 1, { kind: "tap", outcome: key.action });
  // A receipt's own button names the receipt, not the trip.
  if (key.action === "notExpense") {
    const removed = await removeTripExpense(db, {
      conversationId: proven.conversationId,
      short: key.id,
    });
    const trip = removed ? await readTrip(db, removed.tripId) : undefined;
    const owner = trip ? await ownerOf(trip, now) : undefined;
    if (trip && owner) {
      await sayTo(
        owner,
        `trip-tap:${event.eventId}`,
        fillTrip(tripWords.expenseRemoved, { title: trip.title })
      );
      await showTrip(trip.id, { now });
    }
    return "handled";
  }
  const trip = await tripOfShort(db, { userId: proven.userId, short: key.id });
  const owner = trip ? await ownerOf(trip, now) : undefined;
  if (!trip || !owner || trip.conversationId !== proven.conversationId) {
    return "handled";
  }
  const tapKey = `trip-tap:${event.eventId}`;
  const flight = nextFlight(trip, now);
  // How often a trip is read only means something while it is looked after: a paused, stopped or
  // finished trip is not watched again by an old button (cold audit 69).
  if (
    (key.action === "faster" || key.action === "hourly") &&
    trip.status !== "active"
  ) {
    await sayTo(owner, tapKey, fillTrip(tripWords.gone, { flight }));
    return "handled";
  }
  switch (key.action) {
    case "faster": {
      // Their tap on a question that named the interval and why hourly is the default (MN2).
      await setTripWatch(db, {
        id: trip.id,
        everyMinutes: tripLimits.fasterMinutes,
        fasterAgreed: true,
        nextCheckAt: now,
        now,
      });
      await sayTo(owner, tapKey, fillTrip(tripWords.fasterSet, { flight }));
      await lookAtTripNow(trip.id, now);
      return "handled";
    }
    case "hourly": {
      await setTripWatch(db, {
        id: trip.id,
        everyMinutes: tripLimits.everyMinutes,
        now,
      });
      await sayTo(owner, tapKey, fillTrip(tripWords.hourlySet, { flight }));
      return "handled";
    }
    case "expenses": {
      await sendExpenses({ trip, owner, key: tapKey, now });
      return "handled";
    }
    case "workbook": {
      const started = await startExpensesWorkbook({ trip, owner, now });
      await sayTo(owner, tapKey, started.line);
      return "handled";
    }
    case "takeOffer": {
      if (trip.status !== "offered") {
        await sayTo(
          owner,
          tapKey,
          fillTrip(tripWords.madeAgain, { title: trip.title })
        );
        return "handled";
      }
      await takeUpTrip(trip, owner, now);
      await sayTo(
        owner,
        tapKey,
        fillTrip(tripWords.offerTaken, { title: trip.title })
      );
      await lookAtTripNow(trip.id, now);
      return "handled";
    }
    case "declineOffer": {
      await setTripStatus(db, {
        id: trip.id,
        status: "cancelled",
        from: ["offered"],
        now,
      });
      await sayTo(
        owner,
        tapKey,
        fillTrip(tripWords.offerDeclined, { title: trip.title })
      );
      return "handled";
    }
    case "groupShow":
    case "groupHide": {
      const group =
        trip.groupId === null ? undefined : await groupById(db, trip.groupId);
      const { copy } = await groupWords();
      const name = group ? nameOf(copy, group) : "the group";
      if (key.action === "groupShow") {
        await settleTripInGroup(db, { id: trip.id, show: true, now });
        await showTrip(trip.id, { now });
      }
      await sayTo(
        owner,
        tapKey,
        fillTrip(
          key.action === "groupShow"
            ? tripWords.groupShown
            : tripWords.groupKeptOff,
          {
            title: trip.title,
            group: name,
          }
        )
      );
      return "handled";
    }
    default:
      return "handled";
  }
}
