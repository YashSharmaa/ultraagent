/**
 * The trip pinned in a group of theirs (decisions TR9, bet D5, GR14). Only on the owner's yes that
 * names the group, asked every time (`trips-share`): the itinerary goes into that room as one message
 * that changes in place as the trip does, with its flights and times and never the booking reference,
 * their receipts or anything else of theirs, and it is pinned there where the agent may pin (an admin
 * who can pin messages), else said plainly. Someone new joining the room takes the flights off at once
 * (the message says so), and the owner is asked in their own chat whether they go back on, as a
 * split's pay details are (GR14). A tap in the room is never read as the owner's.
 */
import { productionComposition } from "@compose/production";
import { itineraryOf, tripKey } from "@core/trips/itinerary";
import { fillTrip, tripWords } from "@core/trips/words";
import { db } from "@db";
import { groupsOfOwner } from "@db/services/groups";
import type { GroupRow } from "@db/services/groups";
import { holdTripsInGroup, shareTripInGroup } from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import {
  ctlFor,
  groupWords,
  nameOf,
  ownerOf as ownerNameOf,
  roomOf,
  sayInRoom,
  tellOwner,
} from "../groups/room";
import { logFailure, traceMetric } from "../messaging/trace";
import type { TripOwner } from "./context";
import { itineraryInput, showTrip } from "./pinned";

/** A group's name as words to match: lower case, without "the" or "group". */
function nameWords(name: string) {
  return name
    .toLowerCase()
    .replaceAll(/\b(?:the|group|chat)\b/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/**
 * One of the owner's groups by the name they gave ("the family group" finds "Family"), or the
 * names to choose from where none, or more than one, is it.
 */
export async function groupNamedBy(userId: string, name: string) {
  const { copy } = await groupWords();
  const groups = await groupsOfOwner(db, userId);
  const wanted = nameWords(name);
  const wantedWords = wanted.split(" ").filter((word) => word !== "");
  // Matched by whole words only: "family f" names neither "Family" nor "Family friends", and a
  // share goes nowhere their yes did not name (cold audit 251).
  const named = groups.filter((group) => {
    const title = nameWords(nameOf(copy, group));
    const words = new Set(title.split(" "));
    return (
      wantedWords.length > 0 &&
      title !== "" &&
      wantedWords.every((word) => words.has(word))
    );
  });
  const exact = named.find(
    (group) => nameWords(nameOf(copy, group)) === wanted
  );
  const group = exact ?? (named.length === 1 ? named[0] : undefined);
  return group
    ? ({
        matched: true,
        group,
        exact: exact !== undefined,
        name: nameOf(copy, group),
      } as const)
    : ({
        matched: false,
        choices: (named.length > 1 ? named : groups).map((each) =>
          nameOf(copy, each)
        ),
      } as const);
}

/** The itinerary into the room, pinned where the agent may pin there. The line for the owner. */
export async function pinTripInGroup(input: {
  readonly trip: TripRow;
  readonly owner: TripOwner;
  readonly group: GroupRow;
  readonly now: number;
}) {
  const { trip, owner, group, now } = input;
  const { copy } = await groupWords();
  const groupName = nameOf(copy, group);
  if (group.pausedAt !== null) {
    return fillTrip(tripWords.groupPaused, { group: groupName });
  }
  const drawn = itineraryOf({
    ...(await itineraryInput(trip, owner, now)),
    handle: undefined,
    expenses: undefined,
    leaveBy: undefined,
    group: { held: false, owner: ownerNameOf(copy, group) },
  });
  const posted = await sayInRoom(group, {
    key: `trip-share:${trip.id}:${group.id}`,
    text: drawn.text,
  });
  const messageId =
    posted.mode === "native" || posted.mode === "degraded"
      ? posted.id
      : undefined;
  if (messageId === undefined) {
    traceMetric("trip.said", 1, { kind: "group", outcome: "refused" });
    return fillTrip(tripWords.groupNotPosted, {
      title: trip.title,
      group: groupName,
    });
  }
  await shareTripInGroup(db, {
    id: trip.id,
    groupId: group.id,
    messageId,
    now,
  });
  const pinned = await productionComposition
    .stackFor(group.market)
    .channel.pin?.({ conversation: roomOf(group), messageId }, ctlFor(group))
    .catch((cause: unknown) => {
      logFailure("trip group pin", cause);
      return undefined;
    });
  traceMetric("trip.said", 1, {
    kind: "group",
    outcome: pinned?.mode === "native" ? "pinned" : "posted",
  });
  return fillTrip(
    pinned?.mode === "native"
      ? tripWords.groupShared
      : tripWords.groupNotPinned,
    {
      title: trip.title,
      group: groupName,
    }
  );
}

/**
 * Someone new joined a group a trip is pinned in (GR14): its flights come off there at once, and
 * the owner is asked in their own chat whether they go back on. How many trips it held back.
 */
export async function holdTripsForNewcomers(group: GroupRow) {
  const now = Date.now();
  const held = await holdTripsInGroup(db, { groupId: group.id, now }).catch(
    (cause: unknown) => {
      logFailure("trip group hold", cause);
      return [];
    }
  );
  if (held.length === 0) return 0;
  const { copy } = await groupWords();
  /* oxlint-disable eslint/no-await-in-loop -- A trip or two a group, in order. */
  for (const trip of held) {
    await showTrip(trip.id, { now });
    await tellOwner(group, {
      key: `trip-room:${trip.id}:${String(now)}`,
      text: fillTrip(tripWords.groupHeldAsk, {
        group: nameOf(copy, group),
        title: trip.title,
      }),
      buttons: [
        [
          {
            kind: "callback",
            label: tripWords.groupShowButton,
            value: tripKey(trip.id, "groupShow"),
          },
          {
            kind: "callback",
            label: tripWords.groupHideButton,
            value: tripKey(trip.id, "groupHide"),
          },
        ],
      ],
      askedForThisTime: false,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  traceMetric("trip.said", held.length, { kind: "group", outcome: "held" });
  return held.length;
}
