/**
 * The pinned itinerary (decision TR3): one message at the top of their chat that holds the trip,
 * drawn from its row every time and changed in place when anything on it changes: a status read, a
 * gate, a leave-by time, a receipt. Its first line is all a pinned bar shows, so it says the next
 * flight and, on the day, how it stands. The same drawing serves a group the trip is pinned in
 * (TR9), with no booking reference and no expenses, and with every flight held back while someone
 * new in the room waits on the owner's yes (GR14's rule). Every word is code's own. Pure.
 */
import { errandKey } from "../errands/model";
import type { Button, ButtonRows } from "../ports/channel";
import { airportWords } from "./airports";
import { flightOf } from "./model";
import type { TripLeg, TripView } from "./model";
import { departsAt, zoneAt } from "./time";
import {
  clockWords,
  dayWords,
  fillTrip,
  instantClock,
  receiptsWords,
  statusShort,
  tripWords,
} from "./words";

/** The first line's limit, as a pinned bar shows it. */
const itineraryFirstLineChars = 64;

/** Callback keys for a trip's own buttons: `j:<eight of its id>:<letter>`. */
const tripActions = {
  faster: "f",
  hourly: "h",
  expenses: "e",
  workbook: "w",
  takeOffer: "y",
  declineOffer: "n",
  groupShow: "p",
  groupHide: "k",
  notExpense: "x",
} as const;
export type TripAction = keyof typeof tripActions;

const tripActionNames: readonly TripAction[] = [
  "faster",
  "hourly",
  "expenses",
  "workbook",
  "takeOffer",
  "declineOffer",
  "groupShow",
  "groupHide",
  "notExpense",
];
const lettersToAction: ReadonlyMap<string, TripAction> = new Map(
  tripActionNames.map((action) => [tripActions[action], action])
);

/** Eight characters of an id, which a button carries. */
function shortTripId(id: string) {
  return id.replaceAll("-", "").slice(0, 8);
}

export function tripKey(id: string, action: TripAction) {
  return `j:${shortTripId(id)}:${tripActions[action]}`;
}

export function readTripKey(
  value: string
): { readonly id: string; readonly action: TripAction } | undefined {
  const match = /^j:([0-9a-f]{8}):([a-z])$/u.exec(value);
  const action =
    match?.[2] === undefined ? undefined : lettersToAction.get(match[2]);
  if (!match?.[1] || action === undefined) return undefined;
  return { id: match[1], action };
}

export interface ItineraryInput {
  readonly trip: Pick<
    TripView,
    | "id"
    | "title"
    | "reference"
    | "airline"
    | "legs"
    | "state"
    | "status"
    | "everyMinutes"
  >;
  /** Its #n, for the stop button. */
  readonly handle?: number | undefined;
  readonly now: number;
  /** Their own zone, for an airport we do not know. */
  readonly zone: string;
  /** Check-in for the next journey: when it opens, and the airline's site to do it on. */
  readonly checkIn?:
    | {
        readonly opensAt: number;
        readonly open: boolean;
        readonly site?: string | undefined;
        readonly url?: string | undefined;
      }
    | undefined;
  /** The leave-by time worked out for today's flight, if any. */
  readonly leaveBy?:
    | { readonly leaveAt: number; readonly zone: string }
    | undefined;
  readonly expenses?:
    | { readonly count: number; readonly totals?: string | undefined }
    | undefined;
  /** Drawn for a group: no booking reference, expenses or Leave-by, and held while the room waits. */
  readonly group?:
    | { readonly held: boolean; readonly owner: string }
    | undefined;
}

export interface Itinerary {
  readonly text: string;
  /** The same without what only the clock changes: a change here is news. */
  readonly content: string;
  readonly firstLine: string;
  readonly buttons?: ButtonRows | undefined;
  /** The trip is over, and the itinerary takes no more changes. */
  readonly settled: boolean;
}

/** The leg still to fly, or the last one once all have flown. */
export function nextLegIndex(
  legs: readonly TripLeg[],
  now: number,
  zone: string
) {
  const at = legs.findIndex((leg) => {
    const leaves = departsAt(leg, zone);
    return leaves === undefined || leaves > now - 3 * 60 * 60_000;
  });
  return at === -1 ? Math.max(0, legs.length - 1) : at;
}

function legBlock(
  input: ItineraryInput,
  leg: TripLeg,
  index: number,
  today: boolean
) {
  const status = input.trip.state.status[String(index)];
  const zone = zoneAt(leg.from, input.zone);
  const lines = [
    `${dayWords(leg.departs.slice(0, 10))} · ${flightOf(leg)}`,
    `${clockWords(leg.departs.slice(11, 16))} ${airportWords(leg.from)} → ${leg.arrives ? `${clockWords(leg.arrives.slice(11, 16))} ` : ""}${airportWords(leg.to)}${leg.terminal ? ` · ${leg.terminal}` : ""}`,
  ];
  if (status !== undefined) lines.push(statusShort(status, zone));
  if (today && status === undefined && input.group === undefined) {
    lines.push(
      leg.statusPage === undefined
        ? "Status: not watched (send me its status page)"
        : `Status read every ${input.trip.everyMinutes < 60 ? `${String(input.trip.everyMinutes)} min` : "hour"} today`
    );
  }
  return lines.join("\n");
}

