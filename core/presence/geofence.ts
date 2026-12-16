/**
 * Arrive and leave triggers (wave 8, 8B, from 8E; decisions AT9 and AT10; GAP-34, LC-03): "remind me
 * to pick up the dry cleaning when I leave work". A place is a point and a radius they gave us, by a
 * location they shared or a place of theirs we already hold, never one a page or a forward supplied.
 * Each newest point of a live share is judged against it in code, with a band around the edge so a
 * phone's wobble at the door is never an arrival and a leaving at once. Where they are not sharing,
 * a time they gave (6 pm) stands in: at that time, with no live point, the reminder goes anyway and
 * says why. Nothing here keeps a trail: the judge reads the newest point and keeps only which side
 * of the edge it was on. Pure.
 */
import { z } from "zod";
import { formats } from "../ports/formats";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

// Their clock. Kept here, with nothing imported but zod, because the monitors' own model reads
// this file to define the place kind, and the monitors' clock helpers read that model.

/** The date it is where they are, YYYY-MM-DD, and its weekday, 0 Sunday to 6 Saturday. */
function localDay(zone: string, at: number) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  return { day, weekday: new Date(`${day}T00:00:00Z`).getUTCDay() };
}

/** How far ahead of UTC a zone's clock is at that moment, in ms. */
function offsetAt(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute")
  );
  return asUtc - Math.floor(at / minuteMs) * minuteMs;
}

/** The moment a wall-clock time on a day is where they are, twice over for a clock change. */
function localInstant(day: string, clock: string, zone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  const time = /^(\d{2}):(\d{2})$/u.exec(clock);
  if (!match || !time) return undefined;
  const wall = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(time[1]),
    Number(time[2])
  );
  const first = wall - offsetAt(zone, wall);
  return wall - offsetAt(zone, first);
}

/** Limits, the same everywhere. */
export const placeLimits = {
  /** A place is at least this wide, since a phone's fix in a building wanders this far. */
  smallestRadiusM: 50,
  defaultRadiusM: 150,
  largestRadiusM: 2000,
  /** The band past the edge that still counts as there, so leaving is a clear step out. */
  leaveBandShare: 0.25,
  leaveBandMinM: 75,
  /** A live point older than this says nothing about where they are now. */
  freshForMs: 15 * minuteMs,
  /** Without a move, a place is looked at again this often, so a share that ended is noticed. */
  lookEveryMs: 15 * minuteMs,
} as const;

/** A place of theirs: a name they use for it, and where it is. */
export const placeSchema = z.strictObject({
  /** "work", "home", "the gym": their word for it, as the reminder says it back. */
  name: z.string().trim().min(1).max(40),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusM: z
    .number()
    .int()
    .min(placeLimits.smallestRadiusM)
    .max(placeLimits.largestRadiusM)
    .default(placeLimits.defaultRadiusM),
});
export type Place = z.infer<typeof placeSchema>;

export const placeMoves = ["arrive", "leave"] as const;
export type PlaceMove = (typeof placeMoves)[number];

/** What the judge keeps between looks: which side of the edge they were last seen on, and when. */
export const placeStateSchema = z.strictObject({
  inside: z.boolean().optional(),
  /** Epoch ms of the point that said so. */
  seenAt: z.number().optional(),
  /** The day, where they are, it last went, so a repeating one goes once a day. */
  firedDay: formats.isoDate().optional(),
});
export type PlaceState = z.infer<typeof placeStateSchema>;

/** The newest point of a live share, as the store holds it. */
export interface LivePoint {
  readonly latitude: number;
  readonly longitude: number;
  /** Epoch ms of the move that put it there. */
  readonly at: number;
  /** Epoch ms the share ends. */
  readonly until: number;
}

/** What a place trigger came to: it goes, because of a move or the time standing in, or not yet. */
export type PlaceJudgement =
  | {
      readonly outcome: "fire";
      readonly how: "arrive" | "leave" | "fallback";
      readonly state: PlaceState;
    }
  | { readonly outcome: "wait"; readonly state: PlaceState };

const earthRadiusM = 6_371_008.8;

function radians(degrees: number) {
  return (degrees * Math.PI) / 180;
}

