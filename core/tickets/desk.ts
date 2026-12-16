/**
 * Tickets from chat (field round 2, builder C2, decisions TAT1, TAT2, TAT4 and TAT5): find the show,
 * hold seats on the seller's own site up to the press that pays and stop there, ask the person with
 * the seats, every fee, the total and what the seller allows afterwards, and only on that yes buy.
 * The buy holds again from the event's page with the very seats said yes to, and presses only if
 * the checkout still shows the same seats, fees and total; then each further press of a checkout
 * in parts goes only while the total is unchanged (`buyHeld`). An attempt is on the ledger before
 * the press, so the same yes never presses twice, and a press whose answer was lost is read back,
 * never pressed again. Bought only on the confirmation page's proof; the tickets go into the chat,
 * a reminder is planned, and the calendar entry is offered. A seller whose site walls the browser
 * off (BookMyShow, the walled cinemas) or that only sells under its own terms gets its link and
 * why. Pure apart from the hands and the ledger it is given.
 */
import type { FeeLine, Money } from "../ports/booking/offers";
import type { ActOutcome } from "../ports/browser";
import type { Ctl } from "../ports/common";
import { commits } from "../browser/commit";
import type { ReplayPort } from "../browser/recipes/replay";
import type { PersonalKind } from "../browser/steps";
import type { BookingLedger } from "../bookings/ledger";
import type { BookingRecord } from "../bookings/model";
import { isLive } from "../bookings/model";
import { proofOfCancelPage } from "../bookings/proof";
import type { PlannedReminder } from "../bookings/reminders";
import type { CalendarEventInput } from "../ports/calendar";
import type { Charges } from "./charges";
import { chargesOn, moneyText } from "./charges";
import {
  afterSaleAnswer,
  calendarEntry,
  proofOfTicketPage,
  ticketRecord,
  ticketReminders,
  ticketsInChat,
} from "./follow-ups";
import type { AfterSaleAnswer, TicketDetails } from "./follow-ups";
import { readSeatRule } from "./seats";
import { afterSaleLines, browserMay, sellerById } from "./sellers";
import type { TicketSeller } from "./sellers";
import { buyHeld, cancelOrder, holdTickets } from "./sites/hold";
import type { HoldOutcome, TicketPress, TicketRun } from "./sites/hold";
import type { TicketSiteProfile } from "./sites/profile";
import { ticketProfileFor, ticketSiteProfiles } from "./sites/profiles";
import { chargesLine, showLine } from "./words";

/** The show, as the person asked for it and the listing named it. */
export interface TicketShow {
  /** The seller's id in `./sellers.ts`. */
  readonly seller: string;
  /** The event's or the film's own page on the seller's site, from the listing. */
  readonly page: string;
  readonly title: string;
  readonly venueName: string;
  /** Local to the venue, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly count: number;
  /** IANA, the venue's own clock. */
  readonly timeZone: string;
  readonly address?: string | undefined;
  /** Their rule in words: "two together, middle, under $20". */
  readonly rule?: string | undefined;
  /** The seats they named themselves: "F7 and F8". */
  readonly named?: string | undefined;
}

/** What the question showed, and so what the press is bound to (TAT2). */
export interface TicketYes {
  /** The framework's id for the approved call: one yes, one purchase. */
  readonly approvalId: string;
  /** Labels, "F7". Empty for general admission. */
  readonly seats: readonly string[];
  readonly tickets?: Money | undefined;
  readonly fees: readonly FeeLine[];
  readonly total: Money;
}

/** What one press is bound to: the seller, and a buy's yes or the order a cancel is for. */
export type TicketBound =
  | { readonly action: "buy"; readonly seller: string; readonly yes: TicketYes }
  | {
      readonly action: "cancel";
      readonly seller: string;
      readonly approvalId: string;
      readonly code: string;
      /** The press's place in the cancel: 0 on the order's page, then a seller's "Yes, cancel". */
      readonly part: number;
    };

/** A browser opened for one seller's flow, owned by the caller, through the gated browser port. */
export interface TicketHands {
  open(
    profile: TicketSiteProfile,
    ctl: Ctl
  ): Promise<{
    readonly port: ReplayPort;
    readonly sessionId: string;
    readonly close: () => Promise<void>;
  }>;
  mayShare(profile: TicketSiteProfile, kind: PersonalKind): boolean;
  mayGo(address: string): Promise<boolean>;
  /** The press, through the commit gate, bound to the yes: a buy's seats and total, or a cancel. */
  press(
    sessionId: string,
    press: TicketPress,
    bound: TicketBound,
    ctl: Ctl
  ): Promise<ActOutcome>;
}

