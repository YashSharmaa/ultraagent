/**
 * A trip from a ticket (decisions TR1, TR2 and TR10): a forward in chat, a PDF they sent, or a
 * confirmation in their own Gmail (WT8). Code first decides the words are a ticket at all; one model
 * call on the memory route proposes the flights as data, and code keeps only what the ticket says word
 * for word (`core/trips/ticket.ts`). A trip they sent is theirs at once: its #n, its pinned itinerary
 * and a one-line reply. One found in their mail is offered once, since they did not send it, and is
 * theirs only on their yes. The same flights from anywhere make one trip.
 */
import { createHash } from "node:crypto";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { callPrompts } from "@agent/lib/registry/call";
import { tripLimits, tripStateOf, tripStateSchema } from "@core/trips/model";
import type { TripLeg, TripSource } from "@core/trips/model";
import {
  groundedTrip,
  itineraryMessages,
  parseItinerary,
} from "@core/trips/ticket";
import { arrivesAt, departsAt } from "@core/trips/time";
import { fillTrip, legsLine, tooManyTrips, tripWords } from "@core/trips/words";
import { db } from "@db";
import { createErrand } from "@db/services/errands";
import {
  createTrip,
  legsOf,
  quietFiledCheckIn,
  retimeTrip,
  setTripStatus,
  tripsOfUser,
} from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { airlineSites } from "@config/trips";
import { logFailure, traceMetric } from "../messaging/trace";
import { tripsOn } from "./context";
import type { Stack } from "./context";
import { showTrip } from "./pinned";
import { heldAsGroup } from "@agent/lib/messaging/group-calls";

const hourMs = 60 * 60_000;
const readingTokens = 900;
const readingMs = 30_000;

/** The person a trip is made for, in their own chat. */
export interface TripMaker {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly zone: string;
}

export type IntakeOutcome =
  | {
      readonly outcome: "made" | "existing";
      readonly trip: TripRow;
      readonly line: string;
      /** A trip they are on, moved by this ticket: its flights before the move (cold audit 229). */
      readonly retimedFrom?: readonly TripLeg[] | undefined;
    }
  | { readonly outcome: "unread" | "full" | "past"; readonly line: string }
  | { readonly outcome: "off" };

/** The status page config knows for a leg's airline, by address, where one is listed (TR5). */
function statusPageFor(leg: TripLeg) {
  const template = airlineSites.get(leg.carrier)?.statusPage;
  if (template === undefined) return undefined;
  return template
    .replaceAll("{carrier}", leg.carrier)
    .replaceAll("{number}", leg.number)
    .replaceAll("{date}", leg.departs.slice(0, 10));
}

/** The same flights make one trip, from a forward, a file or their mail alike. */
function sourceKeyOf(userId: string, legs: readonly TripLeg[]) {
  const flights = legs.map(
    (leg) => `${leg.carrier}${leg.number}@${leg.departs}`
  );
  return `legs:${createHash("sha256")
    .update(JSON.stringify([userId, flights]))
    .digest("hex")
    .slice(0, 32)}`;
}

const flightKey = (leg: Pick<TripLeg, "carrier" | "number">) =>
  `${leg.carrier}${leg.number}`;

/**
 * The open trip a ticket for the same booking moved (ON-RECOGNITION, decision FC11): the same
 * reference and at least one of the same flights, so an airline that reused a reference, rarely, is
 * not enough on its own. A ticket whose flights were all renumbered on a schedule change shares no
 * flight and makes a second trip, which is said, not guessed at.
 */
function sameBookingMoved(
  open: readonly TripRow[],
  reference: string | undefined,
  legs: readonly TripLeg[]
) {
  if (reference === undefined) return undefined;
  const flights = new Set(legs.map(flightKey));
  return open.find(
    (trip) =>
      trip.reference?.toUpperCase() === reference.toUpperCase() &&
      legsOf(trip).some((leg) => flights.has(flightKey(leg)))
  );
}