/** Whether a wall time's day is today on the clock where it happens. */
function isToday(leg: TripLeg, now: number, zone: string) {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: zoneAt(leg.from, zone),
  }).format(now);
  return leg.departs.slice(0, 10) === day;
}

/** The trip as its pinned message shows it now. */
export function itineraryOf(input: ItineraryInput): Itinerary {
  const { trip, now, zone } = input;
  const settled = trip.status === "done" || trip.status === "cancelled";
  const nextIndex = nextLegIndex(trip.legs, now, zone);
  const next = trip.legs[nextIndex];
  const nextStatus = trip.state.status[String(nextIndex)];
  const held = input.group?.held === true;
  const head = next
    ? `${trip.title}: ${flightOf(next)} ${dayWords(next.departs.slice(0, 10)).split(" ")[0] ?? ""} ${clockWords(next.departs.slice(11, 16))}${
        nextStatus?.state === "delayed" && nextStatus.delayMinutes
          ? `, delayed ${String(nextStatus.delayMinutes)} min`
          : nextStatus?.state === "cancelled"
            ? ", cancelled"
            : ""
      }`
    : trip.title;
  const firstLine = held
    ? trip.title
    : (settled ? `${trip.title}: over` : head).slice(
        0,
        itineraryFirstLineChars
      );
  const blocks: string[] = [firstLine];
  if (input.group === undefined && (trip.reference || trip.airline)) {
    blocks.push(
      [trip.reference ? `Booking ${trip.reference}` : undefined, trip.airline]
        .filter(Boolean)
        .join(" · ")
    );
  }
  if (input.group === undefined && trip.status === "paused") {
    blocks.push("Paused: nothing is checked or said until you resume it.");
  }
  if (held) {
    blocks.push(fillTrip(tripWords.groupHeld, { owner: input.group.owner }));
  } else {
    for (const [index, leg] of trip.legs.entries()) {
      blocks.push(
        legBlock(input, leg, index, !settled && isToday(leg, now, zone))
      );
    }
  }
  const tail: string[] = [];
  if (!settled && !held && input.checkIn !== undefined) {
    const at = instantClock(input.checkIn.opensAt, zone);
    tail.push(
      input.checkIn.open
        ? `Check-in is open${input.checkIn.site ? ` on ${input.checkIn.site}` : ""}`
        : `Check-in opens ${dayWords(new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(input.checkIn.opensAt))}, ${at}`
    );
  }
  // The owner's own Leave-by is worked out from where they are, so it never goes into a room
  // (cold audit 68).
  if (
    input.group === undefined &&
    !settled &&
    !held &&
    input.leaveBy !== undefined
  ) {
    tail.push(
      `Leave by about ${instantClock(input.leaveBy.leaveAt, input.leaveBy.zone)}`
    );
  }
  if (
    input.group === undefined &&
    input.expenses !== undefined &&
    input.expenses.count > 0
  ) {
    tail.push(
      `Expenses: ${receiptsWords(input.expenses.count)}${input.expenses.totals ? `, ${input.expenses.totals}` : ""}`
    );
  }
  if (tail.length > 0) blocks.push(tail.join("\n"));
  const text = blocks.join("\n\n");
  // A status read changes only its clock when nothing about the flight changed: the citation's
  // time is left out of what counts as news.
  const content = text.replaceAll(/\([^()]*\d{1,2}:\d{2} [ap]m\)/gu, "()");
  const buttons: Button[][] = [];
  if (input.group === undefined && !settled) {
    const row: Button[] = [];
    if (input.checkIn?.open === true && input.checkIn.url !== undefined) {
      row.push({
        kind: "url",
        label: fillTrip(tripWords.checkInButton, {
          site: input.checkIn.site ?? "the airline's site",
        }).slice(0, 64),
        value: input.checkIn.url,
      });
    }
    if ((input.expenses?.count ?? 0) > 0) {
      row.push({
        kind: "callback",
        label: "Expenses",
        value: tripKey(trip.id, "expenses"),
      });
    }
    if (input.handle !== undefined) {
      row.push({
        kind: "callback",
        label: `Stop #${String(input.handle)}`,
        value: errandKey(input.handle, "cancel"),
      });
    }
    if (row.length > 0) buttons.push(row);
  }
  return {
    text,
    content,
    firstLine,
    buttons: buttons.length > 0 ? buttons : undefined,
    settled,
  };
}