export interface TicketDeskDeps {
  readonly ledger: BookingLedger;
  readonly now: () => number;
  readonly newId: () => string;
  /** Where reminders go: dropped by key, added as planned (the BK-3 schedules path). */
  readonly reminders: (change: {
    readonly drop: readonly string[];
    readonly add: readonly PlannedReminder[];
  }) => Promise<void>;
  /** Undefined where no browser may drive a seller's site here: every seller gets its link. */
  readonly hands?: TicketHands | undefined;
  /** Their details for a checkout that asks them, each going in only where the hands allow. */
  readonly details: Readonly<Partial<Record<"email" | "phone", string>>>;
  /** The person's own clock, so no reminder lands in their night. */
  readonly personZone?: string | undefined;
}

function listWords(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/**
 * The one question for a ticket yes, from the call alone and never from a model's words (TAT2):
 * the show, the seats, each fee by its own name and the total, what the seller allows afterwards,
 * and the buy.
 */
export function ticketQuestion(input: {
  readonly show: Pick<TicketShow, "title" | "venueName" | "at" | "count">;
  readonly seller: TicketSeller;
  readonly yes: Omit<TicketYes, "approvalId">;
}): readonly string[] {
  const charges: Charges = {
    tickets: input.yes.tickets,
    fees: input.yes.fees,
    total: input.yes.total,
    addsUp: true,
  };
  return [
    showLine(input.show),
    input.yes.seats.length > 0
      ? `Seats ${listWords(input.yes.seats)}.`
      : "General admission, no assigned seats.",
    chargesLine(charges),
    ...afterSaleLines(input.seller),
    `Buy them on ${input.seller.name} for ${moneyText(input.yes.total)}?`,
  ];
}

const sameMoney = (a: Money | undefined, b: Money | undefined) =>
  a?.amountMinor === b?.amountMinor && a?.currency === b?.currency;

const feeKey = (fee: FeeLine) =>
  `${fee.label.trim().toLowerCase()}|${String(fee.amount.amountMinor)}|${fee.amount.currency}`;

/** Whether the checkout now shows exactly what the yes was to: the seats, each fee, the total. */
export function sameAsYes(
  ready: Extract<HoldOutcome, { kind: "ready" }>,
  yes: Omit<TicketYes, "approvalId">
) {
  const seats = ready.seats.map((seat) => seat.label);
  return (
    seats.length === yes.seats.length &&
    seats.every((label) => yes.seats.includes(label)) &&
    sameMoney(ready.charges.total, yes.total) &&
    sameMoney(ready.charges.tickets, yes.tickets) &&
    JSON.stringify(ready.charges.fees.map(feeKey).toSorted()) ===
      JSON.stringify(yes.fees.map(feeKey).toSorted())
  );
}

/**
 * The commit gate's binding for a ticket press (TX-5, TAT4): the button commits, and for a buy the
 * page it is on shows the total said yes to and every seat by its label; for a cancel, the order's
 * own code. Any hands' `press` calls this before it acts, and refuses when it is false.
 */
export function pressMatchesYes(
  press: TicketPress,
  bound: TicketBound,
  currency: string
) {
  const text = press.page.lines ?? press.page.text;
  if (bound.action === "cancel") {
    if (!/\b(?:cancel|refund)/iu.test(press.target.name)) return false;
    // The first press is on the order's own page, which names it; a seller's second ask follows it
    // on the same run and must still be about a cancel.
    return bound.part === 0
      ? bound.code !== "" && text.includes(bound.code)
      : /\bcancel/iu.test(text);
  }
  const charges = chargesOn(text, currency);
  return (
    commits({ role: press.target.role, name: press.target.name }) &&
    charges !== undefined &&
    sameMoney(charges.total, bound.yes.total) &&
    bound.yes.seats.every((label) =>
      new RegExp(`\\b${label.replace(/(\d+)$/u, "\\s?-?\\s?$1")}\\b`, "u").test(
        text
      )
    )
  );
}

export type HoldResult =
  /** At the press that pays: ask these lines, with these values for the buy. */
  | {
      readonly kind: "held";
      readonly lines: readonly string[];
      readonly yes: Omit<TicketYes, "approvalId">;
    }
  /** Not driven here: the seller's own page, and why, in our words. */
  | {
      readonly kind: "link";
      readonly link: string;
      readonly why: string;
    }
  | {
      readonly kind: "not_held";
      readonly reason: string;
      readonly lines?: readonly string[] | undefined;
      readonly alternatives?: readonly string[] | undefined;
    };

export type BuyResult =
  | {
      readonly kind: "bought";
      readonly record: BookingRecord;
      readonly details: TicketDetails;
      /** The tickets in the chat: where they are and the order's code. */
      readonly lines: readonly string[];
      readonly reminders: number;
      /** For the person's own calendar, asked once, never added unasked. */
      readonly calendar?: CalendarEventInput | undefined;
    }
  /** The same yes came again: read back, never pressed again. */
  | { readonly kind: "already"; readonly recordId?: string | undefined }
  /** The checkout now shows other seats, fees or a total: ask again with these lines. */
  | { readonly kind: "ask_again"; readonly lines: readonly string[] }
  /** Pressed, and nothing proves it either way: read back, never pressed again. */
  | {
      readonly kind: "unclear";
      readonly reason: string;
      readonly record?: BookingRecord | undefined;
    }
  | HoldResult;

export type CancelResult =
  | {
      readonly kind: "cancelled";
      readonly record: BookingRecord;
      readonly lines: readonly string[];
    }
  /** What the seller allows, and how: a link, its support, or nothing. Nothing pressed. */
  | { readonly kind: "after_sale"; readonly answer: AfterSaleAnswer }
  | { readonly kind: "unclear"; readonly reason: string }
  | { readonly kind: "not_done"; readonly reason: string };

/** Why a hold stopped, as a code and, where it helps, what the page offered instead. */
function notHeld(outcome: Exclude<HoldOutcome, { kind: "ready" }>): HoldResult {
  switch (outcome.kind) {
    case "showtime_gone":
      return {
        kind: "not_held",
        reason: "showtime_gone",
        alternatives: outcome.alternatives,
      };
    case "no_seats":
      return { kind: "not_held", reason: `no_seats_${outcome.pick.why}` };
    case "named_seats":
      return {
        kind: "not_held",
        reason: "named_seats",
        lines: [
          ...(outcome.taken.length > 0
            ? [
                `${listWords(outcome.taken)} ${outcome.taken.length === 1 ? "is" : "are"} sold.`,
              ]
            : []),
          ...(outcome.missing.length > 0
            ? [`${listWords(outcome.missing)} isn't on the map.`]
            : []),
        ],
      };
    case "over_limit":
      return {
        kind: "not_held",
        reason: "over_limit",
        lines: [chargesLine(outcome.charges)],
      };
    case "share_first":
      return {
        kind: "not_held",
        reason: `share_${outcome.detail ?? "details"}`,
      };
    case "stale":
      return { kind: "not_held", reason: `stale_${outcome.flow}` };
    case "handover":
      return { kind: "not_held", reason: `handover_${outcome.reason}` };
    case "refused":
      return { kind: "not_held", reason: outcome.reason };
    default:
      return { kind: "not_held", reason: outcome.kind };
  }
}

/** An attempt's key starts with its owner's ref, as the booking ledger keeps it (BKR6). */
const attemptKey = (ownerRef: string, what: string, approvalId: string) =>
  `${ownerRef}|tickets-${what}|${approvalId}`;

export class TicketDesk {
  readonly #deps: TicketDeskDeps;

  constructor(deps: TicketDeskDeps) {
    this.#deps = deps;
  }

  /** The seller, its recipe and hands, or its link and why. */
  #route(show: TicketShow):
    | {
        readonly seller: TicketSeller;
        readonly profile: TicketSiteProfile;
        readonly hands: TicketHands;
      }
    | HoldResult {
    const seller = sellerById(show.seller);
    if (!seller) return { kind: "not_held", reason: "unknown_seller" };
    const may = browserMay(seller);
    if (!may.may) return { kind: "link", link: show.page, why: may.why };
    const profile = ticketProfileFor(seller.id);
    const hands = this.#deps.hands;
    if (!profile || !hands) {
      return {
        kind: "link",
        link: show.page,
        why: `I can't buy on ${seller.name} from here yet. Here's the page to finish it in one tap.`,
      };
    }
    return { seller, profile, hands };
  }

  async #hold(
    route: { readonly profile: TicketSiteProfile; readonly hands: TicketHands },
    show: TicketShow,
    named: string | undefined,
    ctl: Ctl
  ) {
    const { profile, hands } = route;
    const opened = await hands.open(profile, ctl);
    const run: TicketRun = {
      port: opened.port,
      sessionId: opened.sessionId,
      ctl,
      profile,
      start: show.page,
      ask: {
        title: show.title,
        venueName: show.venueName,
        at: show.at,
        count: show.count,
        rule:
          named === undefined && show.rule !== undefined
            ? readSeatRule(show.rule, profile.currency)
            : undefined,
        named,
      },
      details: this.#deps.details,
      mayShare: (kind) => hands.mayShare(profile, kind),
      mayGo: (address) => hands.mayGo(address),
    };
    return { run, opened, outcome: await holdTickets(run) };
  }

  /** As far as the press that pays, and no further: what the yes will be asked with. */
  async hold(show: TicketShow, ctl: Ctl): Promise<HoldResult> {
    const route = this.#route(show);
    if ("kind" in route) return route;
    const { opened, outcome } = await this.#hold(route, show, show.named, ctl);
    await opened.close();
    if (outcome.kind !== "ready") return notHeld(outcome);
    return {
      kind: "held",
      lines: outcome.lines,
      yes: {
        seats: outcome.seats.map((seat) => seat.label),
        tickets: outcome.charges.tickets,
        fees: outcome.charges.fees,
        total: outcome.charges.total,
      },
    };
  }

  /** After the yes to `ticketQuestion`: the very seats, fees and total, or nothing pressed. */
  async buy(
    input: {
      readonly ownerRef: string;
      readonly show: TicketShow;
      readonly yes: TicketYes;
    },
    ctl: Ctl
  ): Promise<BuyResult> {
    const { show, yes } = input;
    const { ledger } = this.#deps;
    const key = attemptKey(input.ownerRef, "buy", yes.approvalId);
    const standing = await ledger.attempt(key);
    if (standing) {
      return standing.state === "settled"
        ? { kind: "already", recordId: standing.recordId }
        : { kind: "unclear", reason: "pressed_before" };
    }
    const route = this.#route(show);
    if ("kind" in route) return route;
    const named = yes.seats.length > 0 ? listWords(yes.seats) : undefined;
    const { run, opened, outcome } = await this.#hold(route, show, named, ctl);
    try {
      if (outcome.kind !== "ready") return notHeld(outcome);
      if (!sameAsYes(outcome, yes)) {
        return { kind: "ask_again", lines: outcome.lines };
      }
      // One yes presses once, however often it is sent: only the first claim goes on (ORT3).
      const first = await ledger.claimAttempt({
        key,
        state: "started",
        at: this.#deps.now(),
      });
      if (!first) return { kind: "unclear", reason: "pressed_before" };
      const bought = await buyHeld(
        run,
        outcome,
        (press) =>
          route.hands.press(
            opened.sessionId,
            press,
            { action: "buy", seller: route.seller.id, yes },
            ctl
          ),
        () =>
          ledger.keepAttempt({ key, state: "pressed", at: this.#deps.now() })
      );
      if (bought.kind === "press_lost") {
        return { kind: "unclear", reason: "press_lost" };
      }
      if (bought.kind === "total_changed") {
        // A checkout in parts whose total moved after its summary's press: the press that pays
        // was never made. Ask again with what it shows now.
        return {
          kind: "ask_again",
          lines: bought.charges
            ? [chargesLine(bought.charges), "Nothing was paid."]
            : ["The checkout's total couldn't be read, so nothing was paid."],
        };
      }
      if (bought.kind !== "pressed") {
        return bought.presses > 0
          ? { kind: "unclear", reason: bought.cause }
          : { kind: "not_held", reason: bought.cause };
      }
      const page = bought.page;
      const proof = proofOfTicketPage(
        { title: show.title, at: show.at, count: show.count },
        page.lines ?? page.text,
        route.profile.proof
      );
      if (proof.kind !== "proved" && proof.kind !== "mismatch") {
        return { kind: "unclear", reason: proof.reason };
      }
      const now = this.#deps.now();
      const order = ticketRecord({
        id: this.#deps.newId(),
        ownerRef: input.ownerRef,
        seller: route.seller,
        via: route.profile.id,
        route: "site",
        proof,
        ask: { title: show.title, at: show.at, count: show.count },
        venue: {
          name: show.venueName,
          timeZone: show.timeZone,
          address: show.address,
        },
        seats: outcome.seats,
        total: outcome.charges.total,
        orderPage: page.url,
        now,
      });
      await ledger.keep(order.record);
      await ledger.keepAttempt({
        key,
        state: "settled",
        recordId: order.record.id,
        at: now,
      });
      if (proof.kind === "mismatch") {
        return {
          kind: "unclear",
          reason: "not_as_asked",
          record: order.record,
        };
      }
      const add = ticketReminders(
        order.record,
        order.details,
        route.seller,
        now,
        this.#deps.personZone
      );
      await this.#deps.reminders({ drop: [], add });
      return {
        kind: "bought",
        record: order.record,
        details: order.details,
        lines: ticketsInChat(order.record, order.details, route.seller),
        reminders: add.length,
        calendar: calendarEntry(order.record, order.details, route.seller),
      };
    } finally {
      await opened.close();
    }
  }

  /** The details a cancel reads, from the record alone. */
  #detailsOf(record: BookingRecord, seller: TicketSeller): TicketDetails {
    return {
      bookingId: record.id,
      seller: seller.id,
      title: record.venue.name,
      count: record.partySize,
      seats: [],
      delivery: { kind: seller.delivery, link: record.howToChange.link },
    };
  }

  /**
   * "Cancel my tickets": what the seller allows, and where it lets a person cancel on its own
   * order page and the browser serves it, the cancel after a fresh yes, proved by the page.
   */
  async cancel(
    input: { readonly record: BookingRecord; readonly approvalId: string },
    ctl: Ctl
  ): Promise<CancelResult> {
    const { record } = input;
    if (record.vertical !== "event" || !isLive(record)) {
      return { kind: "not_done", reason: "not_live" };
    }
    const profile = this.#profileOf(record.via);
    const seller = profile ? sellerById(profile.seller) : undefined;
    if (!seller || !profile)
      return { kind: "not_done", reason: "unknown_seller" };
    const hands = this.#deps.hands;
    const now = this.#deps.now();
    const answer = afterSaleAnswer({
      record,
      details: this.#detailsOf(record, seller),
      seller,
      intent: "cancel",
      now,
      canCancelHere:
        hands !== undefined &&
        browserMay(seller).may &&
        profile.flows.cancel !== undefined,
    });
    if (answer.route !== "here" || !hands || !record.howToChange.link) {
      return { kind: "after_sale", answer };
    }
    const { ledger } = this.#deps;
    const key = attemptKey(record.ownerRef, "cancel", input.approvalId);
    const first = await ledger.claimAttempt({
      key,
      state: "started",
      at: now,
    });
    if (!first) return { kind: "unclear", reason: "pressed_before" };

    const opened = await hands.open(profile, ctl);
    try {
      const run = {
        port: opened.port,
        sessionId: opened.sessionId,
        ctl,
        profile,
        mayShare: (kind: PersonalKind) => hands.mayShare(profile, kind),
        mayGo: (address: string) => hands.mayGo(address),
      };
      let part = 0;
      const done = await cancelOrder(
        run,
        record.howToChange.link,
        (press) => {
          const bound: TicketBound = {
            action: "cancel",
            seller: seller.id,
            approvalId: input.approvalId,
            code: record.confirmationCode ?? "",
            part,
          };
          part += 1;
          return hands.press(opened.sessionId, press, bound, ctl);
        },
        () =>
          ledger.keepAttempt({ key, state: "pressed", at: this.#deps.now() })
      );
      if (done.kind === "not_offered") return { kind: "after_sale", answer };
      if (done.kind !== "pressed") {
        return "presses" in done && done.presses > 0
          ? { kind: "unclear", reason: done.kind }
          : { kind: "not_done", reason: done.kind };
      }
      const proof = proofOfCancelPage(
        record.confirmationCode ?? "",
        done.page.lines ?? done.page.text
      );
      if (proof.kind !== "proved") {
        return {
          kind: "unclear",
          reason: proof.kind === "unproved" ? proof.reason : proof.kind,
        };
      }
      const cancelled: BookingRecord = {
        ...record,
        status: "cancelled",
        receipts: [
          ...record.receipts,
          {
            kind: "cancelled",
            at: now,
            code: record.confirmationCode,
            lines: [
              `Cancelled: ${record.venue.name}, order ${record.confirmationCode ?? ""}.`,
            ],
          },
        ],
        history: [...record.history, { kind: "cancelled", at: now }],
        updatedAt: now,
      };
      await ledger.keep(cancelled);
      await ledger.keepAttempt({
        key,
        state: "settled",
        recordId: record.id,
        at: now,
      });
      await this.#deps.reminders({
        drop: ticketReminders(
          record,
          this.#detailsOf(record, seller),
          seller,
          now,
          this.#deps.personZone
        ).map((one) => one.key),
        add: [],
      });
      return {
        kind: "cancelled",
        record: cancelled,
        lines: cancelled.receipts.at(-1)?.lines ?? [],
      };
    } finally {
      await opened.close();
    }
  }

  /** The recipe a record went through, by its id (a profile's id is its seller's). */
  #profileOf(via: string) {
    return ticketSiteProfiles().find((one) => one.id === via);
  }
}