/** The distance between two points on the earth, in metres (haversine). */
export function distanceMetres(
  one: { readonly latitude: number; readonly longitude: number },
  other: { readonly latitude: number; readonly longitude: number }
) {
  const dLat = radians(other.latitude - one.latitude);
  const dLon = radians(other.longitude - one.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(one.latitude)) *
      Math.cos(radians(other.latitude)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** How far past the edge still counts as there. */
function leaveBandM(place: Place) {
  return Math.max(
    placeLimits.leaveBandMinM,
    place.radiusM * placeLimits.leaveBandShare
  );
}

/**
 * Which side of the place a point is on: inside the radius, outside the band past it, or in the band,
 * where it says nothing new.
 */
export function sideOf(place: Place, point: LivePoint) {
  const metres = distanceMetres(place, point);
  if (metres <= place.radiusM) return "inside" as const;
  if (metres > place.radiusM + leaveBandM(place)) return "outside" as const;
  return "edge" as const;
}

/** A live point that still says where they are now. */
function isLiveNow(point: LivePoint | undefined, now: number) {
  return (
    point !== undefined &&
    point.until > now &&
    now - point.at <= placeLimits.freshForMs
  );
}

/** Today's fallback moment where they are, or nothing when none was given or it is unreadable. */
function fallbackToday(
  fallbackAt: string | undefined,
  zone: string,
  now: number
) {
  if (fallbackAt === undefined) return undefined;
  return localInstant(localDay(zone, now).day, fallbackAt, zone);
}

/**
 * One look at a place trigger. A move counts only from a live point: arriving is inside after
 * being outside or unseen, leaving is outside after being seen inside. With no live point, the time
 * they gave stands in once it has come, once a day. `days` holds which weekdays it may go on, where
 * they are; left out, any.
 */
export function judgePlace(input: {
  readonly place: Place;
  readonly on: PlaceMove;
  readonly state: PlaceState;
  readonly point: LivePoint | undefined;
  readonly fallbackAt?: string | undefined;
  readonly days?: readonly number[] | undefined;
  readonly zone: string;
  readonly now: number;
}): PlaceJudgement {
  const { now, zone } = input;
  const today = localDay(zone, now);
  const firedToday = input.state.firedDay === today.day;
  const dayAllowed =
    input.days === undefined ||
    input.days.length === 0 ||
    input.days.includes(today.weekday);
  const live = isLiveNow(input.point, now) ? input.point : undefined;
  let state: PlaceState = input.state;
  if (live !== undefined) {
    const side = sideOf(input.place, live);
    const before = input.state.inside;
    const nowInside =
      side === "inside" ? true : side === "outside" ? false : before;
    state = {
      ...input.state,
      inside: nowInside,
      seenAt: side === "edge" ? input.state.seenAt : live.at,
    };
    const moved =
      input.on === "arrive"
        ? side === "inside" && before !== true
        : side === "outside" && before === true;
    if (moved && dayAllowed && !firedToday) {
      return {
        outcome: "fire",
        how: input.on,
        state: { ...state, firedDay: today.day },
      };
    }
    return { outcome: "wait", state };
  }
  const fallback = fallbackToday(input.fallbackAt, zone, now);
  if (
    fallback !== undefined &&
    now >= fallback &&
    dayAllowed &&
    !firedToday &&
    // Seen there already, an arrival has happened; seen gone, so has a leaving.
    !(input.on === "arrive" && input.state.inside === true)
  ) {
    return {
      outcome: "fire",
      how: "fallback",
      state: { ...state, firedDay: today.day },
    };
  }
  return { outcome: "wait", state };
}

/**
 * When to look again with no move: today's fallback moment if it is still to come, else the next
 * day's where it repeats, and never later than `lookEveryMs` while a share may be running.
 */
export function nextPlaceLookAt(input: {
  readonly fallbackAt?: string | undefined;
  readonly zone: string;
  readonly now: number;
  readonly firedToday: boolean;
}) {
  const soon = input.now + placeLimits.lookEveryMs;
  const today = fallbackToday(input.fallbackAt, input.zone, input.now);
  if (today !== undefined && today > input.now && !input.firedToday) {
    return Math.min(today, soon);
  }
  if (input.fallbackAt !== undefined) {
    const tomorrow = fallbackToday(
      input.fallbackAt,
      input.zone,
      input.now + dayMs
    );
    if (tomorrow !== undefined) return Math.min(tomorrow, soon);
  }
  return soon;
}
