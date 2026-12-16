/**
 * The reminders a booking brings (decision BKR8): one before it, and one before its free
 * cancellation ends where missing it costs money. Planned from the record alone, each with a key
 * that holds the booking and its time, so a change plans again and the old ones are dropped by
 * key, and a cancel drops them all. Never in their night, never in the past, never after the
 * booking itself. The schedules take them from here (integration request BK-3). Pure.
 */
import { localInstant, offNight } from "../monitors/chase";
import type { BookingRecord, BookingVertical } from "./model";
import { isLive, isOrderVertical } from "./model";
import { bookingLine } from "./find";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

/** How long before it starts the reminder goes, per vertical. */
const leadBefore: Readonly<Record<BookingVertical, number>> = {
  table: 3 * hourMs,
  flight: 24 * hourMs,
  stay: 24 * hourMs,
  event: 4 * hourMs,
  // An order happens now: tracking tells them, never a reminder before it (ODC-2).
  food: 0,
  grocery: 0,
  ride: 0,
};

/** A reminder closer to it than this is no use: they are already on their way. */
const tooClose = 45 * minuteMs;

export type ReminderKind = "before" | "cancel_by";

export interface PlannedReminder {
  /** Holds the booking, the kind and the moment, so a re-plan finds what changed. */
  readonly key: string;
  readonly bookingId: string;
  readonly kind: ReminderKind;
  /** Epoch ms. */
  readonly dueAt: number;
  readonly lines: readonly string[];
}

/** A moment out of their night, moved earlier where the later side would pass `latest`. */
function sendable(at: number, zone: string, latest: number) {
  const moved = offNight(at, zone);
  if (moved < latest) return moved;
  // The morning after is too late: the evening before, at 19:00 on their clock.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    at - 12 * hourMs
  );
  return localInstant(`${day}T19:00`, zone) ?? at;
}

export function planReminders(
  record: BookingRecord,
  now: number,
  /** The person's own zone, where it differs from the venue's: their night is what counts. */
  personZone?: string
): readonly PlannedReminder[] {
  if (
    !isLive(record) ||
    record.status === "unclear" ||
    isOrderVertical(record.vertical)
  )
    return [];
  const zone = personZone ?? record.venue.timeZone;
  const startsAt = localInstant(record.at, record.venue.timeZone);
  if (startsAt === undefined || startsAt - now < tooClose) return [];
  const planned: PlannedReminder[] = [];
  const line = bookingLine(record);

  const before = sendable(
    Math.max(startsAt - leadBefore[record.vertical], now + 5 * minuteMs),
    zone,
    startsAt - tooClose
  );
  if (before > now && before <= startsAt - tooClose) {
    planned.push({
      key: `${record.id}:before:${record.at}`,
      bookingId: record.id,
      kind: "before",
      dueAt: before,
      lines: [
        `Reminder: ${line}.`,
        ...(record.confirmationCode && record.confirmationCode !== "by-phone"
          ? [`Confirmation ${record.confirmationCode}.`]
          : []),
        "Say if you want it moved or cancelled.",
      ],
    });
  }

  const costs =
    record.policy.deposit !== undefined ||
    record.policy.noShowFee !== undefined;
  const cancelBy =
    record.policy.cancelBy === undefined
      ? undefined
      : Date.parse(record.policy.cancelBy);
  if (costs && cancelBy !== undefined && Number.isFinite(cancelBy)) {
    const due = sendable(cancelBy - 3 * hourMs, zone, cancelBy - 30 * minuteMs);
    if (due > now && due < cancelBy && due < before) {
      planned.push({
        key: `${record.id}:cancel_by:${record.policy.cancelBy ?? ""}`,
        bookingId: record.id,
        kind: "cancel_by",
        dueAt: due,
        lines: [
          `Free cancellation for ${line} ends soon.`,
          "After that the place keeps the deposit or charges the fee. Still going?",
        ],
      });
    }
  }
  return planned.toSorted((left, right) => left.dueAt - right.dueAt);
}

/** What a change does to the plan: the keys to drop and the reminders to add. */
export function replanReminders(
  before: readonly PlannedReminder[],
  after: readonly PlannedReminder[]
) {
  const keep = new Set(after.map((one) => one.key));
  const had = new Set(before.map((one) => one.key));
  return {
    drop: before.filter((one) => !keep.has(one.key)).map((one) => one.key),
    add: after.filter((one) => !had.has(one.key)),
  };
}
