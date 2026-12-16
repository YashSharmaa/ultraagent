/**
 * An appointment's whole life from chat (field round 2, builder C2, decisions TAT1 to TAT6): the
 * question a yes is asked with, then book, move and cancel on a provider's own interface through
 * the lifecycle (`./lifecycle.ts`), each remembered, reminded and receipted. The yes is bound to
 * what the question showed: the slot, its price and its cancellation policy, and for a late cancel
 * or move the fee. A provider whose slot or policy now says otherwise is not written to: the new
 * lines go back to be asked again. A health booking sends only the fields its form requires plus
 * those the person chose to give, and never a note (MKV2), which the lifecycle holds on its one
 * path. A record is kept as `unclear` before anything is sent, so the same yes never books twice.
 * Pure apart from the ports and ledger it is given.
 */
import type { Money } from "../ports/booking/offers";
import type { BookingPolicy } from "../ports/booking-partner";
import type {
  AppointmentBooking,
  AppointmentCategory,
  AppointmentClient,
  AppointmentPartnerPort,
  AppointmentSlot,
  ClientField,
} from "../ports/booking/appointments";
import { instantToWall, wallToInstant } from "../ports/booking/appointments";
import type { Ctl } from "../ports/common";
import type { PlannedReminder } from "../bookings/reminders";
import type { AppointmentLedger } from "./ledger";
import {
  bookAppointment,
  cancelAppointment,
  changeAppointment,
  isHealthBooking,
  slotKey,
} from "./lifecycle";
import type { AppointmentOutcome } from "./lifecycle";
import { money, policyLines, samePolicy, wallClock } from "./policy";
import { receiptLines, remindersFor } from "./record";
import type { AppointmentRecord, ReceiptKind } from "./record";

export type AppointmentAction = "book" | "change" | "cancel";

/** What the question showed, and so what the yes is bound to. */
export interface AppointmentYes {
  /** The framework's id for the approved call: one yes, one write (TAT3). */
  readonly approvalId: string;
  readonly price?: Money | undefined;
  readonly policy: BookingPolicy;
  /** A late cancel's or move's fee, said in the question. */
  readonly acceptedFee?: Money | undefined;
}

/** The slot a yes names, as the provider's own ids and the place's clock. */
export interface SlotPick {
  readonly locationId: string;
  readonly serviceId?: string | undefined;
  readonly staffId?: string | undefined;
  /** Local, YYYY-MM-DDTHH:MM. */
  readonly at: string;
}

const categoryWords: Readonly<Record<AppointmentCategory, string>> = {
  health: "health",
  beauty: "beauty",
  wellness: "wellness",
  home: "home",
};

const fieldWords: Readonly<Record<ClientField, string>> = {
  email: "email",
  phone: "phone number",
  bornOn: "date of birth",
  sexAtBirth: "sex at birth",
  address: "address",
  insurance: "insurance details",
};