/** Whether these are the flights a trip already had, now or before a retime, time for time. */
function hadThese(trip: TripRow, legs: readonly TripLeg[]) {
  const same = (one: readonly TripLeg[]) =>
    one.length === legs.length &&
    one.every(
      (leg, index) =>
        flightKey(leg) === flightKey(legs[index] ?? leg) &&
        leg.departs === legs[index]?.departs
    );
  return (
    same(legsOf(trip)) ||
    tripStateOf(trip.state).retimedFrom.some((earlier) => same(earlier))
  );
}

/** Its #n, so "status", the board and "stop #4" reach it. */
async function errandFor(trip: TripRow, maker: TripMaker, now: number) {
  await createErrand(db, {
    conversationId: maker.conversationId,
    userId: maker.userId,
    market: maker.market,
    channel: maker.conversation.channel,
    subjectHash: maker.subjectHash,
    kind: "trip",
    sourceId: trip.id,
    label: trip.title,
    now,
  }).catch((cause: unknown) => {
    logFailure("trip errand", cause);
  });
}

/** A trip offered from their mail, taken up: its #n and its itinerary, now. */
export async function takeUpTrip(trip: TripRow, maker: TripMaker, now: number) {
  const taken =
    trip.status === "offered"
      ? await setTripStatus(db, {
          id: trip.id,
          status: "active",
          from: ["offered"],
          nextCheckAt: now,
          now,
        })
      : trip;
  if (!taken) return undefined;
  await errandFor(taken, maker, now);
  await showTrip(taken.id, { mayStart: true, now });
  return taken;
}

/**
 * Read a ticket's words into a trip of theirs. `active` makes it theirs now; `offered` keeps it to
 * be offered (mail). Says nothing itself: the line it gives back is the caller's to send.
 */
