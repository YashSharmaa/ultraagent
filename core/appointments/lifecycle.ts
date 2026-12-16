/**
 * An appointment's life on a provider's own interface (decisions APT5 to APT8): a slot is shown
 * with its policy in words before the yes; the yes is bound to that slot, that price and that
 * policy, and a write whose slot now says otherwise is not sent but shown again; a booking is
 * called booked only on a proof; a move goes in place where the provider can, and otherwise books
 * the new time first and cancels the old one only once the new one is proved; a cancel past the
 * free window, or one that costs a fee, needs a yes to that fee. A write whose answer was lost is
 * never sent again unless the provider honours our idempotency key: it is read back, or left
 * `unclear` for the person, never guessed. Pure apart from the port it is given.
 */
import type { Money } from "../ports/booking/offers";
import { PartnerRefusedError } from "../ports/booking-partner";
import type { PartnerRefusal } from "../ports/booking-partner";
import type {
  AppointmentBooking,
  AppointmentCategory,
  AppointmentClient,
  AppointmentPartnerPort,
  AppointmentSlot,
  ClientField,
} from "../ports/booking/appointments";
import type { Ctl } from "../ports/common";
import type { Proof } from "../bookings/proof";
import { clientFor } from "./client";
import { appointmentProviders } from "./providers";
import { cancelVerdict, policyLines, samePolicy } from "./policy";
import type { CancelVerdict } from "./policy";
import { proofOfAppointment, proofOfAppointmentCancel } from "./proof";
import type { AppointmentAsk } from "./proof";

/** What the person said yes to: one slot, at one price, under one policy. */
export interface AppointmentApproval {
  readonly slotKey: string;
  readonly price?: Money | undefined;
  readonly policy: AppointmentSlot["policy"];
  /** The lines they were shown, kept with the yes for the record. */
  readonly shown: readonly string[];
  /** A fee they agreed to for a late cancel or move, in its own words. */
  readonly acceptedFee?: Money | undefined;
}

export function slotKey(slot: AppointmentSlot) {
  return [
    slot.locationId,
    slot.serviceId ?? "",
    slot.staffId ?? "",
    slot.at,
  ].join("|");
}

/** What is said before the yes, and the yes it asks for. */
export interface Presented {
  readonly lines: readonly string[];
  readonly approval: AppointmentApproval;
}

/** What is said before the yes: the slot, its price and its policy, never without the policy. */
export function present(slot: AppointmentSlot, placeName: string): Presented {
  const shown = policyLines(slot.policy);
  return {
    lines: [`${placeName}, ${slot.at.replace("T", " at ")}.`, ...shown],
    approval: {
      slotKey: slotKey(slot),
      price: slot.price,
      policy: slot.policy,
      shown,
    },
  };
}

export type AppointmentOutcome =
  | {
      readonly kind: "done";
      readonly booking: AppointmentBooking;
      readonly proof: Extract<Proof, { kind: "proved" }>;
    }
  /** The slot now says something else than what they said yes to: show it again. */
  | { readonly kind: "ask_again"; readonly lines: readonly string[] }
  /** A late cancel or move: it costs this, or the place may refuse. Ask, in these words. */
  | {
      readonly kind: "fee_needs_yes";
      readonly verdict: CancelVerdict;
      readonly lines: readonly string[];
    }
  | { readonly kind: "refused"; readonly refusal: PartnerRefusal | "cannot" }
  /** The provider's form requires these and the person has not given them: ask for these only. */
  | { readonly kind: "needs_details"; readonly missing: readonly ClientField[] }
  /** Booked, but not as asked. Never called booked: say what it shows. */
  | {
      readonly kind: "mismatch";
      readonly booking: AppointmentBooking;
      readonly proof: Proof;
    }
  /** Nothing proves it either way: read it back before anything else, never send again. */
  | {
      readonly kind: "unclear";
      readonly reason: string;
      readonly booking?: AppointmentBooking | undefined;
    };

function bound(slot: AppointmentSlot, approval: AppointmentApproval) {
  const samePrice =
    (slot.price === undefined && approval.price === undefined) ||
    (slot.price !== undefined &&
      approval.price !== undefined &&
      slot.price.currency === approval.price.currency &&
      slot.price.amountMinor <= approval.price.amountMinor);
  return (
    slotKey(slot) === approval.slotKey &&
    samePrice &&
    samePolicy(slot.policy, approval.policy)
  );
}

