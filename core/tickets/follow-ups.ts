/**
 * What follows a ticket order (decision TKX7), on the booking lifecycle's own record
 * (`core/bookings/model.ts`, vertical `event`): the proof that it is bought, the tickets in the
 * chat (the order's page, where its QR code is, or the seller's app), the calendar entry, a
 * reminder before the show with the venue and the time, and change, transfer or cancel only where
 * the seller allows it, said as it is where it does not. Pure.
 */
import type { Money } from "../ports/booking/offers";
import type { CalendarEventInput } from "../ports/calendar";
import { localInstant } from "../monitors/chase";
import type { BookingRecord, BookingRoute } from "../bookings/model";
import { isLive } from "../bookings/model";
import type { Mismatch, PageProofRules, Proof } from "../bookings/proof";
import { plausibleCode } from "../bookings/proof";
import { datesIn, saysNotBooked, timesIn } from "../bookings/reading";
import { clockWords, dayWords } from "../bookings/reading";
import { planReminders } from "../bookings/reminders";
import type { PlannedReminder } from "../bookings/reminders";
import { moneyText } from "./charges";
import type { Seat } from "./seats";
import { seatWords } from "./seats";
import type { Allowance, TicketSeller } from "./sellers";
import { showLine, ticketCount } from "./words";

/** What a ticket order holds beyond the lifecycle's record. Kept beside it, by its id. */
export interface TicketDetails {
  readonly bookingId: string;
  readonly seller: string;
  readonly title: string;
  readonly count: number;
  /** Labels, "F7". Empty for general admission. */
  readonly seats: readonly string[];
  readonly total?: Money | undefined;
  /** Where the tickets are: the order's own page, or the seller's app. */
  readonly delivery: {
    readonly kind: TicketSeller["delivery"];
    readonly link?: string | undefined;
  };
  /** How long it runs, for the calendar, where the listing said. */
  readonly durationMinutes?: number | undefined;
}

/** How many tickets a page names: "2 tickets", "2 x Adult", "Qty: 2", "2 seats". */
export function ticketCountsIn(text: string): ReadonlySet<number> {
  const found = new Set<number>();
  const patterns = [
    /\b(\d{1,2})\s*(?:x\s*)?(?:tickets?|seats?|admissions?|adults?|general admission)\b/giu,
    /\b(?:qty|quantity|tickets)\s*[:x×]?\s*(\d{1,2})\b/giu,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = Number(match[1]);
      if (value > 0 && value <= 20) found.add(value);
    }
  }
  return found;
}

/**
 * What a seller's confirmation page proves: its own order code beside words that say it is done,
 * the day and the time asked, the count, and the show's title. Fail closed: anything missing is
 * unproved, and read back before anything else is tried.
 */
export function proofOfTicketPage(
  ask: { readonly title: string; readonly at: string; readonly count: number },
  text: string,
  rules: PageProofRules
): Proof {
  if (saysNotBooked(text) && !rules.done.test(text)) {
    return { kind: "refuted", reason: "page_says_not_booked" };
  }
  const code = rules.code.exec(text)?.[1];
  if (!plausibleCode(code)) return { kind: "unproved", reason: "no_code" };
  if (!rules.done.test(text)) return { kind: "unproved", reason: "not_done" };
  const dates = datesIn(text, Number(ask.at.slice(0, 4)));
  const times = timesIn(text);
  const counts = ticketCountsIn(text);
  if (dates.size === 0) return { kind: "unproved", reason: "no_day" };
  if (times.size === 0) return { kind: "unproved", reason: "no_time" };
  if (counts.size === 0) return { kind: "unproved", reason: "no_count" };
  const differs: Mismatch[] = [];
  if (!dates.has(ask.at.slice(0, 10))) differs.push("day");
  const [firstTime] = times;
  const timeDiffers = !times.has(ask.at.slice(11, 16));
  if (timeDiffers) differs.push("time");
  const [firstCount] = counts;
  const countDiffers = !counts.has(ask.count);
  if (countDiffers) differs.push("party");
  // The show's own title, the first words of it, as a page may shorten it.
  const head = ask.title.toLowerCase().split(/\s+/u).slice(0, 3).join(" ");
  if (!text.toLowerCase().includes(head)) differs.push("venue");
  if (differs.length === 0) return { kind: "proved", code };
  let shows: Extract<Proof, { kind: "mismatch" }>["shows"] = {};
  if (timeDiffers && firstTime !== undefined) {
    shows = { ...shows, at: `${ask.at.slice(0, 10)}T${firstTime}` };
  }
  if (countDiffers && firstCount !== undefined)
    shows = { ...shows, partySize: firstCount };
  return { kind: "mismatch", code, differs, shows };
}

/** A proved ticket order: the lifecycle's record, and the ticket details beside it. */
export interface TicketOrder {
  readonly record: BookingRecord;
  readonly details: TicketDetails;
}

