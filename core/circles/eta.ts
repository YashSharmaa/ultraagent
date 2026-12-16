/**
 * "About" lines from a straight line (wave 9, 9A, from 8E; bet E1, decision CR9): how far someone is
 * from a place of theirs, and about how long that is, from the newest point of their live share in
 * 8F's presence store. No routing vendor exists, so the distance is as the crow flies, a road is
 * guessed at a third longer, and every figure is "about": a line never says "arrives at 6:42". A
 * place within a couple of hundred metres is "about there". Pure.
 */
import { straightLineM } from "../presence/latest";

/** How someone is travelling, for the speed the guess uses. */
export const etaModes = ["drive", "walk"] as const;
export type EtaMode = (typeof etaModes)[number];

export const etaLimits = {
  /** A road is about this much longer than the straight line, in a city. */
  roadOverLine: 1.35,
  /** City driving, door to door, in km/h: Indian and Australian cities at most hours. */
  driveKmh: 24,
  walkKmh: 4.5,
  /** Within this, they are about there. */
  arrivedM: 200,
  /** The smallest "when I'm N minutes away" a watch takes, and the largest. */
  shortestMinutes: 2,
  longestMinutes: 120,
} as const;

/** About how many minutes, from a straight-line distance. Never below one. */
export function etaMinutes(metres: number, mode: EtaMode) {
  const kmh = mode === "walk" ? etaLimits.walkKmh : etaLimits.driveKmh;
  const roadKm = (Math.max(0, metres) * etaLimits.roadOverLine) / 1000;
  return Math.max(1, Math.round((roadKm / kmh) * 60));
}

/** Minutes as a person says them: a few, a round number, an hour and a half. */
function minutesRounded(minutes: number) {
  if (minutes <= 3) return 3;
  if (minutes <= 20) return Math.round(minutes);
  if (minutes <= 90) return Math.round(minutes / 5) * 5;
  return Math.round(minutes / 30) * 30;
}

/** "a few minutes", "12 minutes", "an hour", "1.5 hours", in their language. */
export function minutesSaid(
  minutes: number,
  language: "en" | "hi" | "hinglish"
) {
  const rounded = minutesRounded(minutes);
  if (rounded <= 3) {
    return language === "hi"
      ? "कुछ मिनट"
      : language === "hinglish"
        ? "kuch minute"
        : "a few minutes";
  }
  if (rounded !== 60 && rounded < 90) {
    return language === "hi"
      ? `${String(rounded)} मिनट`
      : language === "hinglish"
        ? `${String(rounded)} minute`
        : `${String(rounded)} minutes`;
  }
  const hours = rounded / 60;
  const shown = Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
  if (language === "hi") return hours === 1 ? "एक घंटा" : `${shown} घंटे`;
  if (language === "hinglish")
    return hours === 1 ? "ek ghanta" : `${shown} ghante`;
  return hours === 1 ? "an hour" : `${shown} hours`;
}

export interface EtaReading {
  /** As the crow flies, in metres. */
  readonly metres: number;
  /** About how long, in minutes, by road. */
  readonly minutes: number;
  readonly arrived: boolean;
}

/** Where they are against a place, as an "about". */
export function etaOf(
  from: { readonly latitude: number; readonly longitude: number },
  to: { readonly latitude: number; readonly longitude: number },
  mode: EtaMode
): EtaReading {
  const metres = straightLineM(from, to);
  return {
    metres,
    minutes: etaMinutes(metres, mode),
    arrived: metres <= etaLimits.arrivedM,
  };
}

/**
 * Whether an ETA watch says its line now: once, the first time they are about the minutes they
 * named away or less, or there. A point that is not fresh says nothing.
 */
export function etaWatchFires(input: {
  readonly reading: EtaReading;
  readonly withinMinutes: number;
  readonly fresh: boolean;
  readonly firedAt: number | undefined;
}) {
  if (input.firedAt !== undefined || !input.fresh) return false;
  return input.reading.arrived || input.reading.minutes <= input.withinMinutes;
}
