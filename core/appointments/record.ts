/**
 * What is remembered of an appointment, its reminders and its receipts (decision APT8). The record
 * keeps the place, the time, the provider's code, its policy and how to change it, and of the
 * person only a keyed reference: never a date of birth, an insurance number or a reason for a
 * health visit, which went to the provider once and are not kept here (APT4). Pure.
 */
import type { AppointmentCategory } from "../ports/booking/appointments";
import type { BookingPolicy } from "../ports/booking-partner";
import { policyLines, wallClock } from "./policy";

export type AppointmentRoute = "partner" | "site" | "link";

export interface AppointmentRecord {
  readonly id: string;
  /** A keyed reference to the person, never a number or a name. */
  readonly ownerRef: string;
  readonly category: AppointmentCategory;
  /** The provider's adapter id or site profile id. */
  readonly via: string;
  readonly route: AppointmentRoute;
  readonly placeName: string;
  /** What it is, as the provider names it: "Women's cut", "Standard consult". */
  readonly service: string;
  /** Local to the place, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  /** IANA, the place's own clock. */
  readonly timeZone: string;
  readonly externalId?: string | undefined;
  /** The provider's own ids for the place, the service and the practitioner, to move it there. */
  readonly locationId?: string | undefined;
  readonly serviceId?: string | undefined;
  readonly staffId?: string | undefined;
  /** The last yes acted on, so the same yes is never acted on twice (TAT3). */
  readonly lastYes?: string | undefined;
  /** Only ever from a proof. */
  readonly confirmationCode?: string | undefined;
  readonly policy: BookingPolicy;
  readonly manageLink?: string | undefined;
  readonly status: "confirmed" | "unclear" | "cancelled";
}

export interface Reminder {
  readonly kind: "day_before" | "soon" | "last_free_cancel";
  /** Local to the place, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly text: string;
}

/** A local time moved by minutes, on the same wall clock. */
function shift(local: string, minutes: number) {
  const at = new Date(`${local}:00Z`).getTime() + minutes * 60_000;
  return new Date(at).toISOString().slice(0, 16);
}

/**
 * The day before at the same time, two hours before, and, where a free cancel ends more than a
 * day out, the evening before it ends, so "can I still move it?" is asked while it is still free.
 * Only those still ahead of `nowLocal`.
 */
export function remindersFor(
  record: AppointmentRecord,
  nowLocal: string
): readonly Reminder[] {
  if (record.status === "cancelled") return [];
  const service = `${record.service} at ${record.placeName}`;
  const plan: Reminder[] = [
    {
      kind: "day_before",
      at: shift(record.at, -24 * 60),
      text: `Tomorrow: ${service}, ${wallClock(record.at)}.`,
    },
    {
      kind: "soon",
      at: shift(record.at, -120),
      text: `In two hours: ${service}.`,
    },
  ];
  const cancelBy = record.policy.cancelBy?.slice(0, 16);
  if (cancelBy && cancelBy < shift(record.at, -24 * 60)) {
    plan.push({
      kind: "last_free_cancel",
      at: shift(cancelBy, -12 * 60),
      text: `Last chance to cancel or move ${service} free: until ${wallClock(cancelBy)}.`,
    });
  }
  return plan
    .filter((one) => one.at > nowLocal)
    .toSorted((a, b) => a.at.localeCompare(b.at));
}

export type ReceiptKind = "booked" | "changed" | "cancelled";

/** A receipt's lines, from the record after a proof. Never written without a code. */
export function receiptLines(
  kind: ReceiptKind,
  record: AppointmentRecord
): readonly string[] {
  const code = record.confirmationCode;
  const head =
    kind === "cancelled"
      ? `Cancelled: ${record.service} at ${record.placeName}, ${wallClock(record.at)}.`
      : `${kind === "changed" ? "Moved" : "Booked"}: ${record.service} at ${record.placeName}, ${wallClock(record.at)}.`;
  return [
    head,
    ...(code ? [`Reference ${code}.`] : []),
    ...(kind === "cancelled" ? [] : policyLines(record.policy)),
    ...(record.manageLink && kind !== "cancelled"
      ? [`Manage it: ${record.manageLink}`]
      : []),
  ];
}