async function settle(
  port: AppointmentPartnerPort,
  ask: AppointmentAsk,
  write: () => Promise<AppointmentBooking>,
  ctl: Ctl
): Promise<AppointmentOutcome> {
  let booking: AppointmentBooking;
  try {
    booking = await write();
  } catch (error) {
    if (error instanceof PartnerRefusedError) {
      return { kind: "refused", refusal: error.refusal };
    }
    if (!port.can.idempotentBook)
      return { kind: "unclear", reason: "answer_lost" };
    try {
      booking = await write();
    } catch (again) {
      if (again instanceof PartnerRefusedError) {
        return { kind: "refused", refusal: again.refusal };
      }
      return { kind: "unclear", reason: "answer_lost" };
    }
  }
  let proof = proofOfAppointment(ask, booking);
  if (proof.kind === "unproved" && port.can.lookup) {
    const read = await port.lookup(booking.bookingId, ctl).catch(() => null);
    if (read) {
      booking = read;
      proof = proofOfAppointment(ask, read);
    }
  }
  switch (proof.kind) {
    case "proved":
      return { kind: "done", booking, proof };
    case "mismatch":
      return { kind: "mismatch", booking, proof };
    case "refuted":
      return { kind: "refused", refusal: "not_allowed" };
    default:
      return { kind: "unclear", reason: proof.reason, booking };
  }
}

export interface BookInput {
  readonly port: AppointmentPartnerPort;
  readonly slot: AppointmentSlot;
  readonly approval: AppointmentApproval;
  readonly ask: AppointmentAsk;
  /** Decides what of the person may go: a health booking takes the least (APT4, MKV2). */
  readonly category: AppointmentCategory;
  readonly client: AppointmentClient;
  /** Optional fields the person chose to give for this health booking, such as insurance. */
  readonly chosen?: readonly ClientField[] | undefined;
  readonly reasonId?: string | undefined;
  readonly note?: string | undefined;
  readonly idempotencyKey: string;
}

type Outgoing =
  | {
      readonly kind: "send";
      readonly client: AppointmentClient;
      readonly note?: string | undefined;
    }
  | {
      readonly kind: "needs_details";
      readonly missing: readonly ClientField[];
    };

/**
 * A health booking by either word: the call's category, which is the model's, or the partner's own
 * listing, which is ours (field round 2's verify, F2Y4). A health partner's booking called
 * "wellness" still sends the least.
 */
export function isHealthBooking(
  category: AppointmentCategory,
  partner: string
) {
  return (
    category === "health" ||
    appointmentProviders.some(
      (provider) =>
        provider.category === "health" &&
        (provider.id === partner || provider.api?.adapterId === partner)
    )
  );
}

/**
 * What of the person and their words leaves for this provider (APT4, decision MKV2): only the
 * client fields its own form takes, and on a health booking only the required ones plus those the
 * person chose to give, with no free-text note at all. Here, on the one path every partner booking
 * takes, so no caller and no adapter can send more than the booking needs.
 */
function outgoing(input: BookInput): Outgoing {
  const health = isHealthBooking(input.category, input.port.partner);
  const pick = clientFor(
    input.port.needs,
    input.client,
    health ? (input.chosen ?? []) : (input.port.needs.optional ?? [])
  );
  if (pick.kind === "ask")
    return { kind: "needs_details", missing: pick.missing };
  const note = health ? undefined : input.note?.trim().slice(0, 200);
  return {
    kind: "send",
    client: pick.client,
    note: note === "" ? undefined : note,
  };
}

export function bookAppointment(
  input: BookInput,
  ctl: Ctl
): Promise<AppointmentOutcome> {
  if (!input.port.can.book) {
    return Promise.resolve({ kind: "refused", refusal: "cannot" });
  }
  if (!bound(input.slot, input.approval)) {
    return Promise.resolve({
      kind: "ask_again",
      lines: present(input.slot, input.ask.placeName).lines,
    });
  }
  const out = outgoing(input);
  if (out.kind === "needs_details") return Promise.resolve(out);
  return settle(
    input.port,
    input.ask,
    () =>
      input.port.book(
        {
          slot: input.slot,
          client: out.client,
          reasonId: input.reasonId,
          note: out.note,
          idempotencyKey: input.idempotencyKey,
        },
        ctl
      ),
    ctl
  );
}

