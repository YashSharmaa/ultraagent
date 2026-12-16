/**
 * Delivery slots (round 2b, builder GR, decision GRQ4): choosing one the person will be in for,
 * saying what it costs, and the follow-up when the slot they chose is gone or they want another.
 *
 * A slot is offered only when the store says it is available, it has not started, and it fits
 * what they asked for (a day, after, before, a fee cap). The cheapest that fits wins, then the
 * soonest. Nothing fits: the nearest available ones are offered instead, never one picked for them.
 * Pure.
 */
import type { Money } from "../ports/booking/offers";
import type { DeliverySlot } from "../ports/booking/groceries";

export interface SlotWish {
  /** Local YYYY-MM-DD. */
  readonly day?: string | undefined;
  /** Local HH:MM: the slot starts at or after. */
  readonly after?: string | undefined;
  /** Local HH:MM: the slot ends at or before. */
  readonly before?: string | undefined;
  /** The most the slot itself may cost. */
  readonly maxFee?: Money | undefined;
}

/** The local date and time as the store wrote them, from an ISO string with an offset. */
function local(iso: string) {
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

const feeOf = (slot: DeliverySlot) => slot.fee?.amountMinor ?? 0;

export function fits(slot: DeliverySlot, wish: SlotWish, now: number) {
  if (!slot.available || Date.parse(slot.start) <= now) return false;
  const start = local(slot.start);
  const end = local(slot.end);
  if (wish.day && start.day !== wish.day) return false;
  if (wish.after && start.time < wish.after) return false;
  if (wish.before && (end.day !== start.day || end.time > wish.before))
    return false;
  if (wish.maxFee) {
    if (slot.fee && slot.fee.currency !== wish.maxFee.currency) return false;
    if (feeOf(slot) > wish.maxFee.amountMinor) return false;
  }
  return true;
}

export type SlotChoice =
  | {
      readonly kind: "chosen";
      readonly slot: DeliverySlot;
      readonly others: readonly DeliverySlot[];
    }
  | { readonly kind: "none_fit"; readonly nearest: readonly DeliverySlot[] }
  | { readonly kind: "none_open" };

/** The slot that fits best, with up to two others that fit, or the nearest open ones. */
export function pickSlot(
  slots: readonly DeliverySlot[],
  wish: SlotWish,
  now: number
): SlotChoice {
  const open = slots
    .filter((slot) => slot.available && Date.parse(slot.start) > now)
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  if (open.length === 0) return { kind: "none_open" };
  const fitting = open
    .filter((slot) => fits(slot, wish, now))
    .toSorted(
      (a, b) => feeOf(a) - feeOf(b) || Date.parse(a.start) - Date.parse(b.start)
    );
  const [best, ...rest] = fitting;
  if (!best) return { kind: "none_fit", nearest: open.slice(0, 3) };
  return { kind: "chosen", slot: best, others: rest.slice(0, 2) };
}

/** "Sat 15 Nov, 18:00 to 19:00", from the store's own clock. */
export function slotWords(slot: DeliverySlot) {
  if (slot.label) return slot.label;
  const start = local(slot.start);
  const end = local(slot.end);
  const day = new Date(`${start.day}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return `${day}, ${start.time} to ${end.time}`;
}

/**
 * After a place refused the slot (gone or full), or when they ask to move it: the same wish against
 * the store's slots now, never the one that failed.
 */
export function reslot(
  slots: readonly DeliverySlot[],
  failedSlotId: string,
  wish: SlotWish,
  now: number
): SlotChoice {
  return pickSlot(
    slots.filter((slot) => slot.slotId !== failedSlotId),
    wish,
    now
  );
}
