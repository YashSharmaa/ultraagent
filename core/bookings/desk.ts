/**
 * The booking lifecycle (round 2, builder BK, decisions BKR1 to BKR12): book after the person's
 * yes, prove it, remember it, remind before it, change it, cancel it, and a receipt for each, by
 * whichever route `routes.ts` chose. Restaurants first; the travel builder plugs flights and stays
 * into the same record, proof, reminders and receipts.
 *
 * Its rules, each held by code and tested on fakes of every partner and on replicas of every site:
 * - Nothing is sent that could book without a yes bound to the place, the day, the time, the party,
 *   any deposit and any no-show fee (`yesCovers`); a page or a partner that asks for more stops it
 *   and asks again. A cancel, or a move that cancels the old booking, inside its fee window goes
 *   only on a yes to the fee (C3F5).
 * - Nothing is called booked, moved or cancelled without positive proof (`proof.ts`).
 * - An attempt is on the ledger before anything is sent, under the yes's own key, so a retry never
 *   books twice; a press whose answer was lost is read back, never pressed again (BKR6).
 * - A change that a route cannot make in place books the new time first and cancels the old one
 *   only once the new one is proved, so a fault never leaves them with no table.
 */
import type { Money, Traveller } from "../ports/booking/offers";
import type {
  BookingPartnerPort,
  BookingPolicy,
  PartnerBooking,
  PartnerSlot,
} from "../ports/booking-partner";
import { PartnerRefusedError } from "../ports/booking-partner";
import type { CallsPort } from "../ports/calls";
import type { Ctl } from "../ports/common";
import { PortError } from "../ports/common";
import type { ActOutcome } from "../ports/browser";
import type { ReplayPort } from "../browser/recipes/replay";
import type { PersonalKind } from "../browser/steps";
import { callOpening } from "../calls/rules";
import { cancelVerdict } from "../appointments/policy";
import type { BookingLedger } from "./ledger";
import type {
  BookingAsk,
  BookingEvent,
  BookingRecord,
  BookingRoute,
  BookingStatus,
  Receipt,
} from "./model";
import { isLive } from "./model";
import type { Proof, Shown } from "./proof";
import {
  proofOfCall,
  proofOfCancelPage,
  proofOfPage,
  proofOfPartner,
} from "./proof";
import { clockWords, dayWords } from "./reading";
import { receiptFor } from "./receipts";
import type { PlannedReminder } from "./reminders";
import { planReminders, replanReminders } from "./reminders";
import type { RouteChoice } from "./routes";
import { runSiteFlow } from "./sites/driver";
import type { SiteOutcome, SitePress } from "./sites/driver";
import type { SiteProfile } from "./sites/profile";
import { profileById } from "./sites/profiles";

/** The person's yes, as the commit gate recorded it (integration request BK-1). */
export interface BookingYes {
  readonly action: "book" | "change" | "cancel";
  /** The record a change or a cancel is for. */
  readonly bookingId?: string | undefined;
  readonly venueName: string;
  /** Local, YYYY-MM-DDTHH:MM: for a change, the new time. */
  readonly at: string;
  readonly partySize: number;
  /** The most they agreed to hold or pay as a deposit. */
  readonly deposit?: Money | undefined;
  /** The most they agreed to as a no-show or late-cancel fee, a card guarantee's (C3F5). */
  readonly noShowFee?: Money | undefined;
  /** The fee a late cancel, or a move that cancels the old booking, costs: their yes to it. */
  readonly acceptedFee?: Money | undefined;
  /** The gate's own id for the yes. One yes, one attempt. */
  readonly approvalId: string;
}

export type DeskResult =
  | {
      readonly kind: "needs_yes";
      /** `fee_needs_yes`: past the free window, or no window on record, and the yes named no fee as big as `fee`. */
      readonly reason:
        | "no_yes"
        | "yes_differs"
        | "deposit_asked"
        | "fee_needs_yes";
      readonly deposit?: Money | undefined;
      readonly noShowFee?: Money | undefined;
      readonly fee?: Money | undefined;
    }
  | {
      readonly kind: "booked" | "changed" | "cancelled";
      readonly record: BookingRecord;
      readonly receipt: Receipt;
      readonly warnings?: readonly string[];
    }
  /** Booked, but not as asked. Told plainly, with the offer to cancel it. */
  | {
      readonly kind: "mismatch";
      readonly record: BookingRecord;
      readonly receipt: Receipt;
    }
  /** Sent and not proved either way. Read back before anything else; never sent again. */
  | { readonly kind: "unclear"; readonly record: BookingRecord }
  /** The place still has to accept it, or wants a guarantee on its own page. */
  | {
      readonly kind: "pending";
      readonly record: BookingRecord;
      readonly link?: string | undefined;
    }
  | {
      readonly kind: "not_done";
      readonly reason: string;
      /** Local clock times still offered, HH:MM. */
      readonly alternatives?: readonly string[];
      readonly receipt?: Receipt | undefined;
    }
  | { readonly kind: "share_first"; readonly detail: PersonalKind | undefined }
  /** The site's page changed: the browser agent's model takes the run on from here. */
  | { readonly kind: "explore"; readonly reason: string }
  | { readonly kind: "handover"; readonly reason: string }
  | { readonly kind: "link"; readonly link: string | undefined };

/** A browser opened for one site flow, owned by the caller, through the gated browser port. */
export interface SiteHands {
  open(
    profile: SiteProfile,
    ctl: Ctl
  ): Promise<{
    readonly port: ReplayPort;
    readonly sessionId: string;
    readonly close: () => Promise<void>;
  }>;
  mayShare(profile: SiteProfile, kind: PersonalKind): boolean;
  mayGo(address: string): Promise<boolean>;
  /** The press, through the commit gate, bound to the yes. */
  press(sessionId: string, press: SitePress, ctl: Ctl): Promise<ActOutcome>;
}

export interface DeskDeps {
  readonly ledger: BookingLedger;
  readonly now: () => number;
  readonly newId: () => string;
  /** Where reminders go: dropped by key, added as planned (integration request BK-3). */
  readonly reminders: (change: {
    readonly drop: readonly string[];
    readonly add: readonly PlannedReminder[];
  }) => Promise<void>;
  readonly site?: SiteHands | undefined;
  /** The partners turned on in this market, for reading back, changing and cancelling. */
  readonly partners: readonly BookingPartnerPort[];
  readonly calls?: CallsPort | undefined;
  /** How the assistant names itself on a call. */
  readonly agentName: string;
  /** The market's currency, for a page that prints only a symbol. */
  readonly currency: string;
  /** How long to wait for a call to end, and how often to ask. */
  readonly callWait?:
    | {
        readonly maxMs: number;
        readonly everyMs: number;
        readonly sleep: (ms: number) => Promise<void>;
      }
    | undefined;
}

