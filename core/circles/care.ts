/**
 * Care reminders (wave 9, 9A; bet F4, CR-01, decisions CR5 to CR7): a reminder that goes to a
 * person at a time on their own clock, set by them or by someone in their circle they let set
 * them, with big [Done] and [In 10 minutes] buttons, in their language. Each time it goes is an
 * occurrence, named by when it was due. A tap on [Done] settles that occurrence, and a tap on an
 * old one changes nothing. Where they let someone be told, an occurrence nobody tapped within its
 * window becomes a line to that person, through an `unconfirmed` watch of theirs. Pure.
 */
import { z } from "zod";
import { localInstant } from "../monitors/chase";
import type { CareLanguage } from "./copy";
import { circleLimits } from "./model";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

/** A time of day on a 24-hour clock, "HH:MM". */
export const careClockSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, "A time as HH:MM, 24-hour.");

/** What a care reminder says: the words of whoever set it, short, as a label. */
export const careWordsSchema = z.string().trim().min(1).max(80);

/** The date where they are, YYYY-MM-DD, and its weekday, 0 Sunday to 6 Saturday. */
function localDay(zone: string, at: number) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  return { day, weekday: new Date(`${day}T00:00:00Z`).getUTCDay() };
}

/**
 * The next time it is due, strictly after `after`: the first day from today on their clock whose
 * weekday is one of `days` (every day when there are none) at `at`. Undefined for a zone or a
 * clock that does not read.
 */
export function nextCareAt(input: {
  readonly at: string;
  readonly days: readonly number[];
  readonly zone: string;
  readonly after: number;
}): number | undefined {
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const { day, weekday } = localDay(input.zone, input.after + ahead * dayMs);
    if (input.days.length > 0 && !input.days.includes(weekday)) continue;
    const due = localInstant(`${day}T${input.at}`, input.zone);
    if (due !== undefined && due > input.after) return due;
  }
  return undefined;
}

/** "8:00 am" on their clock, as the reminder and its escalation name it. */
export function careClockShown(at: string) {
  const [hours = "0", minutes = "00"] = at.split(":");
  const hour = Number(hours);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)}:${minutes} ${hour < 12 ? "am" : "pm"}`;
}

/** Where one occurrence stands. */
export interface CareOccurrence {
  /** When this occurrence was due, which names it: epoch ms. */
  readonly dueAt: number;
  /** When it first went, if it has. */
  readonly sentAt?: number | undefined;
  readonly doneAt?: number | undefined;
  /** When it goes again after a snooze. */
  readonly snoozedUntil?: number | undefined;
  readonly snoozes: number;
}

export type CareTapOutcome =
  | { readonly outcome: "done"; readonly at: number }
  | { readonly outcome: "snoozed"; readonly until: number }
  /** A tap on an occurrence that is not the one open now, or already done: nothing changes. */
  | { readonly outcome: "passed" }
  | { readonly outcome: "already_done" };

/**
 * A tap on [Done] or [In 10 minutes], for the occurrence it was under. Only the open occurrence
 * moves, and a snooze past the last offered still counts as no answer.
 */
export function tapOnCare(input: {
  readonly open: CareOccurrence | undefined;
  readonly tapped: number;
  readonly action: "done" | "snooze";
  readonly now: number;
}): CareTapOutcome {
  const open = input.open;
  if (open === undefined || open.dueAt !== input.tapped) {
    return { outcome: "passed" };
  }
  if (open.doneAt !== undefined) return { outcome: "already_done" };
  if (input.action === "done") return { outcome: "done", at: input.now };
  if (open.snoozes >= circleLimits.snoozesPerOccurrence) {
    return { outcome: "passed" };
  }
  return {
    outcome: "snoozed",
    until: input.now + circleLimits.snoozeMinutes * minuteMs,
  };
}

/** Whether a snooze may still be offered under this occurrence's buttons. */
export function offersSnooze(occurrence: CareOccurrence) {
  return occurrence.snoozes < circleLimits.snoozesPerOccurrence;
}

/**
 * When the one told hears of an occurrence nobody tapped: its window after it first went. A snooze
 * does not move it, because a snooze is not an answer to whether it was done.
 */
export function escalationDueAt(sentAt: number, windowMinutes: number) {
  return sentAt + windowMinutes * minuteMs;
}

/** "1 hour", "45 minutes", "एक घंटे", in the language of whoever reads it. */
export function windowSaid(minutes: number, language: CareLanguage) {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    if (language === "hi") return hours === 1 ? "एक घंटे" : `${String(hours)} घंटे`;
    if (language === "hinglish")
      return hours === 1 ? "ek ghante" : `${String(hours)} ghante`;
    return hours === 1 ? "an hour" : `${String(hours)} hours`;
  }
  if (language === "hi") return `${String(minutes)} मिनट`;
  if (language === "hinglish") return `${String(minutes)} minute`;
  return `${String(minutes)} minutes`;
}

/** How long ago, roughly, for an escalation: "an hour", "45 minutes". */
export function agoSaid(ms: number, language: CareLanguage) {
  const minutes = Math.max(1, Math.round(ms / minuteMs));
  return windowSaid(
    minutes >= 60 ? Math.round(minutes / 15) * 15 : minutes,
    language
  );
}
