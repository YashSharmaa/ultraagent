/**
 * What is remembered of one travel booking through a partner: the order, its reference, what was
 * paid, the rules it came with, every step and every receipt. The lifecycle writes it and nothing
 * else; `bridge.ts` reads it into the shared booking record (`core/bookings/model.ts`). Pure data,
 * and the interface the composition root backs with the database.
 */
import type { FeeLine, Money } from "../ports/booking/offers";
import type {
  OrderRef,
  PartnerId,
  PartnerMode,
  TravelChange,
  TravelRules,
} from "../ports/travel-partner";

/**
 * `unclear` was sent and not proved either way: never called booked, never sent again before it is
 * read back. `expired` is a hold that lapsed unpaid, which is never booked.
 */
export type TravelStatus =
  | "held"
  | "confirmed"
  | "unclear"
  | "cancelled"
  | "expired"
  | "failed";

type TravelEventKind =
  | "asked"
  | "held"
  | "booked"
  | "paid"
  | "proved"
  | "unproved"
  | "refused"
  | "change_asked"
  | "changed"
  | "cancel_asked"
  | "cancelled"
  | "expired"
  | "read_back";

export interface TravelEvent {
  readonly kind: TravelEventKind;
  readonly at: number;
  /** A code, never a person's words: `price_changed`, `hold_expired`. */
  readonly reason?: string | undefined;
}

export interface TravelReceiptNote {
  readonly kind:
    | "held"
    | "booked"
    | "paid"
    | "changed"
    | "cancelled"
    | "unclear";
  readonly at: number;
  readonly reference?: string | undefined;
  readonly text: string;
}

export interface TravelBooking {
  /** Ours, opaque. */
  readonly id: string;
  /** A keyed reference to the person, never a number or a name. */
  readonly ownerRef: string;
  readonly partner: PartnerId;
  readonly vertical: "flight" | "stay";
  readonly mode: PartnerMode;
  readonly title: string;
  readonly supplier: string;
  /** Undefined until the partner answers with one. */
  readonly order?: OrderRef | undefined;
  /** Only ever from the partner's own record, read back. */
  readonly reference?: string | undefined;
  readonly status: TravelStatus;
  readonly total: Money;
  readonly fees?: readonly FeeLine[] | undefined;
  readonly rules: TravelRules;
  readonly payBy?: string | undefined;
  readonly startsAt?: string | undefined;
  readonly endsAt?: string | undefined;
  readonly travellers: number;
  /** Every yes this booking was acted on, so the same yes never acts twice. */
  readonly keys: readonly string[];
  readonly lastChange?: TravelChange | undefined;
  readonly history: readonly TravelEvent[];
  readonly receipts: readonly TravelReceiptNote[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Where travel bookings are kept. The composition root backs it with the database. */
export interface TravelBookings {
  get(id: string): Promise<TravelBooking | undefined>;
  /** The booking a yes already acted on, so a retry returns it and never books again. */
  byKey(idempotencyKey: string): Promise<TravelBooking | undefined>;
  put(booking: TravelBooking): Promise<void>;
  /**
   * A first booking kept only where no booking holds any of its keys yet, atomically: true for the
   * first of several runs of one yes and false for every other, so a yes books once however many
   * runs of its call start at once (decision R3Y1).
   */
  claim(booking: TravelBooking): Promise<boolean>;
  /**
   * One yes's key added to a standing booking only where no booking holds it yet, atomically: one
   * run of a pay, change or cancel goes on, and every other reads what the first did (R3Y1).
   */
  claimKey(bookingId: string, idempotencyKey: string): Promise<boolean>;
  /** Held bookings, for the sweep that lapses them. */
  held(): Promise<readonly TravelBooking[]>;
  /** Every booking of one person goes: a forget or a disconnect (trust and forgetting). */
  forget(ownerRef: string): Promise<number>;
}