/** The lifecycle's record of a proved order, and the ticket details beside it. */
export function ticketRecord(input: {
  readonly id: string;
  readonly ownerRef: string;
  readonly seller: TicketSeller;
  readonly via: string;
  readonly route: BookingRoute;
  readonly proof: Extract<Proof, { kind: "proved" | "mismatch" }>;
  readonly ask: {
    readonly title: string;
    readonly at: string;
    readonly count: number;
  };
  readonly venue: {
    readonly name: string;
    readonly timeZone: string;
    readonly address?: string | undefined;
  };
  readonly seats: readonly Seat[];
  readonly total?: Money | undefined;
  /** The order's own page on the seller's site, where its tickets are. */
  readonly orderPage?: string | undefined;
  readonly durationMinutes?: number | undefined;
  readonly now: number;
}): TicketOrder {
  const { seller } = input;
  const startsAt = localInstant(input.ask.at, input.venue.timeZone);
  const cutoff = seller.afterSale.cutoffMinutes;
  const cancelBy =
    seller.afterSale.cancel === "yes" &&
    startsAt !== undefined &&
    cutoff !== undefined
      ? new Date(startsAt - cutoff * 60_000).toISOString()
      : undefined;
  const record: BookingRecord = {
    id: input.id,
    ownerRef: input.ownerRef,
    vertical: "event",
    venue: {
      name: `${input.ask.title} at ${input.venue.name}`,
      page: input.orderPage,
      timeZone: input.venue.timeZone,
      address: input.venue.address,
    },
    at: input.ask.at,
    partySize: input.ask.count,
    status: input.proof.kind === "proved" ? "confirmed" : "mismatch",
    route: input.route,
    via: input.via,
    confirmationCode: input.proof.code,
    policy: { cancelBy, terms: seller.afterSale.words },
    howToChange: {
      route: input.route,
      link: input.orderPage,
      changeInPlace: seller.afterSale.change === "yes",
    },
    receipts: [
      {
        kind: "booked",
        at: input.now,
        code: input.proof.code,
        lines: [
          `Bought: ${showLine({ ...input.ask, venueName: input.venue.name })}`,
          ...(input.seats.length > 0
            ? [`Seats ${seatWords(input.seats)}.`]
            : []),
          ...(input.total ? [`Paid ${moneyText(input.total)}.`] : []),
          `${seller.name} order ${input.proof.code}.`,
        ],
      },
    ],
    history: [
      { kind: "pressed", at: input.now },
      {
        kind: input.proof.kind === "proved" ? "proved" : "mismatched",
        at: input.now,
      },
    ],
    createdAt: input.now,
    updatedAt: input.now,
  };
  return {
    record,
    details: {
      bookingId: input.id,
      seller: seller.id,
      title: input.ask.title,
      count: input.ask.count,
      seats: input.seats.map((seat) => seat.label),
      total: input.total,
      delivery: { kind: seller.delivery, link: input.orderPage },
      durationMinutes: input.durationMinutes,
    },
  };
}

/** The tickets in the chat: where they are, and the order's code to show at the door. */
export function ticketsInChat(
  record: BookingRecord,
  details: TicketDetails,
  seller: TicketSeller
): readonly string[] {
  const where =
    details.delivery.kind === "app"
      ? `Your tickets are in the ${seller.name} app, under your account's tickets. They show there as a barcode that changes, so screenshots won't scan.`
      : details.delivery.kind === "email"
        ? `${seller.name} emails the tickets to you. They're on the order page too.`
        : `Your QR code is on the order page. Show it at the door.`;
  return [
    `Your ${ticketCount(details.count)} for ${details.title}: ${dayWords(record.at)}, ${clockWords(record.at)}.`,
    ...(details.seats.length > 0 ? [`Seats ${details.seats.join(", ")}.`] : []),
    `${seller.name} order ${record.confirmationCode ?? "not shown"}.`,
    where,
    ...(details.delivery.link ? [details.delivery.link] : []),
  ];
}

const defaultMinutes = (seller: TicketSeller) =>
  seller.kind === "cinema" ? 150 : 180;

/** The calendar entry for the show, on the person's own calendar, with no one invited. */
export function calendarEntry(
  record: BookingRecord,
  details: TicketDetails,
  seller: TicketSeller
): CalendarEventInput | undefined {
  const startsAt = localInstant(record.at, record.venue.timeZone);
  if (startsAt === undefined) return undefined;
  const minutes = details.durationMinutes ?? defaultMinutes(seller);
  const end = localWall(startsAt + minutes * 60_000, record.venue.timeZone);
  return {
    summary: details.title,
    start: `${record.at}:00`,
    end,
    timeZone: record.venue.timeZone,
    location: [
      record.venue.name.replace(`${details.title} at `, ""),
      record.venue.address,
    ]
      .filter(Boolean)
      .join(", "),
    description: [
      `${ticketCount(details.count)} on ${seller.name}, order ${record.confirmationCode ?? "not shown"}.`,
      ...(details.seats.length > 0
        ? [`Seats ${details.seats.join(", ")}.`]
        : []),
      ...(details.delivery.link ? [`Tickets: ${details.delivery.link}`] : []),
    ].join("\n"),
    attendees: [],
  };
}

