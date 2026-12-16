/**
 * The pinned itinerary (decision TR3): one living message (6B's `living_messages`, kind `trip`) at the
 * top of their chat, drawn from the trip's rows every time and changed in place, pinned quietly where
 * the channel pins (Telegram's private chats), and taken down when the trip ends or they stop it. It
 * stays where it is, as the board does, so news goes as a new message that notifies and the itinerary
 * only shows how things stand. Where the trip is pinned in a group (TR9), that group's copy is drawn
 * the same way, with no booking reference or expenses, and held back while someone new waits on the
 * owner's yes (GR14).
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { airportOf, crossesBorder } from "@core/trips/airports";
import { checkInOpensAt, journeyStarts } from "@core/trips/checkin";
import { expenseTotals, totalsText } from "@core/trips/expenses";
import type { Expense } from "@core/trips/expenses";
import { itineraryOf, nextLegIndex } from "@core/trips/itinerary";
import type { ItineraryInput } from "@core/trips/itinerary";
import { leaveByFor } from "@core/trips/leave-by";
import type { TripView } from "@core/trips/model";
import { departsAt, zoneAt } from "@core/trips/time";
import { db } from "@db";
import { setBoardPinned } from "@db/services/board";
import { errandOfSource } from "@db/services/errands";
import { groupById } from "@db/services/groups";
import { readLiving } from "@db/services/living";
import { presenceOf } from "@db/services/presence";
import {
  moveTripGroupMessage,
  readTrip,
  tripExpensesOf,
} from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { airlineSites } from "@config/trips";
import {
  changeInRoom,
  ctlFor,
  groupWords,
  ownerOf as ownerNameOf,
  roomOf,
} from "../groups/room";
import { showLiving } from "../messaging/living";
import { logFailure } from "../messaging/trace";
import { ctlOf, ownerOf, siteOf, viewOf } from "./context";
import type { TripOwner } from "./context";

const hourMs = 60 * 60_000;

/** The airline's own site for a leg, for check-in and changing a booking, where config has one. */
export function airlineSiteOf(carrier: string) {
  const airline = airlineSites.get(carrier);
  if (!airline) return undefined;
  return { name: airline.name, url: airline.site, site: siteOf(airline.site) };
}

/** Hours before a flight its airline opens check-in, where config says other than the usual. */
export function checkInHoursOf(carrier: string) {
  return airlineSites.get(carrier)?.checkInHours;
}

/** The receipts of a trip as the copilot counts them. */
export async function expensesOf(tripId: string) {
  const rows = await tripExpensesOf(db, tripId);
  const expenses: Expense[] = rows.map((row) => ({
    merchant: row.merchant ?? undefined,
    amountMinor: row.amountMinor ?? undefined,
    currency: row.currency ?? undefined,
    day: row.day ?? undefined,
  }));
  return { rows, expenses, totals: totalsText(expenseTotals(expenses)) };
}

/** The leave-by time for a leg leaving within six hours, from where they are now, if anyone can say. */
export async function leaveByNow(input: {
  readonly trip: Pick<TripView, "legs">;
  readonly userId: string;
  readonly zone: string;
  readonly now: number;
}) {
  const index = nextLegIndex(input.trip.legs, input.now, input.zone);
  const leg = input.trip.legs[index];
  if (!leg) return undefined;
  const leaves = departsAt(leg, input.zone);
  const airport = airportOf(leg.from);
  if (leaves === undefined || !airport) return undefined;
  if (leaves - input.now > 6 * hourMs || leaves < input.now) return undefined;
  const point = await presenceOf(db, {
    userId: input.userId,
    now: input.now,
  }).catch(() => undefined);
  if (!point) return undefined;
  const leaveBy = leaveByFor({
    point: {
      latitude: point.latitude,
      longitude: point.longitude,
      at: point.at.getTime(),
      until: point.until.getTime(),
    },
    airport,
    departsAt: leaves,
    abroad: crossesBorder(leg.from, leg.to),
    now: input.now,
  });
  return leaveBy === undefined
    ? undefined
    : { index, leg, leaveBy, zone: zoneAt(leg.from, input.zone) };
}

/** What the itinerary shows beside the flights: check-in, leaving and receipts. */
export async function itineraryInput(
  row: TripRow,
  owner: TripOwner,
  now: number
): Promise<ItineraryInput> {
  const trip = viewOf(row);
  const [errand, receipts, leaving] = await Promise.all([
    errandOfSource(db, { kind: "trip", sourceId: row.id }).catch(
      () => undefined
    ),
    expensesOf(row.id).catch(() => ({
      rows: [],
      expenses: [],
      totals: undefined,
    })),
    leaveByNow({ trip, userId: row.userId, zone: owner.zone, now }).catch(
      () => undefined
    ),
  ]);
  // Check-in for the next journey that has not flown.
  const nextStart = journeyStarts(trip.legs, row.zone).find((index) => {
    const leg = trip.legs[index];
    const leaves = leg ? departsAt(leg, row.zone) : undefined;
    return leaves !== undefined && leaves > now;
  });
  const checkInLeg = nextStart === undefined ? undefined : trip.legs[nextStart];
  const opensAt =
    checkInLeg === undefined
      ? undefined
      : checkInOpensAt(
          checkInLeg,
          row.zone,
          checkInHoursOf(checkInLeg.carrier)
        );
  const site = checkInLeg ? airlineSiteOf(checkInLeg.carrier) : undefined;
  return {
    trip: { ...trip, status: row.status },
    handle: errand?.handle,
    now,
    zone: row.zone,
    checkIn:
      opensAt === undefined
        ? undefined
        : { opensAt, open: now >= opensAt, site: site?.site, url: site?.url },
    leaveBy:
      leaving === undefined
        ? undefined
        : { leaveAt: leaving.leaveBy.leaveAt, zone: leaving.zone },
    expenses: { count: receipts.rows.length, totals: receipts.totals },
  };
}

