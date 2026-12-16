/**
 * Where a person is, as the presence store holds it (wave 8, 8F from 8E; decisions LOC1 to LOC5),
 * built on 6B's fix for live locations (F-1, LM8). One point a person: the newest of a live share
 * from their own direct chat, written over by each move and gone once the share ends. Nothing is
 * kept of where they were unless they say to keep a day of it, and then only one point every few
 * minutes, for 24 hours. A pin they give for where they parked is kept for 24 hours. 8B's arrive
 * and leave triggers and 9A's "about" lines read the newest point, never a trail. Pure.
 */

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

export const presenceLimits = {
  /** A live share that says it lasts "until stopped" is held to a day. */
  longestShareMs: 24 * hourMs,
  /** A point older than this says nothing about where they are now. */
  freshForMs: 15 * minuteMs,
  /** What the history they opt into keeps, and how often it keeps a point. */
  historyKeepsMs: 24 * hourMs,
  historyEveryMs: 5 * minuteMs,
  /** Where they said they parked. */
  parkedKeepsMs: 24 * hourMs,
  /** A location they sent this recently is the one "parked here" means. */
  pinLooksBackMs: 10 * minuteMs,
  /** "Remember where I parked" with no pin waits this long for one. */
  pinAwaitedMs: 5 * minuteMs,
} as const;

export interface PresencePoint {
  readonly latitude: number;
  readonly longitude: number;
  /** Epoch ms of the move that said so. */
  readonly at: number;
  /** Epoch ms of when the share ends. */
  readonly until: number;
}

/** The point, while its share runs; nothing once it has ended. */
export function currentPoint(
  point: PresencePoint | undefined,
  now: number
): PresencePoint | undefined {
  return point !== undefined && point.until > now ? point : undefined;
}

/** Whether the point is recent enough to say where they are now. */
export function isFresh(point: PresencePoint, now: number) {
  return now - point.at <= presenceLimits.freshForMs;
}

/** When a share that started at `sentAt` for `livePeriodSeconds` ends, held to a day. */
export function shareEndsAt(sentAt: number, livePeriodSeconds: number) {
  return (
    sentAt +
    Math.min(
      Math.max(livePeriodSeconds, 0) * 1000,
      presenceLimits.longestShareMs
    )
  );
}

/** Whether a move is kept in the history they opted into: one point every few minutes at most. */
export function keepsHistoryPoint(lastKeptAt: number | undefined, now: number) {
  return (
    lastKeptAt === undefined ||
    now - lastKeptAt >= presenceLimits.historyEveryMs
  );
}

export function validPoint(latitude: number, longitude: number) {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

const earthRadiusM = 6_371_000;

function radians(degrees: number) {
  return (degrees * Math.PI) / 180;
}

/** As the crow flies, in metres. Nothing here knows a road. */
export function straightLineM(
  from: { readonly latitude: number; readonly longitude: number },
  to: { readonly latitude: number; readonly longitude: number }
) {
  const dLat = radians(to.latitude - from.latitude);
  const dLon = radians(to.longitude - from.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(from.latitude)) *
      Math.cos(radians(to.latitude)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** "about 350 m", "about 1.2 km": rounded, and always "about", since it is a straight line. */
export function aboutDistance(metres: number) {
  if (metres < 1000) {
    return `about ${String(Math.max(10, Math.round(metres / 10) * 10))} m`;
  }
  const km = Math.round(metres / 100) / 10;
  return `about ${km.toFixed(km >= 10 ? 0 : 1)} km`;
}

/** A point as a person can read it and paste it: five decimals, about a metre. */
export function pointText(point: {
  readonly latitude: number;
  readonly longitude: number;
}) {
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
}