const sameMoney = (left: Money | undefined, right: Money | undefined) =>
  left === undefined
    ? right === undefined
    : right !== undefined &&
      left.currency === right.currency &&
      right.amountMinor <= left.amountMinor;

/**
 * A deposit or a no-show fee asked that the yes does not cover: the needs_yes answer for it, or
 * undefined where the yes names each as big as asked (findings 95 and 187).
 */
function feesAsked(
  yes: BookingYes,
  asked: {
    readonly deposit?: Money | undefined;
    readonly noShowFee?: Money | undefined;
  }
): DeskResult | undefined {
  const deposit =
    asked.deposit !== undefined && !sameMoney(yes.deposit, asked.deposit);
  const fee =
    asked.noShowFee !== undefined && !sameMoney(yes.noShowFee, asked.noShowFee);
  return deposit || fee
    ? {
        kind: "needs_yes",
        reason: "deposit_asked",
        deposit: asked.deposit,
        noShowFee: asked.noShowFee,
      }
    : undefined;
}

/**
 * A cancel of this booking now, past its free window, costs its no-show fee: the needs_yes answer
 * when the yes did not accept that fee, as an appointment's late cancel is asked (`feeGate`).
 * A booking with no fee on record cancels as before. Its policy is the one stored when it was
 * booked, so a booking kept before C3F5 with a no-show fee on record is asked about it too: one more
 * question, and nothing held back.
 */
function lateFeeAsked(
  record: BookingRecord,
  yes: BookingYes,
  now: number
): DeskResult | undefined {
  const verdict = cancelVerdict(record.policy, now, "cancel");
  if (verdict.kind !== "fee") return undefined;
  const accepted = yes.acceptedFee;
  return accepted !== undefined &&
    accepted.currency === verdict.fee.currency &&
    verdict.fee.amountMinor <= accepted.amountMinor
    ? undefined
    : { kind: "needs_yes", reason: "fee_needs_yes", fee: verdict.fee };
}

/** A booking's money rules as they agreed them: only what was named (C3F5). */
function agreedPolicy(
  deposit: Money | undefined,
  noShowFee: Money | undefined
): BookingPolicy {
  if (deposit === undefined)
    return noShowFee === undefined ? {} : { noShowFee };
  return noShowFee === undefined ? { deposit } : { deposit, noShowFee };
}

/** Whether a yes covers exactly this action on exactly this booking. */
export function yesCovers(
  yes: BookingYes | undefined,
  action: BookingYes["action"],
  wanted: {
    readonly venueName: string;
    readonly at: string;
    readonly partySize: number;
    readonly bookingId?: string | undefined;
  }
): "ok" | "no_yes" | "yes_differs" {
  if (yes === undefined) return "no_yes";
  if (
    yes.action !== action ||
    yes.venueName.trim().toLowerCase() !==
      wanted.venueName.trim().toLowerCase() ||
    yes.at !== wanted.at ||
    yes.partySize !== wanted.partySize ||
    (action !== "book" && yes.bookingId !== wanted.bookingId)
  ) {
    return "yes_differs";
  }
  return "ok";
}

function attemptKey(ownerRef: string, yes: BookingYes, step = "") {
  return [
    ownerRef,
    yes.action,
    yes.bookingId ?? yes.venueName.toLowerCase(),
    yes.at,
    String(yes.partySize),
    yes.approvalId,
    step,
  ].join("|");
}

/**
 * The key as a partner or a call sees it: a hash, so nothing of the person (not even their keyed
 * reference) leaves in it, and the same attempt always sends the same key. FNV-1a, twice, 32 hex.
 */
export function wireKey(key: string) {
  const hash = (seed: number) => {
    let value = seed;
    for (let index = 0; index < key.length; index += 1) {
      value ^= key.charCodeAt(index);
      value = Math.imul(value, 0x01_00_01_93) >>> 0;
    }
    return value.toString(16).padStart(8, "0");
  };
  return `bk${hash(0x81_1c_9d_c5)}${hash(0x05_0c_5d_1f)}${hash(0x1b_87_35_93)}${hash(0x2f_e6_4a_c1)}`;
}

/** A proof's reason as a code for the record's history. */
function reasonOf(proof: Proof) {
  switch (proof.kind) {
    case "proved":
      return "proved";
    case "mismatch":
      return proof.differs.join(",");
    default:
      return proof.reason;
  }
}

function statusOf(proof: Proof): BookingStatus {
  switch (proof.kind) {
    case "proved":
      return "confirmed";
    case "mismatch":
      return "mismatch";
    case "refuted":
      return "failed";
    default:
      return "unclear";
  }
}

function pickSlot(
  slots: readonly PartnerSlot[],
  at: string,
  partySize: number
) {
  return slots.find((slot) => slot.at === at && slot.partySize === partySize);
}

const minutes = (local: string) =>
  Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

function nearest(slots: readonly PartnerSlot[], at: string) {
  return slots
    .filter((slot) => slot.at.slice(0, 10) === at.slice(0, 10))
    .toSorted(
      (left, right) =>
        Math.abs(minutes(left.at) - minutes(at)) -
        Math.abs(minutes(right.at) - minutes(at))
    )
    .slice(0, 3)
    .map((slot) => slot.at.slice(11, 16));
}

export class BookingDesk {
  readonly #deps: DeskDeps;

  constructor(deps: DeskDeps) {
    this.#deps = deps;
  }

  #event(kind: BookingEvent["kind"], reason?: string): BookingEvent {
    return { kind, at: this.#deps.now(), reason };
  }