/**
 * Show the trip on its one pinned message: send it the first time (when `mayStart`), change it in
 * place after, pin it once it has gone, and take the pin down once the trip is over. Its group's
 * copy follows. Never throws.
 */
export async function showTrip(
  tripId: string,
  options: { readonly mayStart?: boolean; readonly now?: number } = {}
) {
  const now = options.now ?? Date.now();
  try {
    const row = await readTrip(db, tripId);
    if (!row || row.status === "offered") return;
    const owner = await ownerOf(row, now);
    if (!owner) return;
    const stack = productionComposition.stackFor(owner.market);
    const ctl = ctlOf(owner);
    const capabilities = await stack.channel.capabilities(
      owner.conversation,
      ctl
    );
    const input = await itineraryInput(row, owner, now);
    const drawn = itineraryOf(input);
    const result = await showLiving({
      target: {
        conversationId: owner.conversationId,
        conversation: owner.conversation,
        market: owner.market,
        subjectHash: owner.subjectHash,
        kind: "trip",
        subjectId: row.id,
        stays: true,
        quiet: true,
      },
      render: () =>
        Promise.resolve({
          text: drawn.text,
          content: drawn.content,
          buttons: drawn.buttons,
          settled: drawn.settled,
        }),
      capabilities,
      mayStart: options.mayStart === true,
      now,
    });
    const living = await readLiving(db, {
      conversationId: owner.conversationId,
      kind: "trip",
      subjectId: row.id,
    });
    const messageId = living?.providerMessageId ?? undefined;
    if (living && messageId !== undefined && capabilities.pin === "native") {
      const message = { conversation: owner.conversation, messageId };
      if (
        !drawn.settled &&
        !living.pinned &&
        (result === "sent" || result === "edited")
      ) {
        const pinned = await stack.channel
          .pin?.(message, ctl)
          .catch((cause: unknown) => {
            logFailure("trip pin", cause);
            return undefined;
          });
        if (pinned?.mode === "native") {
          await setBoardPinned(db, { id: living.id, pinned: true });
        }
      }
      if (drawn.settled && living.pinned) {
        await stack.channel.unpin?.(message, ctl).catch((cause: unknown) => {
          logFailure("trip unpin", cause);
        });
        await setBoardPinned(db, { id: living.id, pinned: false });
      }
    }
    await showInGroup(row, input, now);
  } catch (cause) {
    logFailure("trip itinerary", cause);
  }
}

/** The group's copy of the itinerary, changed in place, or held back while the room changed. */
async function showInGroup(row: TripRow, input: ItineraryInput, now: number) {
  if (row.groupId === null || row.groupMessageId === null) return;
  const group = await groupById(db, row.groupId);
  // Paused there (the owner left, or the agent was taken out): nothing is posted (GR13).
  if (group?.pausedAt !== null) return;
  const { copy } = await groupWords();
  const drawn = itineraryOf({
    ...input,
    handle: undefined,
    expenses: undefined,
    leaveBy: undefined,
    group: { held: row.groupHeldAt !== null, owner: ownerNameOf(copy, group) },
  });
  const changed = await changeInRoom(group, {
    messageId: row.groupMessageId,
    // One key a version of it, so a refused change goes again as a new message at most once.
    key: `trip-room:${row.id}:${createHash("sha256").update(drawn.content).digest("hex").slice(0, 16)}`,
    text: drawn.text,
    buttons: [],
  }).catch((cause: unknown) => {
    logFailure("trip in group", cause);
    return undefined;
  });
  // Over or stopped, it comes down from the top of the group too, where the agent may pin.
  if (drawn.settled) {
    await productionComposition
      .stackFor(group.market)
      .channel.unpin?.(
        { conversation: roomOf(group), messageId: row.groupMessageId },
        ctlFor(group)
      )
      .catch(() => undefined);
  }
  // A refused change went as a new message: that one is the trip's copy there now.
  if (
    (changed?.mode === "degraded" || changed?.mode === "native") &&
    changed.id !== undefined &&
    changed.id !== row.groupMessageId
  ) {
    await moveTripGroupMessage(db, { id: row.id, messageId: changed.id, now });
  }
}