/** A moment as the zone's own wall clock, YYYY-MM-DDTHH:MM:SS, for an event's end. */
function localWall(at: number, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value])
  );
  return `${parts.year ?? ""}-${parts.month ?? ""}-${parts.day ?? ""}T${parts.hour ?? ""}:${parts.minute ?? ""}:${parts.second ?? ""}`;
}

/**
 * The reminder before the show, planned by the lifecycle (when, its key, never in their night),
 * with its words about the show: the title, the time, the venue and its address, the seats and
 * where the tickets are.
 */
export function ticketReminders(
  record: BookingRecord,
  details: TicketDetails,
  seller: TicketSeller,
  now: number,
  personZone?: string
): readonly PlannedReminder[] {
  const venueLine = `${[
    record.venue.name.replace(`${details.title} at `, ""),
    record.venue.address,
  ]
    .filter(Boolean)
    .join(", ")}.`;
  const ticketsLine =
    details.delivery.kind === "app"
      ? `Tickets are in the ${seller.name} app.`
      : details.delivery.link
        ? `Tickets: ${details.delivery.link}`
        : `Tickets are in your ${seller.name} email.`;
  return planReminders(record, now, personZone).map(
    (reminder): PlannedReminder =>
      reminder.kind === "before"
        ? {
            key: reminder.key,
            bookingId: reminder.bookingId,
            kind: reminder.kind,
            dueAt: reminder.dueAt,
            lines: [
              `Reminder: ${details.title} at ${clockWords(record.at)}, ${dayWords(record.at)}.`,
              venueLine,
              ...(details.seats.length > 0
                ? [`Seats ${details.seats.join(", ")}.`]
                : []),
              ticketsLine,
            ],
          }
        : reminder
  );
}

export type AfterSaleIntent = "cancel" | "change" | "transfer";

export interface AfterSaleAnswer {
  /** Whether it can be done at all now. */
  readonly can: boolean;
  /** `here`: we do it on their site after a yes. `link`: they do it in one tap. `support`: only the seller's support can. */
  readonly route: "here" | "link" | "support" | "none";
  readonly link?: string | undefined;
  readonly lines: readonly string[];
}

const allowanceOf = (
  seller: TicketSeller,
  intent: AfterSaleIntent
): Allowance => seller.afterSale[intent];

/**
 * "Can I cancel my tickets", "move them to Saturday", "send them to Priya": what the seller allows,
 * said as it is, and how. Nothing is done here: a cancel the browser can make is asked about first.
 */
export function afterSaleAnswer(input: {
  readonly record: BookingRecord;
  readonly details: TicketDetails;
  readonly seller: TicketSeller;
  readonly intent: AfterSaleIntent;
  readonly now: number;
  /** The browser has the seller's cancel flow, and the seller serves it. */
  readonly canCancelHere: boolean;
}): AfterSaleAnswer {
  const { record, details, seller, intent } = input;
  const allowed = allowanceOf(seller, intent);
  const link = details.delivery.link ?? record.howToChange.link;
  const startsAt = localInstant(record.at, record.venue.timeZone);
  const cutoff = seller.afterSale.cutoffMinutes ?? 0;
  const late = startsAt !== undefined && input.now > startsAt - cutoff * 60_000;
  if (!isLive(record)) {
    return {
      can: false,
      route: "none",
      lines: ["That order isn't active any more."],
    };
  }
  const verb =
    intent === "cancel" ? "cancel" : intent === "change" ? "swap" : "transfer";
  if (allowed === "no") {
    return {
      can: false,
      route: "none",
      lines: [
        `${seller.name} doesn't let you ${verb} these.`,
        seller.afterSale.words,
        ...(intent === "cancel" && seller.afterSale.transfer !== "no"
          ? ["You could transfer them to someone who can go."]
          : []),
      ],
    };
  }
  if (late && intent !== "transfer") {
    return {
      can: false,
      route: "none",
      lines: [
        cutoff > 0
          ? `It's too late: ${seller.name} allows that only until ${String(cutoff)} minutes before the start.`
          : `It's too late: ${seller.name} allows that only before the start.`,
      ],
    };
  }
  if (allowed === "varies") {
    return {
      can: true,
      route: seller.afterSale.where === "support" ? "support" : "link",
      link,
      lines: [
        `Whether you can ${verb} these is up to the ${seller.kind === "cinema" ? "cinema" : "organiser"}. The order page shows it if it's offered.`,
        seller.afterSale.words,
      ],
    };
  }
  const fee =
    intent === "cancel" && seller.afterSale.feeKept
      ? " The booking fee isn't refunded."
      : "";
  if (intent === "cancel" && input.canCancelHere) {
    return {
      can: true,
      route: "here",
      link,
      lines: [
        `${seller.name} lets you cancel these until ${cutoff > 0 ? `${String(cutoff)} minutes before` : "the start"}.${fee}`,
        `Want me to cancel ${ticketCount(details.count)} for ${details.title}?`,
      ],
    };
  }
  return {
    can: true,
    route: seller.afterSale.where === "support" ? "support" : "link",
    link,
    lines: [
      `${seller.name} lets you ${verb} these in your ${seller.afterSale.where === "app" ? "app" : "order"}.${fee}`,
      ...(link ? [link] : []),
    ],
  };
}