  async #save(record: BookingRecord, before?: BookingRecord) {
    await this.#deps.ledger.keep(record);
    const now = this.#deps.now();
    const previous = before === undefined ? [] : planReminders(before, now);
    await this.#deps.reminders(
      replanReminders(previous, planReminders(record, now))
    );
    return record;
  }

  /** A first record, pending, before anything is sent. */
  #draft(
    ownerRef: string,
    ask: BookingAsk,
    route: BookingRoute,
    via: string,
    how: BookingRecord["howToChange"],
    id: string = this.#deps.newId()
  ): BookingRecord {
    const now = this.#deps.now();
    return {
      id,
      ownerRef,
      vertical: ask.vertical,
      venue: ask.venue,
      at: ask.at,
      partySize: ask.partySize,
      status: "pending",
      route,
      via,
      policy: agreedPolicy(ask.deposit, ask.noShowFee),
      howToChange: how,
      receipts: [],
      history: [this.#event("asked")],
      createdAt: now,
      updatedAt: now,
    };
  }

  #settle(
    record: BookingRecord,
    patch: Partial<BookingRecord>,
    event: BookingEvent,
    receipt?: Receipt
  ): BookingRecord {
    return {
      ...record,
      ...patch,
      history: [...record.history, event],
      receipts:
        receipt === undefined ? record.receipts : [...record.receipts, receipt],
      updatedAt: this.#deps.now(),
    };
  }

  /** Book a place after the person's yes, by the first route that can. */
  async book(input: {
    readonly ownerRef: string;
    readonly ask: BookingAsk;
    readonly yes: BookingYes | undefined;
    readonly guest: Traveller;
    readonly routes: readonly RouteChoice[];
    readonly ctl: Ctl;
  }): Promise<DeskResult> {
    const { ask, yes } = input;
    const covered = yesCovers(yes, "book", {
      venueName: ask.venue.name,
      at: ask.at,
      partySize: ask.partySize,
    });
    if (covered !== "ok" || yes === undefined)
      return {
        kind: "needs_yes",
        reason: covered === "ok" ? "no_yes" : covered,
      };
    const unasked = feesAsked(yes, ask);
    if (unasked !== undefined) return unasked;

    const key = attemptKey(input.ownerRef, yes);
    const earlier = await this.#deps.ledger.attempt(key);
    if (earlier?.recordId !== undefined) {
      const record = await this.#deps.ledger.record(earlier.recordId);
      if (record !== undefined)
        return this.#again(record, earlier.state, input.ctl);
    }
    // A second yes for the same table, while the first may stand (booked, pending, or pressed with
    // its answer lost), is the same booking: it is read back, never pressed again (R2Y1). Each tool
    // call carries its own approval id, so a model that tries again after "unclear" lands here.
    const standing = (await this.#deps.ledger.recordsOf(input.ownerRef)).find(
      (record) =>
        isLive(record) &&
        record.vertical === ask.vertical &&
        record.venue.name.trim().toLowerCase() ===
          ask.venue.name.trim().toLowerCase() &&
        record.at === ask.at &&
        record.partySize === ask.partySize
    );
    if (standing !== undefined)
      return this.#again(standing, "pressed", input.ctl);

    // The yes is claimed before any route runs, under the record's id to come: of two runs of one
    // call at once only the first goes on, and the other reads what the first wrote (F2Y7d).
    const recordId = this.#deps.newId();
    const first = await this.#deps.ledger.claimAttempt({
      key,
      state: "started",
      recordId,
      at: this.#deps.now(),
    });
    if (!first) return this.#raced(key, input);

    // One route at a time: the next is tried only when nothing that could book was sent.
    for (const choice of input.routes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Routes are tried in order, never at once.
      const result = await this.#bookBy(choice, input, key, recordId);
      if (result !== "skip") return result;
    }
    return { kind: "link", link: ask.venue.page };
  }

  /**
   * The same yes, claimed by another run of its call: what that run wrote, and never a press or a
   * write of this one's. A run still before its record is the same yes acted on there: unclear.
   */
  async #raced(
    key: string,
    input: Parameters<BookingDesk["book"]>[0]
  ): Promise<DeskResult> {
    const held = await this.#deps.ledger.attempt(key);
    const id = held?.recordId ?? this.#deps.newId();
    const record = await this.#deps.ledger.record(id);
    if (
      record !== undefined &&
      record.status !== "pending" &&
      record.status !== "unclear"
    )
      return this.#resultOf(record);
    const shown =
      record ??
      this.#draft(
        input.ownerRef,
        input.ask,
        "link",
        "link",
        { route: "link", link: input.ask.venue.page, changeInPlace: false },
        id
      );
    return { kind: "unclear", record: { ...shown, status: "unclear" } };
  }

  /** The same yes again: what it did, read back where it may have booked. Never sent again. */
  async #again(
    record: BookingRecord,
    state: string,
    ctl: Ctl
  ): Promise<DeskResult> {
    if (
      state === "pressed" ||
      record.status === "unclear" ||
      record.status === "pending"
    ) {
      const read = await this.readBack(record, ctl);
      return this.#resultOf(read);
    }
    return this.#resultOf(record);
  }

  #resultOf(record: BookingRecord): DeskResult {
    const receipt =
      record.receipts.at(-1) ?? receiptFor("booked", record, this.#deps.now());
    switch (record.status) {
      case "confirmed":
        return { kind: "booked", record, receipt };
      case "mismatch":
        return { kind: "mismatch", record, receipt };
      case "cancelled":
        return { kind: "cancelled", record, receipt };
      case "pending":
        return { kind: "pending", record };
      case "failed":
        return {
          kind: "not_done",
          reason: record.history.at(-1)?.reason ?? "failed",
          receipt,
        };
      default:
        return { kind: "unclear", record };
    }
  }

  async #bookBy(
    choice: RouteChoice,
    input: Parameters<BookingDesk["book"]>[0],
    key: string,
    recordId: string
  ): Promise<DeskResult | "skip"> {
    switch (choice.route) {
      case "partner":
        return this.#bookByPartner(
          choice.partner,
          choice.venueId,
          input,
          key,
          recordId
        );
      case "site":
        return this.#bookBySite(
          choice.profile,
          choice.page,
          input,
          key,
          recordId
        );
      case "call":
        return this.#bookByCall(choice.phone, input, key, recordId);
      // The place's own agent is asked by `agent_ask`, on the person's yes to its exact words;
      // nothing that could book is sent from here (AGR-s2-1), so the next route may try.
      case "agent":
        return "skip";
      default:
        return { kind: "link", link: choice.link };
    }
  }

  async #bookByPartner(
    partner: BookingPartnerPort,
    venueId: string,
    input: Parameters<BookingDesk["book"]>[0],
    key: string,
    recordId: string
  ): Promise<DeskResult | "skip"> {
    const { ask, yes, ctl } = input;
    if (yes === undefined) return { kind: "needs_yes", reason: "no_yes" };
    let slots: readonly PartnerSlot[];
    try {
      slots = await partner.availability(
        {
          venueId,
          at: ask.at,
          partySize: ask.partySize,
          windowMinutes: 90,
          timeZone: ask.venue.timeZone,
        },
        ctl
      );
    } catch (cause) {
      // Nothing was sent that could book: the next route may try.
      if (cause instanceof PortError) return "skip";
      throw cause;
    }
    const slot = pickSlot(slots, ask.at, ask.partySize);
    if (slot === undefined)
      return {
        kind: "not_done",
        reason: "slot_gone",
        alternatives: nearest(slots, ask.at),
      };
    // A card guarantee's no-show fee is asked like a deposit (finding 187).
    const unasked = feesAsked(yes, slot.policy);
    if (unasked !== undefined) return unasked;
    let record = this.#draft(
      input.ownerRef,
      ask,
      "partner",
      partner.partner,
      { route: "partner", changeInPlace: partner.can.change },
      recordId
    );
    record = {
      ...record,
      venue: { ...record.venue, partnerVenueId: venueId },
      policy: { ...slot.policy },
    };
    await this.#deps.ledger.keep(record);
    await this.#deps.ledger.keepAttempt({
      key,
      state: "pressed",
      recordId: record.id,
      at: this.#deps.now(),
    });
    const request = {
      slot,
      guest: input.guest,
      // A partner holding a card for a no-show (TheFork's imprint) checks it as a deposit.
      approvedDeposit: yes.deposit ?? yes.noShowFee,
      idempotencyKey: wireKey(key),
      note: ask.note,
    };
    let booking: PartnerBooking | undefined;
    try {
      booking = await partner.book(request, ctl);
    } catch (cause) {
      if (cause instanceof PartnerRefusedError) {
        return this.#failed(
          record,
          key,
          cause.refusal,
          cause.refusal === "slot_gone"
            ? nearest(
                slots.filter((one) => one !== slot),
                ask.at
              )
            : undefined
        );
      }
      if (!(cause instanceof PortError)) throw cause;
      // The answer was lost. Sent again only where the partner honours the key.
      if (partner.can.idempotentBook) {
        try {
          booking = await partner.book(request, ctl);
        } catch (again) {
          if (again instanceof PartnerRefusedError)
            return this.#failed(record, key, again.refusal);
          if (!(again instanceof PortError)) throw again;
        }
      }
      if (booking === undefined) {
        const unclear = this.#settle(
          record,
          { status: "unclear" },
          this.#event("unproved", "answer_lost")
        );
        await this.#save(unclear);
        return { kind: "unclear", record: unclear };
      }
    }
    return this.#proved(
      record,
      key,
      proofOfPartner(ask, booking),
      {
        externalId: booking.bookingId,
        at: booking.at,
        partySize: booking.partySize,
        policy: { ...slot.policy, ...booking.policy },
        howToChange: {
          route: "partner",
          link: booking.manageLink,
          changeInPlace: partner.can.change,
        },
      },
      booking.guaranteeLink
    );
  }

  async #failed(
    record: BookingRecord,
    key: string,
    reason: string,
    alternatives?: readonly string[]
  ): Promise<DeskResult> {
    const failed = this.#settle(
      record,
      { status: "failed" },
      this.#event("failed", reason)
    );
    const receipt = receiptFor("failed", failed, this.#deps.now(), { reason });
    const kept = { ...failed, receipts: [...failed.receipts, receipt] };
    await this.#save(kept);
    await this.#deps.ledger.keepAttempt({
      key,
      state: "settled",
      recordId: kept.id,
      at: this.#deps.now(),
    });
    return { kind: "not_done", reason, alternatives, receipt };
  }

  async #proved(
    record: BookingRecord,
    key: string,
    proof: Proof,
    patch: Partial<BookingRecord>,
    link?: string
  ): Promise<DeskResult> {
    const status = statusOf(proof);
    if (proof.kind === "refuted")
      return this.#failed(record, key, proof.reason);
    const code =
      proof.kind === "proved" || proof.kind === "mismatch"
        ? proof.code
        : undefined;
    // What the place says it booked instead, where it says; otherwise what was asked stands.
    const shown: Shown = {};
    if (proof.kind === "mismatch") {
      if (proof.shows.at !== undefined) shown.at = proof.shows.at;
      if (proof.shows.partySize !== undefined)
        shown.partySize = proof.shows.partySize;
    }
    let next = this.#settle(
      record,
      {
        ...patch,
        ...shown,
        status:
          proof.kind === "unproved" && proof.reason === "pending"
            ? "pending"
            : status,
        confirmationCode: code,
      },
      this.#event(
        proof.kind === "proved"
          ? "proved"
          : proof.kind === "mismatch"
            ? "mismatched"
            : "unproved",
        proof.kind === "proved"
          ? undefined
          : proof.kind === "mismatch"
            ? proof.differs.join(",")
            : proof.reason
      )
    );
    if (next.status === "confirmed" || next.status === "mismatch") {
      next = {
        ...next,
        receipts: [
          ...next.receipts,
          receiptFor("booked", next, this.#deps.now()),
        ],
      };
    }
    await this.#save(next);
    await this.#deps.ledger.keepAttempt({
      key,
      state:
        next.status === "unclear" || next.status === "pending"
          ? "pressed"
          : "settled",
      recordId: next.id,
      at: this.#deps.now(),
    });
    return next.status === "pending"
      ? { kind: "pending", record: next, link }
      : this.#resultOf(next);
  }

  #siteValues(
    profile: SiteProfile,
    at: string,
    partySize: number,
    guest?: Traveller
  ): Readonly<Record<string, string>> {
    const slots: readonly (readonly [string, string | undefined])[] = [
      ["party_size", profile.partyLabel(partySize)],
      ["day", profile.dayValue(at)],
      ["time", profile.slotLabel(at)],
      ["choice", profile.slotLabel(at)],
      ["first_name", guest?.givenName],
      ["last_name", guest?.familyName],
      ["email", guest?.email],
      ["phone", guest?.phone],
    ];
    // A detail they have not given is left out, so its step refuses rather than typing nothing.
    const given: [string, string][] = [];
    for (const [slot, value] of slots) {
      if (value !== undefined && value !== "") given.push([slot, value]);
    }
    return Object.fromEntries(given);
  }

  async #runSite(
    profile: SiteProfile,
    flow: "book" | "change" | "cancel",
    start: string,
    values: Record<string, string>,
    binding: Parameters<typeof runSiteFlow>[0]["binding"],
    key: string,
    recordId: string,
    ctl: Ctl
  ): Promise<{ outcome: SiteOutcome; text?: string; url?: string }> {
    const site = this.#deps.site;
    if (site === undefined)
      return { outcome: { kind: "refused", reason: "no_browser" } };
    const opened = await site.open(profile, ctl);
    try {
      const outcome = await runSiteFlow(
        {
          port: opened.port,
          sessionId: opened.sessionId,
          ctl,
          profile,
          flow,
          start,
          values,
          binding,
          mayShare: (kind) => site.mayShare(profile, kind),
          mayGo: (address) => site.mayGo(address),
          beforePress: () =>
            this.#deps.ledger.keepAttempt({
              key,
              state: "pressed",
              recordId,
              at: this.#deps.now(),
            }),
          press: (press) => site.press(opened.sessionId, press, ctl),
        },
        this.#deps.currency
      );
      if (outcome.kind === "press_lost") {
        // Read the page as it is now: a press whose answer was lost may still show what it did.
        const page = await opened.port
          .observe(opened.sessionId, ctl)
          .catch(() => undefined);
        return { outcome, text: page?.lines ?? page?.text, url: page?.url };
      }
      return outcome.kind === "pressed"
        ? {
            outcome,
            text: outcome.page.lines ?? outcome.page.text,
            url: outcome.page.url,
          }
        : { outcome };
    } finally {
      await opened.close();
    }
  }

  #siteNotDone(outcome: SiteOutcome): DeskResult | undefined {
    switch (outcome.kind) {
      case "deposit_asked":
        return {
          kind: "needs_yes",
          reason: "deposit_asked",
          deposit: outcome.deposit,
          noShowFee: outcome.noShowFee,
        };
      case "slot_gone":
        return {
          kind: "not_done",
          reason: "slot_gone",
          alternatives: outcome.alternatives,
        };
      case "share_first":
        return { kind: "share_first", detail: outcome.detail };
      case "stale":
        return { kind: "explore", reason: `recipe_${outcome.cause}` };
      case "handover":
        return { kind: "handover", reason: outcome.reason };
      case "refused":
        return { kind: "not_done", reason: outcome.reason };
      default:
        return undefined;
    }
  }

  async #bookBySite(
    profile: SiteProfile,
    page: string,
    input: Parameters<BookingDesk["book"]>[0],
    key: string,
    recordId: string
  ): Promise<DeskResult | "skip"> {
    const { ask, yes, ctl } = input;
    if (yes === undefined) return { kind: "needs_yes", reason: "no_yes" };
    if (this.#deps.site === undefined) return "skip";
    const record = this.#draft(
      input.ownerRef,
      ask,
      "site",
      profile.id,
      { route: "site", link: page, changeInPlace: true },
      recordId
    );
    await this.#deps.ledger.keep(record);
    await this.#deps.ledger.keepAttempt({
      key,
      state: "started",
      recordId: record.id,
      at: this.#deps.now(),
    });
    const { outcome, text, url } = await this.#runSite(
      profile,
      "book",
      page,
      this.#siteValues(profile, ask.at, ask.partySize, input.guest),
      {
        action: "book",
        venueName: ask.venue.name,
        at: ask.at,
        partySize: ask.partySize,
        deposit: yes.deposit,
        noShowFee: yes.noShowFee,
        approvalId: yes.approvalId,
      },
      key,
      record.id,
      ctl
    );
    const stopped = this.#siteNotDone(outcome);
    if (stopped !== undefined) {
      // Nothing was pressed: the record goes, and the attempt with it, so a new yes starts clean.
      const ended = this.#settle(
        record,
        { status: outcome.kind === "slot_gone" ? "failed" : "handed_back" },
        this.#event(
          outcome.kind === "slot_gone" ? "failed" : "handed_back",
          outcome.kind
        )
      );
      await this.#save(ended);
      await this.#deps.ledger.keepAttempt({
        key,
        state: "settled",
        recordId: record.id,
        at: this.#deps.now(),
      });
      return stopped;
    }
    const proof = proofOfPage(
      { at: ask.at, partySize: ask.partySize, venueName: ask.venue.name },
      text ?? "",
      profile.proof
    );
    return this.#proved(record, key, proof, {
      externalId:
        proof.kind === "proved" || proof.kind === "mismatch"
          ? proof.code
          : undefined,
      // What they agreed to, as the page's own words were read against it at the press (C3F5).
      policy: agreedPolicy(
        ask.deposit,
        yes.noShowFee === undefined
          ? undefined
          : (ask.noShowFee ?? yes.noShowFee)
      ),
      // The page that proved it is where it is managed from, where the site gave one.
      howToChange: {
        route: "site",
        link:
          proof.kind === "proved" || proof.kind === "mismatch"
            ? (url ?? page)
            : page,
        changeInPlace: true,
      },
    });
  }

  async #bookByCall(
    phone: string,
    input: Parameters<BookingDesk["book"]>[0],
    key: string,
    recordId: string
  ): Promise<DeskResult | "skip"> {
    const { ask, yes, ctl } = input;
    const calls = this.#deps.calls;
    if (calls === undefined || yes === undefined) return "skip";
    const record = this.#draft(
      input.ownerRef,
      ask,
      "call",
      "call",
      { route: "call", phone, changeInPlace: true },
      recordId
    );
    await this.#deps.ledger.keep(record);
    await this.#deps.ledger.keepAttempt({
      key,
      state: "pressed",
      recordId: record.id,
      at: this.#deps.now(),
    });
    const name = `${input.guest.givenName} ${input.guest.familyName}`.trim();
    const lines = await this.#call(
      calls,
      {
        phone,
        onBehalfOf: name,
        purpose: `Book a table for ${String(ask.partySize)} on ${dayWords(ask.at)} at ${clockWords(ask.at)}, under the name ${name}${input.guest.phone ? `, contact ${input.guest.phone}` : ""}.`,
        key,
        approvalId: yes.approvalId,
      },
      ctl
    );
    if (lines === undefined) {
      const unclear = this.#settle(
        record,
        { status: "unclear" },
        this.#event("unproved", "call_unread")
      );
      await this.#save(unclear);
      return { kind: "unclear", record: unclear };
    }
    return this.#proved(record, key, proofOfCall(ask, lines), {
      howToChange: { route: "call", phone, changeInPlace: true },
    });
  }

  /** A call with its limits, waited on; the other side's lines, or undefined when none were kept. */
  async #call(
    calls: CallsPort,
    call: {
      readonly phone: string;
      readonly onBehalfOf: string;
      readonly purpose: string;
      readonly key: string;
      readonly approvalId: string;
    },
    ctl: Ctl
  ) {
    const handle = await calls.place(
      {
        to: call.phone,
        numberSource: "business_listing",
        onBehalfOf: call.onBehalfOf,
        purpose: call.purpose,
        limits: [
          "Agree to no payment or deposit",
          "Agree to no other day, time or party size",
          "Share only the name and contact number given",
        ],
        opening: callOpening({
          agentName: this.#deps.agentName,
          onBehalfOf: call.onBehalfOf,
        }),
        recording: "after_consent",
        approvalId: call.approvalId,
        maxMinutes: 5,
        idempotencyKey: wireKey(call.key),
      },
      ctl
    );
    const wait = this.#deps.callWait ?? {
      maxMs: 6 * 60_000,
      everyMs: 5000,
      sleep: () => Promise.resolve(),
    };
    let waited = 0;
    /* oxlint-disable eslint/no-await-in-loop -- A call is asked about until it ends. */
    for (;;) {
      const report = await calls.report(handle.callId, ctl);
      if (report.status !== "dialling" && report.status !== "in_progress") {
        if (report.status !== "completed" || report.transcript === undefined)
          return undefined;
        return report.transcript
          .filter((line) => line.speaker === "other")
          .map((line) => line.text);
      }
      if (waited >= wait.maxMs) {
        await calls.hangUp(handle.callId, ctl);
        return undefined;
      }
      await wait.sleep(wait.everyMs);
      waited += wait.everyMs;
    }
  }

  /** Read a booking back from where it was made, and settle its status by what that proves. */
  async readBack(
    record: BookingRecord,
    ctl: Ctl,
    partners: readonly BookingPartnerPort[] = this.#deps.partners
  ): Promise<BookingRecord> {
    let proof: Proof | undefined;
    let patch: Partial<BookingRecord> = {};
    if (record.route === "partner" && record.externalId !== undefined) {
      const partner = partners.find((one) => one.partner === record.via);
      if (partner?.can.lookup) {
        const found = await partner.lookup(
          record.externalId,
          record.venue.partnerVenueId ?? "",
          ctl
        );
        if (found === null) proof = { kind: "refuted", reason: "not_found" };
        else if (found.at === "") {
          // A status alone (a protocol that answers only that): it proves the status, never a time.
          proof =
            found.status === "confirmed"
              ? { kind: "proved", code: found.confirmationCode }
              : found.status === "cancelled" || found.status === "refused"
                ? { kind: "refuted", reason: found.status }
                : { kind: "unproved", reason: found.status };
        } else {
          proof = proofOfPartner(record, found);
          patch = { at: found.at, partySize: found.partySize };
        }
      }
    } else if (
      record.route === "site" &&
      this.#deps.site !== undefined &&
      record.howToChange.link
    ) {
      const profile = profileById(record.via);
      if (profile) {
        const opened = await this.#deps.site.open(profile, ctl);
        try {
          await opened.port.act(
            opened.sessionId,
            { type: "navigate", url: record.howToChange.link },
            ctl
          );
          const page = await opened.port.observe(opened.sessionId, ctl);
          proof = proofOfPage(
            {
              at: record.at,
              partySize: record.partySize,
              venueName: record.venue.name,
            },
            page.text,
            profile.proof
          );
        } finally {
          await opened.close();
        }
      }
    }
    if (proof === undefined || proof.kind === "unproved") return record;
    const status = statusOf(proof);
    const code =
      proof.kind === "proved" || proof.kind === "mismatch"
        ? proof.code
        : record.confirmationCode;
    let next = this.#settle(
      record,
      { ...patch, status, confirmationCode: code },
      this.#event("read_back", proof.kind)
    );
    if (
      (status === "confirmed" || status === "mismatch") &&
      !record.receipts.some((one) => one.kind === "booked")
    ) {
      next = {
        ...next,
        receipts: [
          ...next.receipts,
          receiptFor("booked", next, this.#deps.now()),
        ],
      };
    }
    return this.#save(next, record);
  }

  /** Move a booking to a new time or party, after the person's yes. */
  async change(input: {
    readonly record: BookingRecord;
    readonly to: { readonly at: string; readonly partySize: number };
    readonly yes: BookingYes | undefined;
    readonly guest: Traveller;
    readonly ctl: Ctl;
  }): Promise<DeskResult> {
    const { record, to, yes, ctl } = input;
    const covered = yesCovers(yes, "change", {
      venueName: record.venue.name,
      at: to.at,
      partySize: to.partySize,
      bookingId: record.id,
    });
    if (covered !== "ok" || yes === undefined)
      return {
        kind: "needs_yes",
        reason: covered === "ok" ? "no_yes" : covered,
      };
    const key = attemptKey(record.ownerRef, yes);
    const earlier = await this.#deps.ledger.attempt(key);
    if (earlier?.state === "settled") {
      const latest = await this.#deps.ledger.record(record.id);
      if (latest && latest.at === to.at && latest.partySize === to.partySize) {
        return {
          kind: "changed",
          record: latest,
          receipt:
            latest.receipts.at(-1) ??
            receiptFor("changed", latest, this.#deps.now()),
        };
      }
    }
    if (earlier?.state === "pressed") {
      const read = await this.readBack(
        { ...record, at: to.at, partySize: to.partySize },
        ctl
      );
      if (read.status === "confirmed") return this.#changed(record, read, key);
      return { kind: "unclear", record: read };
    }
    // A move the partner cannot make in place books anew and cancels the old booking, so inside
    // the old one's fee window it is asked about that fee first, as a cancel is (C3F5).
    const replaces =
      record.route === "partner" &&
      this.#deps.partners.find((one) => one.partner === record.via)?.can
        .change === false;
    const late = replaces
      ? lateFeeAsked(record, yes, this.#deps.now())
      : undefined;
    if (late !== undefined) return late;
    // One yes moves once, however often its call runs at once (F2Y7d).
    if (!(await this.#claimed(record, key))) return this.#heldBy(record);
    const ask = { at: to.at, partySize: to.partySize };
    switch (record.route) {
      case "partner": {
        const partner = this.#deps.partners.find(
          (one) => one.partner === record.via
        );
        if (partner === undefined || record.externalId === undefined)
          return { kind: "link", link: record.howToChange.link };
        const venueId = record.venue.partnerVenueId ?? "";
        const slots = await partner.availability(
          {
            venueId,
            at: to.at,
            partySize: to.partySize,
            windowMinutes: 90,
            timeZone: record.venue.timeZone,
          },
          ctl
        );
        const slot = pickSlot(slots, to.at, to.partySize);
        if (slot === undefined)
          return {
            kind: "not_done",
            reason: "slot_gone",
            alternatives: nearest(slots, to.at),
          };
        const unasked = feesAsked(yes, slot.policy);
        if (unasked !== undefined) return unasked;
        const current: PartnerBooking = {
          bookingId: record.externalId,
          confirmationCode: record.confirmationCode ?? record.externalId,
          venueId,
          at: record.at,
          partySize: record.partySize,
          status: "confirmed",
          policy: record.policy,
        };
        if (partner.can.change) {
          await this.#deps.ledger.keepAttempt({
            key,
            state: "pressed",
            recordId: record.id,
            at: this.#deps.now(),
          });
          try {
            const moved = await partner.change(
              { booking: current, to: slot, idempotencyKey: wireKey(key) },
              ctl
            );
            const proof = proofOfPartner(ask, moved);
            if (proof.kind !== "proved")
              return await this.#changeUnproved(record, key, proof);
            return await this.#changed(
              record,
              {
                ...record,
                at: moved.at,
                partySize: moved.partySize,
                confirmationCode: proof.code,
                externalId: moved.bookingId,
                policy: { ...record.policy, ...moved.policy },
              },
              key
            );
          } catch (cause) {
            if (cause instanceof PartnerRefusedError)
              return { kind: "not_done", reason: cause.refusal };
            if (cause instanceof PortError) {
              const unclear = this.#settle(
                record,
                { status: "unclear" },
                this.#event("unproved", "answer_lost")
              );
              await this.#save(unclear, record);
              return { kind: "unclear", record: unclear };
            }
            throw cause;
          }
        }
        // Book the new time first; cancel the old only once the new one is proved.
        const fresh = await this.#bookByPartner(
          partner,
          venueId,
          {
            ownerRef: record.ownerRef,
            ask: {
              vertical: record.vertical,
              venue: record.venue,
              at: to.at,
              partySize: to.partySize,
              deposit: slot.policy.deposit,
              noShowFee: slot.policy.noShowFee,
            },
            yes: { ...yes, action: "book" },
            guest: input.guest,
            routes: [],
            ctl,
          },
          `${key}|new`,
          this.#deps.newId()
        );
        if (fresh === "skip" || fresh.kind !== "booked")
          return fresh === "skip"
            ? { kind: "not_done", reason: "unavailable" }
            : fresh;
        const warnings: string[] = [];
        try {
          const gone = await partner.cancel(
            { booking: current, idempotencyKey: wireKey(`${key}|old`) },
            ctl
          );
          if (gone.status !== "cancelled") warnings.push("old_not_cancelled");
        } catch {
          warnings.push("old_not_cancelled");
        }
        const old = this.#settle(
          record,
          warnings.length === 0 ? { status: "cancelled" } : {},
          this.#event(
            warnings.length === 0 ? "cancelled" : "failed",
            warnings.length === 0 ? "replaced" : "old_not_cancelled"
          )
        );
        await this.#save(old, record);
        const receipt = receiptFor("changed", fresh.record, this.#deps.now(), {
          previousAt: record.at,
        });
        const kept = {
          ...fresh.record,
          receipts: [...fresh.record.receipts, receipt],
        };
        await this.#deps.ledger.keep(kept);
        await this.#deps.ledger.keepAttempt({
          key,
          state: "settled",
          recordId: kept.id,
          at: this.#deps.now(),
        });
        return { kind: "changed", record: kept, receipt, warnings };
      }
      case "site": {
        const profile = profileById(record.via);
        if (
          profile === undefined ||
          this.#deps.site === undefined ||
          !record.howToChange.link
        )
          return { kind: "link", link: record.howToChange.link };
        const { outcome, text } = await this.#runSite(
          profile,
          "change",
          record.howToChange.link,
          this.#siteValues(profile, to.at, to.partySize),
          {
            action: "change",
            venueName: record.venue.name,
            at: to.at,
            partySize: to.partySize,
            deposit: yes.deposit ?? record.policy.deposit,
            noShowFee: yes.noShowFee ?? record.policy.noShowFee,
            approvalId: yes.approvalId,
          },
          key,
          record.id,
          ctl
        );
        const stopped = this.#siteNotDone(outcome);
        if (stopped) return stopped;
        const proof = proofOfPage(
          { ...ask, venueName: record.venue.name },
          text ?? "",
          profile.proof
        );
        if (proof.kind !== "proved")
          return this.#changeUnproved(record, key, proof);
        return this.#changed(
          record,
          {
            ...record,
            at: to.at,
            partySize: to.partySize,
            confirmationCode: proof.code,
          },
          key
        );
      }
      case "call": {
        const calls = this.#deps.calls;
        if (calls === undefined || record.howToChange.phone === undefined)
          return { kind: "link", link: record.howToChange.link };
        await this.#deps.ledger.keepAttempt({
          key,
          state: "pressed",
          recordId: record.id,
          at: this.#deps.now(),
        });
        const name =
          `${input.guest.givenName} ${input.guest.familyName}`.trim();
        const lines = await this.#call(
          calls,
          {
            phone: record.howToChange.phone,
            onBehalfOf: name,
            purpose: `Move the table for ${String(record.partySize)} under ${name}${record.confirmationCode && record.confirmationCode !== "by-phone" ? ` (reference ${record.confirmationCode})` : ""} from ${dayWords(record.at)} at ${clockWords(record.at)} to ${dayWords(to.at)} at ${clockWords(to.at)}, for ${String(to.partySize)}. If that time is not possible, keep the booking as it is.`,
            key,
            approvalId: yes.approvalId,
          },
          ctl
        );
        const proof: Proof =
          lines === undefined
            ? { kind: "unproved", reason: "call_unread" }
            : proofOfCall(ask, lines);
        if (proof.kind !== "proved")
          return this.#changeUnproved(record, key, proof);
        return this.#changed(
          record,
          {
            ...record,
            at: to.at,
            partySize: to.partySize,
            confirmationCode:
              proof.code === "by-phone" ? record.confirmationCode : proof.code,
          },
          key
        );
      }
      default:
        return { kind: "link", link: record.howToChange.link };
    }
  }

  #claimed(record: BookingRecord, key: string) {
    return this.#deps.ledger.claimAttempt({
      key,
      state: "started",
      recordId: record.id,
      at: this.#deps.now(),
    });
  }

  /** A move or a cancel another run of the same call holds: the record as it stands, unclear. */
  async #heldBy(record: BookingRecord): Promise<DeskResult> {
    const now = (await this.#deps.ledger.record(record.id)) ?? record;
    if (now.status === "cancelled") return this.#resultOf(now);
    return { kind: "unclear", record: now };
  }

  async #changed(
    before: BookingRecord,
    after: BookingRecord,
    key: string
  ): Promise<DeskResult> {
    let next = this.#settle(
      after,
      { status: "confirmed" },
      this.#event("changed")
    );
    const receipt = receiptFor("changed", next, this.#deps.now(), {
      previousAt: before.at,
    });
    next = { ...next, receipts: [...next.receipts, receipt] };
    await this.#save(next, before);
    await this.#deps.ledger.keepAttempt({
      key,
      state: "settled",
      recordId: next.id,
      at: this.#deps.now(),
    });
    return { kind: "changed", record: next, receipt };
  }

  async #changeUnproved(
    record: BookingRecord,
    key: string,
    proof: Proof
  ): Promise<DeskResult> {
    if (proof.kind === "refuted") {
      // The place said no: the booking stands as it was.
      await this.#deps.ledger.keepAttempt({
        key,
        state: "settled",
        recordId: record.id,
        at: this.#deps.now(),
      });
      return { kind: "not_done", reason: proof.reason };
    }
    const unclear = this.#settle(
      record,
      { status: "unclear" },
      this.#event("unproved", reasonOf(proof))
    );
    await this.#save(unclear, record);
    return { kind: "unclear", record: unclear };
  }

  /** Cancel a booking, after the person's yes. */
  async cancel(input: {
    readonly record: BookingRecord;
    readonly yes: BookingYes | undefined;
    readonly guest: Traveller;
    readonly ctl: Ctl;
  }): Promise<DeskResult> {
    const { record, yes, ctl } = input;
    const covered = yesCovers(yes, "cancel", {
      venueName: record.venue.name,
      at: record.at,
      partySize: record.partySize,
      bookingId: record.id,
    });
    if (covered !== "ok" || yes === undefined)
      return {
        kind: "needs_yes",
        reason: covered === "ok" ? "no_yes" : covered,
      };
    if (record.status === "cancelled") {
      return {
        kind: "cancelled",
        record,
        receipt:
          record.receipts.at(-1) ??
          receiptFor("cancelled", record, this.#deps.now()),
      };
    }
    // Past the free window a cancel costs the no-show fee: asked first, as an appointment's is (C3F5).
    const late = lateFeeAsked(record, yes, this.#deps.now());
    if (late !== undefined) return late;
    const key = attemptKey(record.ownerRef, yes);
    // One yes cancels once, however often its call runs at once (F2Y7d).
    if (!(await this.#claimed(record, key))) return this.#heldBy(record);
    let proof: Proof;
    switch (record.route) {
      case "partner": {
        const partner = this.#deps.partners.find(
          (one) => one.partner === record.via
        );
        if (
          partner === undefined ||
          !partner.can.cancel ||
          record.externalId === undefined
        )
          return { kind: "link", link: record.howToChange.link };
        await this.#deps.ledger.keepAttempt({
          key,
          state: "pressed",
          recordId: record.id,
          at: this.#deps.now(),
        });
        const current: PartnerBooking = {
          bookingId: record.externalId,
          confirmationCode: record.confirmationCode ?? record.externalId,
          venueId: record.venue.partnerVenueId ?? "",
          at: record.at,
          partySize: record.partySize,
          status: "confirmed",
          policy: record.policy,
        };
        try {
          const gone = await partner.cancel(
            { booking: current, idempotencyKey: wireKey(key) },
            ctl
          );
          proof =
            gone.status === "cancelled"
              ? { kind: "proved", code: gone.confirmationCode }
              : { kind: "unproved", reason: gone.status };
        } catch (cause) {
          if (
            cause instanceof PartnerRefusedError &&
            cause.refusal === "already_cancelled"
          ) {
            proof = { kind: "proved", code: current.confirmationCode };
          } else if (cause instanceof PartnerRefusedError) {
            proof = { kind: "refuted", reason: cause.refusal };
          } else if (cause instanceof PortError && partner.can.lookup) {
            const found = await partner.lookup(
              record.externalId,
              current.venueId,
              ctl
            );
            proof =
              found?.status === "cancelled"
                ? { kind: "proved", code: found.confirmationCode }
                : { kind: "unproved", reason: "answer_lost" };
          } else if (cause instanceof PortError) {
            proof = { kind: "unproved", reason: "answer_lost" };
          } else {
            throw cause;
          }
        }
        break;
      }
      case "site": {
        const profile = profileById(record.via);
        if (
          profile === undefined ||
          this.#deps.site === undefined ||
          !record.howToChange.link
        )
          return { kind: "link", link: record.howToChange.link };
        const { outcome, text } = await this.#runSite(
          profile,
          "cancel",
          record.howToChange.link,
          {},
          {
            action: "cancel",
            venueName: record.venue.name,
            at: record.at,
            partySize: record.partySize,
            deposit: record.policy.deposit,
            // A late-cancel fee the page names is covered only by their yes to it.
            noShowFee: yes.acceptedFee,
            approvalId: yes.approvalId,
          },
          key,
          record.id,
          ctl
        );
        const stopped = this.#siteNotDone(outcome);
        if (stopped) return stopped;
        proof = proofOfCancelPage(record.confirmationCode ?? "", text ?? "");
        break;
      }
      case "call": {
        const calls = this.#deps.calls;
        if (calls === undefined || record.howToChange.phone === undefined)
          return { kind: "link", link: record.howToChange.link };
        await this.#deps.ledger.keepAttempt({
          key,
          state: "pressed",
          recordId: record.id,
          at: this.#deps.now(),
        });
        const name =
          `${input.guest.givenName} ${input.guest.familyName}`.trim();
        const lines = await this.#call(
          calls,
          {
            phone: record.howToChange.phone,
            onBehalfOf: name,
            purpose: `Cancel the table for ${String(record.partySize)} on ${dayWords(record.at)} at ${clockWords(record.at)} under ${name}.`,
            key,
            approvalId: yes.approvalId,
          },
          ctl
        );
        const said = (lines ?? []).join("\n");
        proof =
          lines === undefined
            ? { kind: "unproved", reason: "call_unread" }
            : /\b(?:can(?:no|')t|cannot|unable)\b/iu.test(said)
              ? { kind: "refuted", reason: "they_said_no" }
              : /\b(?:cancel(?:l)?ed|taken (?:it|you) off|removed)\b/iu.test(
                    said
                  )
                ? {
                    kind: "proved",
                    code: record.confirmationCode ?? "by-phone",
                  }
                : { kind: "unproved", reason: "no_yes" };
        break;
      }
      default:
        return { kind: "link", link: record.howToChange.link };
    }
    if (proof.kind === "refuted") {
      await this.#deps.ledger.keepAttempt({
        key,
        state: "settled",
        recordId: record.id,
        at: this.#deps.now(),
      });
      return { kind: "not_done", reason: proof.reason };
    }
    if (proof.kind !== "proved") {
      const unclear = this.#settle(
        record,
        { status: "unclear" },
        this.#event("unproved", reasonOf(proof))
      );
      await this.#save(unclear, record);
      return { kind: "unclear", record: unclear };
    }
    let next = this.#settle(
      record,
      { status: "cancelled" },
      this.#event("cancelled")
    );
    const receipt = receiptFor("cancelled", next, this.#deps.now());
    next = { ...next, receipts: [...next.receipts, receipt] };
    await this.#save(next, record);
    await this.#deps.ledger.keepAttempt({
      key,
      state: "settled",
      recordId: next.id,
      at: this.#deps.now(),
    });
    return { kind: "cancelled", record: next, receipt };
  }
}