function listWords(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/**
 * The one question for a yes, built from the call and the policy it carries, never by a model
 * (TAT2). Every one says the policy before the yes, a booking its price and what of the person
 * goes, and a late cancel or move its fee.
 */
export function appointmentQuestion(input: {
  readonly action: AppointmentAction;
  readonly placeName: string;
  readonly service: string;
  readonly at: string;
  readonly category: AppointmentCategory;
  readonly price?: Money | undefined;
  readonly policy: BookingPolicy;
  readonly acceptedFee?: Money | undefined;
  /** Optional fields the person chose to give for this booking. */
  readonly chosen?: readonly ClientField[] | undefined;
}): string {
  const when = wallClock(input.at);
  const what = `${input.service} at ${input.placeName}`;
  const asked =
    input.action === "cancel"
      ? `Cancel ${what}, ${when}?`
      : input.action === "change"
        ? `Move ${what} to ${when}?`
        : `Book ${what}, ${when}${input.price ? `, ${money(input.price)}` : ""}?`;
  const fee = input.acceptedFee
    ? [
        `${input.action === "cancel" ? "Cancelling" : "Moving"} it now costs ${money(input.acceptedFee)}, by its policy.`,
      ]
    : [];
  const sends =
    input.action === "cancel"
      ? []
      : input.category === "health"
        ? [
            `For a ${categoryWords.health} booking only what its form requires goes${
              (input.chosen ?? []).length > 0
                ? `, plus your ${listWords((input.chosen ?? []).map((field) => fieldWords[field]))}`
                : ""
            }, and never a note or a reason in words.`,
          ]
        : [
            `Only what its booking form takes goes${
              (input.chosen ?? []).length > 0
                ? `, including your ${listWords((input.chosen ?? []).map((field) => fieldWords[field]))}`
                : ""
            }.`,
          ];
  return [asked, ...policyLines(input.policy), ...fee, ...sends].join(" ");
}

export type AppointmentDeskResult =
  | {
      readonly kind: "booked" | "changed" | "cancelled";
      readonly record: AppointmentRecord;
      readonly receipt: readonly string[];
      /** How many reminders went to the schedules. */
      readonly reminders: number;
    }
  /** The same yes came again: what it did the first time, read back and never sent again. */
  | { readonly kind: "already"; readonly record: AppointmentRecord }
  /** The slot or its policy now says otherwise: ask again in these words. */
  | { readonly kind: "ask_again"; readonly lines: readonly string[] }
  /** A late cancel or move: it costs this. Ask a yes to the fee, in these words. */
  | {
      readonly kind: "fee_needs_yes";
      readonly fee?: Money | undefined;
      readonly lines: readonly string[];
    }
  /** The provider's form requires these: ask for these only. */
  | { readonly kind: "needs_details"; readonly missing: readonly ClientField[] }
  /** Booked, but not as asked, or nothing proves it either way. Never called booked. */
  | {
      readonly kind: "unclear";
      readonly record: AppointmentRecord;
      readonly reason: string;
    }
  | {
      readonly kind: "not_done";
      readonly reason: string;
      /** Other start times that day, local HH:MM. */
      readonly alternatives?: readonly string[] | undefined;
    };

export interface AppointmentDeskDeps {
  readonly ledger: AppointmentLedger;
  /** The partners this market may use now, each call decided again (AP-1). */
  readonly partners: readonly AppointmentPartnerPort[];
  /** Where reminders go: dropped by key, added as planned (the BK-3 schedules path). */
  readonly reminders: (change: {
    readonly drop: readonly string[];
    readonly add: readonly PlannedReminder[];
  }) => Promise<void>;
  readonly now: () => number;
}

export interface BookAsk {
  readonly ownerRef: string;
  readonly partner: string;
  readonly placeName: string;
  readonly service: string;
  readonly category: AppointmentCategory;
  /** IANA, the place's own clock. */
  readonly timeZone: string;
  readonly slot: SlotPick;
  readonly yes: AppointmentYes;
  readonly client: AppointmentClient;
  readonly chosen?: readonly ClientField[] | undefined;
  readonly reasonId?: string | undefined;
  readonly note?: string | undefined;
}

/** A record's id from the yes that made it, so the same yes finds it again (TAT3). */
export const appointmentIdFor = (approvalId: string) => `appt:${approvalId}`;

const reminderKey = (id: string, kind: string, at: string) =>
  `${id}|${kind}|${at}`;

/** The reminders a record brings, on the schedules' shape, each keyed by record, kind and time. */
export function plannedReminders(
  record: AppointmentRecord,
  now: number
): readonly PlannedReminder[] {
  const nowLocal = instantToWall(new Date(now).toISOString(), record.timeZone);
  return remindersFor(record, nowLocal).map((reminder) => ({
    key: reminderKey(record.id, reminder.kind, reminder.at),
    bookingId: record.id,
    kind: reminder.kind === "last_free_cancel" ? "cancel_by" : "before",
    dueAt: Date.parse(wallToInstant(reminder.at, record.timeZone)),
    lines: [reminder.text],
  }));
}

const keysOf = (record: AppointmentRecord, now: number) =>
  plannedReminders(record, now).map((reminder) => reminder.key);

function asSlot(pick: SlotPick, policy: BookingPolicy): AppointmentSlot {
  return { ...pick, policy };
}

/** The provider's slots that day, the asked one first if it is still there. */
async function slotsFor(
  port: AppointmentPartnerPort,
  pick: SlotPick,
  ctl: Ctl
) {
  const day = pick.at.slice(0, 10);
  const slots = await port.availability(
    {
      locationId: pick.locationId,
      serviceId: pick.serviceId,
      staffId: pick.staffId,
      from: `${day}T00:00`,
      to: `${day}T23:59`,
    },
    ctl
  );
  const key = slotKey(asSlot(pick, {}));
  return {
    found: slots.find((slot) => slotKey(slot) === key),
    others: slots
      .filter((slot) => slotKey(slot) !== key)
      .map((slot) => slot.at.slice(11, 16)),
  };
}

const refusalReason = (
  outcome: Extract<AppointmentOutcome, { kind: "refused" }>
) => (outcome.refusal === "cannot" ? "provider_cannot" : outcome.refusal);

export class AppointmentDesk {
  readonly #deps: AppointmentDeskDeps;

  constructor(deps: AppointmentDeskDeps) {
    this.#deps = deps;
  }

  #port(partner: string) {
    return this.#deps.partners.find((port) => port.partner === partner);
  }

  async #remind(drop: readonly string[], record: AppointmentRecord) {
    const add =
      record.status === "confirmed"
        ? plannedReminders(record, this.#deps.now())
        : [];
    await this.#deps.reminders({ drop, add });
    return add.length;
  }

  async #settled(
    kind: ReceiptKind,
    record: AppointmentRecord,
    drop: readonly string[]
  ): Promise<AppointmentDeskResult> {
    await this.#deps.ledger.keep(record);
    const reminders = await this.#remind(drop, record);
    return { kind, record, receipt: receiptLines(kind, record), reminders };
  }

  /** Book a slot after the yes to its question, bound to its price and policy. */
  async book(ask: BookAsk, ctl: Ctl): Promise<AppointmentDeskResult> {
    const id = appointmentIdFor(ask.yes.approvalId);
    const standing = await this.#deps.ledger.record(id);
    if (standing) return { kind: "already", record: standing };
    const port = this.#port(ask.partner);
    if (!port) return { kind: "not_done", reason: "provider_off" };
    const { found, others } = await slotsFor(port, ask.slot, ctl);
    if (!found) {
      return { kind: "not_done", reason: "slot_gone", alternatives: others };
    }
    // A health partner's booking is health whatever the call said, in the question and the record
    // as in what is sent (F2Y4).
    const category = isHealthBooking(ask.category, port.partner)
      ? "health"
      : ask.category;
    const shown = appointmentQuestion({
      action: "book",
      placeName: ask.placeName,
      service: ask.service,
      at: ask.slot.at,
      category,
      price: ask.yes.price,
      policy: ask.yes.policy,
      chosen: ask.chosen,
    });
    const draft: AppointmentRecord = {
      id,
      ownerRef: ask.ownerRef,
      category,
      via: port.partner,
      route: "partner",
      placeName: ask.placeName,
      service: ask.service,
      at: ask.slot.at,
      timeZone: ask.timeZone,
      policy: ask.yes.policy,
      status: "unclear",
    };
    // Claimed before anything is sent: the same yes reads this back, never books again, and of two
    // runs of one call at once only the first goes on; the other reads the first's record (F2Y7d).
    if (!(await this.#deps.ledger.claim(draft))) {
      const first = await this.#deps.ledger.record(id);
      return { kind: "already", record: first ?? draft };
    }
    const outcome = await bookAppointment(
      {
        port,
        slot: found,
        approval: {
          slotKey: slotKey(asSlot(ask.slot, ask.yes.policy)),
          price: ask.yes.price,
          policy: ask.yes.policy,
          shown: [shown],
        },
        ask: { ...ask.slot, placeName: ask.placeName },
        category,
        client: ask.client,
        chosen: ask.chosen,
        reasonId: ask.reasonId,
        note: ask.note,
        idempotencyKey: ask.yes.approvalId,
      },
      ctl
    );
    return this.#after("booked", draft, outcome, []);
  }

  /** What an outcome leaves on the record, and what the person is told. */
  async #after(
    kind: "booked" | "changed",
    draft: AppointmentRecord,
    outcome: AppointmentOutcome,
    drop: readonly string[]
  ): Promise<AppointmentDeskResult> {
    // Nothing was sent that could book: a book's draft goes, so a fresh yes can try again, and a
    // move leaves the booking as it was.
    const unsent = async () => {
      if (kind === "booked") await this.#deps.ledger.drop(draft.id);
    };
    switch (outcome.kind) {
      case "done":
        return this.#settled(
          kind,
          withBooking(draft, outcome.booking, "confirmed"),
          drop
        );
      case "ask_again":
        await unsent();
        return { kind: "ask_again", lines: outcome.lines };
      case "fee_needs_yes":
        await unsent();
        return {
          kind: "fee_needs_yes",
          fee: outcome.verdict.kind === "fee" ? outcome.verdict.fee : undefined,
          lines: outcome.lines,
        };
      case "needs_details":
        await unsent();
        return { kind: "needs_details", missing: outcome.missing };
      case "refused":
        await unsent();
        return { kind: "not_done", reason: refusalReason(outcome) };
      case "mismatch": {
        const record = withBooking(draft, outcome.booking, "unclear");
        await this.#deps.ledger.keep(record);
        return { kind: "unclear", record, reason: "not_as_asked" };
      }
      default: {
        // Sent and not proved: kept as unclear, read back before anything else, never sent again.
        const record = outcome.booking
          ? withBooking(draft, outcome.booking, "unclear")
          : { ...draft, status: "unclear" as const };
        await this.#deps.ledger.keep(record);
        return { kind: "unclear", record, reason: outcome.reason };
      }
    }
  }

  /** A yes another run of the same call holds: what the record shows now, never sent again. */
  async #already(record: AppointmentRecord): Promise<AppointmentDeskResult> {
    return {
      kind: "already",
      record: (await this.#deps.ledger.record(record.id)) ?? record,
    };
  }

  /** The provider's record of it, read back where it can be, else as we hold it. */
  async #bookingOf(
    port: AppointmentPartnerPort,
    record: AppointmentRecord,
    ctl: Ctl
  ) {
    const held: AppointmentBooking = {
      bookingId: record.externalId ?? "",
      confirmationCode: record.confirmationCode ?? "",
      locationId: record.locationId ?? "",
      serviceId: record.serviceId,
      staffId: record.staffId,
      at: record.at,
      status: "confirmed",
      policy: record.policy,
      manageLink: record.manageLink,
    };
    if (!port.can.lookup || record.externalId === undefined) return held;
    return (
      (await port.lookup(record.externalId, ctl).catch(() => null)) ?? held
    );
  }

  /** Move a booking to a new slot after the yes to its question. */
  async change(
    input: {
      readonly record: AppointmentRecord;
      readonly to: SlotPick;
      readonly yes: AppointmentYes;
      readonly client: AppointmentClient;
      readonly chosen?: readonly ClientField[] | undefined;
    },
    ctl: Ctl
  ): Promise<AppointmentDeskResult> {
    const { record, yes } = input;
    if (record.status !== "confirmed") {
      return { kind: "not_done", reason: "not_live" };
    }
    if (record.lastYes === yes.approvalId) return { kind: "already", record };
    const port = this.#port(record.via);
    if (!port) return { kind: "not_done", reason: "provider_off" };
    // One yes moves once, however often its call runs at once (F2Y7d).
    if (!(await this.#deps.ledger.claimYes(record.id, yes.approvalId)))
      return this.#already(record);
    const booking = await this.#bookingOf(port, record, ctl);
    // The policy the question showed must be the one the booking holds.
    if (!samePolicy(booking.policy, record.policy)) {
      return { kind: "ask_again", lines: policyLines(booking.policy) };
    }
    const { found, others } = await slotsFor(port, input.to, ctl);
    if (!found) {
      return { kind: "not_done", reason: "slot_gone", alternatives: others };
    }
    const now = this.#deps.now();
    const drop = keysOf(record, now);
    const outcome = await changeAppointment(
      {
        port,
        booking,
        to: found,
        approval: {
          slotKey: slotKey(asSlot(input.to, yes.policy)),
          price: yes.price,
          policy: yes.policy,
          shown: policyLines(yes.policy),
          acceptedFee: yes.acceptedFee,
        },
        ask: { ...input.to, placeName: record.placeName },
        category: record.category,
        client: input.client,
        chosen: input.chosen,
        idempotencyKey: yes.approvalId,
        now,
      },
      ctl
    );
    return this.#after(
      "changed",
      { ...record, lastYes: yes.approvalId },
      outcome,
      drop
    );
  }

  /** Cancel a booking after the yes to its question, and to its fee where one is due. */
  async cancel(
    input: { readonly record: AppointmentRecord; readonly yes: AppointmentYes },
    ctl: Ctl
  ): Promise<AppointmentDeskResult> {
    const { record, yes } = input;
    if (record.status === "cancelled") return { kind: "already", record };
    const port = this.#port(record.via);
    if (!port) return { kind: "not_done", reason: "provider_off" };
    if (!samePolicy(yes.policy, record.policy)) {
      return { kind: "ask_again", lines: policyLines(record.policy) };
    }
    // One yes cancels once, however often its call runs at once (F2Y7d).
    if (!(await this.#deps.ledger.claimYes(record.id, yes.approvalId)))
      return this.#already(record);
    const booking = await this.#bookingOf(port, record, ctl);
    const now = this.#deps.now();
    const outcome = await cancelAppointment(
      {
        port,
        booking,
        idempotencyKey: yes.approvalId,
        now,
        acceptedFee: yes.acceptedFee,
      },
      ctl
    );
    if (outcome.kind === "done") {
      return this.#settled(
        "cancelled",
        { ...record, status: "cancelled", lastYes: yes.approvalId },
        keysOf(record, now)
      );
    }
    if (outcome.kind === "fee_needs_yes") {
      return {
        kind: "fee_needs_yes",
        fee: outcome.verdict.kind === "fee" ? outcome.verdict.fee : undefined,
        lines: outcome.lines,
      };
    }
    if (outcome.kind === "refused") {
      return { kind: "not_done", reason: refusalReason(outcome) };
    }
    const unclear = {
      ...record,
      status: "unclear" as const,
      lastYes: yes.approvalId,
    };
    await this.#deps.ledger.keep(unclear);
    return {
      kind: "unclear",
      record: unclear,
      reason: outcome.kind === "unclear" ? outcome.reason : outcome.kind,
    };
  }
}

/** The record after a provider's answer: its ids, code, policy and link, from that answer alone. */
function withBooking(
  draft: AppointmentRecord,
  booking: AppointmentBooking,
  status: AppointmentRecord["status"]
): AppointmentRecord {
  return {
    ...draft,
    at: booking.at,
    externalId: booking.bookingId,
    confirmationCode:
      status === "confirmed" ? booking.confirmationCode : undefined,
    locationId: booking.locationId,
    serviceId: booking.serviceId,
    staffId: booking.staffId,
    policy: booking.policy,
    manageLink: booking.manageLink,
    status,
  };
}