function feeGate(
  booking: AppointmentBooking,
  now: number,
  which: "cancel" | "change",
  acceptedFee: Money | undefined
): AppointmentOutcome | undefined {
  const verdict = cancelVerdict(booking.policy, now, which);
  if (verdict.kind === "free") return undefined;
  if (
    verdict.kind === "fee" &&
    acceptedFee !== undefined &&
    acceptedFee.currency === verdict.fee.currency &&
    verdict.fee.amountMinor <= acceptedFee.amountMinor
  ) {
    return undefined;
  }
  return { kind: "fee_needs_yes", verdict, lines: policyLines(booking.policy) };
}

export interface ChangeInput {
  readonly port: AppointmentPartnerPort;
  readonly booking: AppointmentBooking;
  readonly to: AppointmentSlot;
  readonly approval: AppointmentApproval;
  readonly ask: AppointmentAsk;
  readonly category: AppointmentCategory;
  readonly client: AppointmentClient;
  readonly chosen?: readonly ClientField[] | undefined;
  readonly reasonId?: string | undefined;
  readonly idempotencyKey: string;
  readonly now: number;
}

export async function changeAppointment(
  input: ChangeInput,
  ctl: Ctl
): Promise<AppointmentOutcome> {
  const gate = feeGate(
    input.booking,
    input.now,
    "change",
    input.approval.acceptedFee
  );
  if (gate) return gate;
  if (!bound(input.to, input.approval)) {
    return {
      kind: "ask_again",
      lines: present(input.to, input.ask.placeName).lines,
    };
  }
  if (input.port.can.change) {
    return settle(
      input.port,
      input.ask,
      () =>
        input.port.change(
          {
            booking: input.booking,
            to: input.to,
            idempotencyKey: input.idempotencyKey,
          },
          ctl
        ),
      ctl
    );
  }
  // No move in place: the new time first, and the old one cancelled only once the new is proved.
  const booked = await bookAppointment(
    {
      port: input.port,
      slot: input.to,
      approval: input.approval,
      ask: input.ask,
      category: input.category,
      client: input.client,
      chosen: input.chosen,
      reasonId: input.reasonId,
      idempotencyKey: `${input.idempotencyKey}:new`,
    },
    ctl
  );
  if (booked.kind !== "done") return booked;
  const old = await cancelAppointment(
    {
      port: input.port,
      booking: input.booking,
      idempotencyKey: `${input.idempotencyKey}:old`,
      now: input.now,
      acceptedFee: input.approval.acceptedFee,
    },
    ctl
  );
  return old.kind === "done"
    ? booked
    : {
        kind: "unclear",
        reason: "new_booked_old_not_cancelled",
        booking: booked.booking,
      };
}

export interface CancelInput {
  readonly port: AppointmentPartnerPort;
  readonly booking: AppointmentBooking;
  readonly idempotencyKey: string;
  readonly now: number;
  readonly acceptedFee?: Money | undefined;
}

export async function cancelAppointment(
  input: CancelInput,
  ctl: Ctl
): Promise<AppointmentOutcome> {
  if (!input.port.can.cancel) return { kind: "refused", refusal: "cannot" };
  const gate = feeGate(input.booking, input.now, "cancel", input.acceptedFee);
  if (gate) return gate;
  let after: AppointmentBooking | null;
  try {
    after = await input.port.cancel(
      { booking: input.booking, idempotencyKey: input.idempotencyKey },
      ctl
    );
  } catch (error) {
    if (error instanceof PartnerRefusedError) {
      if (error.refusal !== "already_cancelled") {
        return { kind: "refused", refusal: error.refusal };
      }
    }
    // Lost or already cancelled: read it back, and say only what that shows.
    after = input.port.can.lookup
      ? await input.port.lookup(input.booking.bookingId, ctl).catch(() => null)
      : null;
    if (!after) return { kind: "unclear", reason: "answer_lost" };
  }
  const proof = proofOfAppointmentCancel(input.booking, after);
  return proof.kind === "proved"
    ? { kind: "done", booking: after, proof }
    : {
        kind: "unclear",
        reason: proof.kind === "unproved" ? proof.reason : proof.kind,
        booking: after,
      };
}