export async function tripFromTicket(input: {
  readonly maker: TripMaker;
  readonly text: string;
  readonly subject?: string | undefined;
  readonly source: TripSource;
  readonly status: "active" | "offered";
  /** A filed mail it came from, so the filed watch's own check-in line stays quiet (WT8). */
  readonly filedItemId?: string | undefined;
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly now: number;
}): Promise<IntakeOutcome> {
  const { maker, now } = input;
  if (!(await tripsOn(maker.market))) return { outcome: "off" };
  const open = await tripsOfUser(db, { userId: maker.userId, open: true });
  // A ticket from their mail or their chat; a group's stays on OpenAI alone (BV1, MFV3).
  const inGroup = await heldAsGroup(maker.conversationId);
  const proposal = await callPrompts(input.ctl)
    .then((prompts) =>
      input.stack.llm.complete(
        {
          route: "memory",
          inGroup,
          messages: itineraryMessages(prompts, {
            subject: input.subject,
            text: input.text,
          }),
          maxOutputTokens: readingTokens,
        },
        { ...input.ctl, signal: AbortSignal.timeout(readingMs) }
      )
    )
    .then(({ text }) => parseItinerary(text))
    .catch((cause: unknown) => {
      logFailure("trip ticket", cause);
      return undefined;
    });
  const grounded = groundedTrip({
    proposal,
    text: input.text,
    subject: input.subject,
    zone: maker.zone,
  });
  if (!grounded) {
    traceMetric("trip.made", 1, { kind: input.source, outcome: "unread" });
    return { outcome: "unread", line: tripWords.unread };
  }
  const legs = grounded.legs.map((leg) => {
    const page = statusPageFor(leg);
    return page === undefined ? leg : { ...leg, statusPage: page };
  });
  const first = legs[0];
  const last = legs.at(-1);
  const startsAt = first ? departsAt(first, maker.zone) : undefined;
  const endsAt = last ? arrivesAt(last, maker.zone) : undefined;
  if (startsAt === undefined || endsAt === undefined) {
    return { outcome: "unread", line: tripWords.unread };
  }
  if (endsAt < now - hourMs) {
    traceMetric("trip.made", 1, { kind: input.source, outcome: "past" });
    return {
      outcome: "past",
      line: fillTrip(tripWords.past, { title: grounded.title }),
    };
  }
  const sourceKey = sourceKeyOf(maker.userId, legs);
  // The same booking with its flights moved is the trip they already have, moved, not a second
  // one: a 40-minute retime made two trips and two errands, both watched (FC11).
  const sameFlights = open.some((trip) => trip.sourceKey === sourceKey);
  const moved = sameFlights
    ? undefined
    : sameBookingMoved(open, grounded.reference, legs);
  // How the ticket's booking reference met the open trips, as a code (B2X5): the retime rate.
  if (grounded.reference !== undefined) {
    traceMetric("trip.reference_link", 1, {
      market: maker.market,
      outcome:
        sameFlights || (moved !== undefined && hadThese(moved, legs))
          ? "same"
          : moved === undefined
            ? "none"
            : "retimed",
    });
  }
  if (moved) {
    if (hadThese(moved, legs)) {
      return {
        outcome: "existing",
        trip: moved,
        line: fillTrip(tripWords.madeAgain, { title: moved.title }),
      };
    }
    const state = tripStateOf(moved.state);
    const retimed = await retimeTrip(db, {
      id: moved.id,
      userId: maker.userId,
      sourceKey,
      legs,
      startsAt,
      endsAt,
      state: {
        ...state,
        retimedFrom: [...state.retimedFrom, [...legsOf(moved)]].slice(-3),
      },
      now,
    });
    if (retimed) {
      traceMetric("trip.made", 1, { kind: input.source, outcome: "existing" });
      if (retimed.status !== "offered") {
        await showTrip(retimed.id, { mayStart: true, now });
      }
      return {
        outcome: "existing",
        trip: retimed,
        line: fillTrip(tripWords.made, {
          title: retimed.title,
          legs: legsLine(legs),
        }),
        retimedFrom: retimed.status === "offered" ? undefined : legsOf(moved),
      };
    }
  }
  // A paused trip whose flights are over is no trip they are on, and retention takes it: it does
  // not count toward the limit (cold audit 143).
  const counted = open.filter(
    (trip) => trip.status !== "paused" || trip.endsAt.getTime() >= now
  );
  if (
    counted.length >= tripLimits.open &&
    !open.some((trip) => trip.sourceKey === sourceKey)
  ) {
    return { outcome: "full", line: tooManyTrips };
  }
  const made = await createTrip(db, {
    conversationId: maker.conversationId,
    userId: maker.userId,
    market: maker.market,
    channel: maker.conversation.channel,
    subjectHash: maker.subjectHash,
    status: input.status,
    source: input.source,
    sourceKey,
    title: grounded.title,
    reference: grounded.reference,
    airline: grounded.airline,
    legs,
    zone: maker.zone,
    startsAt,
    endsAt,
    state: tripStateSchema.parse(
      input.status === "offered" ? { offeredAt: now } : {}
    ),
    nextCheckAt: now,
    now,
  });
  if (input.filedItemId !== undefined) {
    await quietFiledCheckIn(db, input.filedItemId).catch((cause: unknown) => {
      logFailure("trip filed check-in", cause);
    });
  }
  traceMetric("trip.made", 1, { kind: input.source, outcome: made.outcome });
  const trip =
    input.status === "active" && made.trip.status === "offered"
      ? ((await takeUpTrip(made.trip, maker, now)) ?? made.trip)
      : made.trip;
  if (
    made.outcome === "made" &&
    input.status === "active" &&
    made.trip.status !== "offered"
  ) {
    await errandFor(trip, maker, now);
    await showTrip(trip.id, { mayStart: true, now });
  }
  return {
    outcome: made.outcome,
    trip,
    line:
      made.outcome === "existing" && made.trip.status !== "offered"
        ? fillTrip(tripWords.madeAgain, { title: trip.title })
        : fillTrip(tripWords.made, { title: trip.title, legs: legsLine(legs) }),
  };
}
