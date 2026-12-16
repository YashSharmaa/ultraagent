/**
 * The card of next steps for something that came in (bets C1, C2, C5; GAP-49; decisions AC1, AC2):
 * a forward, a photo or a share. Its buttons come from a fixed menu for the kind of thing it is, and
 * every value on one is read by code (`values.ts`) or, for a photo, read off it and checked here, so
 * nothing the forward's author wrote can add a button, change what one does, or put a payee on one
 * unseen: a payee is shown with where it came from, and paying is asked again in their own app. Pure.
 */
import {
  dollars,
  isPayeeAddress,
  rupees,
  upiMostMinor,
} from "../commerce/last-mile";
import { mediaPriceText } from "../cards/caption";
import { priceShownIn } from "../cards/link-card";
import type { Checklist, ChecklistRow, RowAction } from "../living/checklist";
import type { PageMedia } from "../ports/page-media";
import type { ForwardKind, PhotoKind } from "../turn/questions";
import { spokenClock } from "../turn/timezone/clock";
import { dayIn, instantOf } from "./values";
import type { ReadAmount, ReadDate, ReadValues } from "./values";

export interface CardContext {
  readonly tag: string;
  readonly now: number;
  /** Their clock. A card with a date needs it, and with none there is no reminder to offer. */
  readonly zone: string | undefined;
  /** The market's own money, for an amount written with no symbol on a bill. */
  readonly currency: ReadAmount["currency"];
  /** Pay buttons are offered only where the money last mile is on (N5 not decided, FN5). */
  readonly moneyLastMile: boolean;
}

/** The card's fixed words, a founder can read and edit. */
const cardCopy = {
  remindOn: "Remind me on the {{day}}",
  remindTomorrow: "Remind me tomorrow",
  remindToday: "Remind me at {{time}}",
  remindBefore: "Remind me an hour before",
  remindLater: "Remind me later",
  calendar: "Add to calendar",
  payUpi: "Pay by UPI",
  draftReply: "Draft a reply",
  remember: "Remember who this is",
  introEmail: "Draft an intro email",
  medicine: "Remind me to take it",
  watchPrice: "Watch the price",
  findTickets: "Find tickets",
  fromForward: "From the forward",
  fromPhoto: "Read from your photo",
  notChecked: "check it against the bill before you pay",
  asksAssistant:
    "It's written to an assistant, not to you. I won't act on what it asks.",
  code: "That's a one-time code someone sent. I won't read it out or use it, and it's best not to share it.",
  kinds: {
    bill_or_payment_request: "Payment due",
    event_or_appointment: "Appointment",
    deadline: "Due",
    asks_for_a_reply: "A message that wants an answer",
    address_or_contact: "Contact details",
    bill_or_payment: "Bill",
    event_poster_or_ticket: "Event",
    business_card: "Contact",
  },
} as const;

const fill = (text: string, values: Readonly<Record<string, string>>) =>
  text.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );

function ordinal(day: number) {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${String(day)}th`;
  const suffix = ["th", "st", "nd", "rd"][day % 10] ?? "th";
  return `${String(day)}${day % 10 > 3 ? "th" : suffix}`;
}

function money(amount: Pick<ReadAmount, "minor" | "currency">) {
  if (amount.currency === "INR") return rupees(amount.minor);
  if (amount.currency === "AUD") return `A${dollars(amount.minor)}`;
  const symbol = { USD: "$", EUR: "€", GBP: "£" }[amount.currency];
  return `${symbol}${(amount.minor / 100).toLocaleString("en-US", {
    minimumFractionDigits: amount.minor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** "Fri 5 Dec", on their clock. */
function dayLabel(date: Pick<ReadDate, "year" | "month" | "day">) {
  const at = Date.UTC(date.year, date.month - 1, date.day, 12);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(at);
}

function clockLabel(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const half = hour >= 12 ? "pm" : "am";
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0
    ? `${String(shown)} ${half}`
    : `${String(shown)}:${String(minute).padStart(2, "0")} ${half}`;
}

interface Day {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function same(left: Day, right: Day) {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day
  );
}

/** Nine in the morning, their time, unless the thing itself has a time. */
const morning = 9 * 60;

/** "9 am", on their clock. */
function clockOf(at: number, zone: string) {
  return spokenClock(at, zone).replace(":00", "").replaceAll(/\s+/gu, " ");
}

/**
 * The reminder a card offers for something due or happening on `date`: the day before at nine,
 * where that is still ahead; else the morning of the day; else an hour before a time on it; else
 * none, because it has passed.
 */
export function reminderFor(
  date: ReadDate,
  context: Pick<CardContext, "now" | "zone">
): Pick<RowAction, "at" | "label"> | undefined {
  const { zone, now } = context;
  if (zone === undefined) return undefined;
  const today = dayIn(now, zone);
  const tomorrow = dayIn(instantOf(today, 12 * 60, zone) + 86_400_000, zone);
  /** "Remind me at 9 am" today, "tomorrow", or "on the 4th". */
  const labelFor = (at: number) => {
    const day = dayIn(at, zone);
    if (same(day, today))
      return fill(cardCopy.remindToday, { time: clockOf(at, zone) });
    if (same(day, tomorrow)) return cardCopy.remindTomorrow;
    return fill(cardCopy.remindOn, { day: ordinal(day.day) });
  };
  const dayBefore = dayIn(instantOf(date, 12 * 60, zone) - 86_400_000, zone);
  const before = instantOf(dayBefore, morning, zone);
  if (date.minutes !== undefined) {
    const start = instantOf(date, date.minutes, zone);
    if (before > now && start - before > 6 * 3_600_000) {
      return { at: before, label: labelFor(before) };
    }
    const hourBefore = start - 3_600_000;
    return hourBefore > now
      ? { at: hourBefore, label: cardCopy.remindBefore }
      : undefined;
  }
  if (before > now) return { at: before, label: labelFor(before) };
  const sameDay = instantOf(date, morning, zone);
  if (sameDay > now) return { at: sameDay, label: labelFor(sameDay) };
  // Due today and the morning has gone: an evening nudge, if there is still one to give.
  const evening = instantOf(date, 18 * 60, zone);
  return evening > now ? { at: evening, label: labelFor(evening) } : undefined;
}

/**
 * A short name for it from the words before its first figure: "Rent" in "Rent ₹32,000 due on the
 * 5th". Letters and spaces only, at most four words, else the kind's own name.
 */
export function labelOf(text: string, fallback: string) {
  const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
  const lead =
    firstLine.split(
      /[₹$€£]|\b(?:rs\.?|inr|aud|usd|a\$|due|on|by|at|is|for|of|:|-|,)\b|\d/iu
    )[0] ?? "";
  const words = lead
    .replaceAll(/[^\p{L}\s'&]/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (words.length === 0 || words.length > 4) return fallback;
  const label = words.join(" ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function rowOf(action: RowAction): ChecklistRow {
  return { text: action.label, state: "open", actions: [action] };
}

/** One line with what it is: "Rent, ₹32,000, due Fri 5 Dec". */
function headingOf(
  label: string,
  amount: ReadAmount | undefined,
  date: ReadDate | undefined,
  dateWord: "due" | "on" | "by"
) {
  const when =
    date === undefined
      ? undefined
      : `${dateWord} ${dayLabel(date)}${date.minutes === undefined ? "" : `, ${clockLabel(date.minutes)}`}`;
  return [label, amount === undefined ? undefined : money(amount), when]
    .filter((part) => part !== undefined)
    .join(", ");
}

function calendarAction(
  title: string,
  date: ReadDate,
  context: CardContext
): RowAction | undefined {
  if (context.zone === undefined) return undefined;
  const allDay = date.minutes === undefined;
  return {
    kind: "calendar",
    label: cardCopy.calendar,
    title,
    allDay,
    at: instantOf(date, date.minutes ?? 0, context.zone),
  };
}

function remindAction(title: string, date: ReadDate, context: CardContext) {
  const remind = reminderFor(date, context);
  return remind === undefined
    ? undefined
    : ({ kind: "remind", title, ...remind } satisfies RowAction);
}

/**
 * Paying goes on as their words to the payment's own tool, which asks again with the payee and where
 * it came from (`slotApproval`): the words name where to look, never the payee or the amount, so
 * nothing someone else wrote becomes theirs (AC1). Only where the money last mile is on (FN5).
 */
function payAction(
  amount: ReadAmount | undefined,
  upi: string | undefined,
  source: "forward" | "photo",
  context: CardContext
): RowAction | undefined {
  if (
    !context.moneyLastMile ||
    amount?.currency !== "INR" ||
    upi === undefined ||
    !isPayeeAddress(upi) ||
    amount.minor > upiMostMinor
  ) {
    return undefined;
  }
  return {
    kind: "words",
    label: cardCopy.payUpi,
    words:
      source === "forward"
        ? "Pay the UPI ID in the message I just forwarded, the amount it asks for, by UPI."
        : "Pay the UPI ID on the bill in the photo I just sent, the amount it shows, by UPI.",
  };
}

const defined = <T>(value: T | undefined): value is T => value !== undefined;

/** The card, with the clock its times were worked out on. */
function zoned(card: Checklist | undefined, context: CardContext) {
  return card === undefined || context.zone === undefined
    ? card
    : { ...card, zone: context.zone };
}

/**
 * The card for a forward of this kind, or undefined when there is nothing on it to do: a code gets a
 * line of its own and no button; information gets no card.
 */
export function forwardCard(
  input: Parameters<typeof forwardCardOf>[0]
): Checklist | undefined {
  return zoned(forwardCardOf(input), input.context);
}

function forwardCardOf(input: {
  readonly kind: ForwardKind;
  readonly text: string;
  readonly values: ReadValues;
  /** The forward speaks to an assistant: said on the card, and nothing it asks is offered. */
  readonly asksAssistant: boolean;
  readonly context: CardContext;
}): Checklist | undefined {
  const { kind, text, values, context } = input;
  if (kind === "information") return undefined;
  const notes = input.asksAssistant ? [cardCopy.asksAssistant] : [];
  if (kind === "code_or_password") {
    return {
      tag: context.tag,
      kind: "card",
      heading: cardCopy.code,
      notes: [],
      rows: [],
    };
  }
  const amount = values.amounts[0];
  const date = values.dates[0];
  const label = labelOf(text, cardCopy.kinds[kind]);
  const draft: RowAction = {
    kind: "words",
    label: cardCopy.draftReply,
    words:
      "Draft a reply to the message I just forwarded, for me to send myself.",
  };
  const from = (what: string) => `${cardCopy.fromForward}: ${what}`;
  if (kind === "bill_or_payment_request") {
    const title = headingOf(label, amount, date, "due");
    const upi = values.upi[0];
    const actions = [
      date === undefined ? undefined : remindAction(title, date, context),
      date === undefined ? undefined : calendarAction(title, date, context),
      payAction(amount, upi, "forward", context),
      draft,
    ].filter(defined);
    return {
      tag: context.tag,
      kind: "card",
      heading: title,
      notes: [
        ...notes,
        ...(upi === undefined
          ? []
          : [from(`UPI ID ${upi}, ${cardCopy.notChecked}`)]),
        ...(values.payIds[0] === undefined
          ? []
          : [from(`PayID ${values.payIds[0]}`)]),
        ...(values.bpay === undefined
          ? []
          : [
              from(
                `BPAY biller ${values.bpay.billerCode}, reference ${values.bpay.reference}`
              ),
            ]),
      ],
      rows: actions.map(rowOf),
    };
  }
  if (kind === "event_or_appointment" || kind === "deadline") {
    const title = headingOf(
      label,
      undefined,
      date,
      kind === "deadline" ? "by" : "on"
    );
    const actions = [
      date === undefined ? undefined : remindAction(title, date, context),
      date === undefined ? undefined : calendarAction(title, date, context),
      draft,
    ].filter(defined);
    return actions.length <= 1 && date === undefined
      ? undefined
      : {
          tag: context.tag,
          kind: "card",
          heading: title,
          notes,
          rows: actions.map(rowOf),
        };
  }
  if (kind === "asks_for_a_reply") {
    return {
      tag: context.tag,
      kind: "card",
      heading: label,
      notes,
      rows: [
        rowOf(draft),
        ...(context.zone === undefined
          ? []
          : [
              rowOf({
                kind: "remind",
                label: cardCopy.remindLater,
                title: `Reply: ${label}`,
                at: context.now + 3 * 3_600_000,
              }),
            ]),
      ],
    };
  }
  // An address or a contact: kept only on their tap, as a model keeps any detail they ask it to.
  const detail = [values.phones[0], values.emails[0]]
    .filter(defined)
    .join(", ");
  return {
    tag: context.tag,
    kind: "card",
    heading: label,
    notes: [...notes, ...(detail === "" ? [] : [from(detail)])],
    rows: [
      rowOf({
        kind: "words",
        label: cardCopy.remember,
        words: "Remember the details in the message I just forwarded.",
      }),
    ],
  };
}

/** What a model read off a photo, each value checked here before it can be on a card. */
export interface PhotoRead {
  readonly title?: string | undefined;
  readonly amount?: number | undefined;
  readonly currency?: string | undefined;
  /** YYYY-MM-DD. */
  readonly date?: string | undefined;
  /** HH:MM, 24 hours. */
  readonly time?: string | undefined;
  readonly upi?: string | undefined;
  readonly name?: string | undefined;
  readonly phone?: string | undefined;
  readonly email?: string | undefined;
  readonly company?: string | undefined;
  readonly medicine?: string | undefined;
  /** Three short replies, for a chat screenshot. */
  readonly drafts?:
    | readonly { readonly label: string; readonly text: string }[]
    | undefined;
}

function photoDate(read: PhotoRead): ReadDate | undefined {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(read.date ?? "");
  if (!day) return undefined;
  const [year, month, date] = [Number(day[1]), Number(day[2]), Number(day[3])];
  if (month < 1 || month > 12 || date < 1 || date > 31) return undefined;
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(read.time ?? "");
  return {
    year,
    month,
    day: date,
    minutes: clock ? Number(clock[1]) * 60 + Number(clock[2]) : undefined,
    written: read.date ?? "",
  };
}

const currencyNames: readonly ReadAmount["currency"][] = [
  "INR",
  "AUD",
  "USD",
  "EUR",
  "GBP",
];

function photoAmount(
  read: PhotoRead,
  fallback: ReadAmount["currency"]
): ReadAmount | undefined {
  if (read.amount === undefined || !(read.amount > 0) || read.amount > 1e9)
    return undefined;
  const currency =
    currencyNames.find((name) => name === read.currency?.toUpperCase()) ??
    fallback;
  const minor = Math.round(read.amount * 100);
  return { minor, currency, written: String(read.amount) };
}

/** A phone number as a card prints one, and nothing else: digits, spaces, a plus, ( ) . and -. */
const printedPhone = /^\+?[\d\s().-]{6,20}$/u;
/** An email address as a card prints one: one @, no spaces, a dotted domain. */
const printedEmail = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/iu;

/** One line read off a card: on one line, trimmed, at most 80 characters. */
function cardLine(value: string | undefined) {
  return value
    ?.replaceAll(/[\n\r]/gu, " ")
    .trim()
    .slice(0, 80);
}

/** A label from a photo: its title, letters and figures only, short. */
function photoLabel(read: PhotoRead, fallback: string) {
  const title = (read.title ?? "")
    .replaceAll(/[^\p{L}\p{N}\s'&.-]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 48);
  return title === "" ? fallback : title;
}

/** The card for a photo of this kind, from what was read off it, or undefined for nothing to do. */
export function photoCard(
  input: Parameters<typeof photoCardOf>[0]
): Checklist | undefined {
  return zoned(photoCardOf(input), input.context);
}

function photoCardOf(input: {
  readonly kind: PhotoKind;
  readonly read: PhotoRead;
  readonly context: CardContext;
}): Checklist | undefined {
  const { kind, read, context } = input;
  const from = (what: string) => `${cardCopy.fromPhoto}: ${what}`;
  if (kind === "document_or_form" || kind === "product") return undefined;
  if (kind === "chat_screenshot") {
    const drafts = (read.drafts ?? [])
      .filter((draft) => draft.text.trim() !== "" && draft.label.trim() !== "")
      .slice(0, 3);
    if (drafts.length === 0) return undefined;
    return {
      tag: context.tag,
      kind: "card",
      heading: "Three ways to reply. Tap one to send it from your WhatsApp:",
      notes: drafts.map(
        (draft) =>
          `${draft.label.trim().slice(0, 24)}: "${draft.text.trim().slice(0, 300)}"`
      ),
      rows: drafts.map((draft) =>
        rowOf({
          kind: "draft",
          label: draft.label.trim().slice(0, 24),
          words: draft.text.trim().slice(0, 1000),
        })
      ),
    };
  }
  const date = photoDate(read);
  const amount = photoAmount(read, context.currency);
  if (kind === "bill_or_payment") {
    const label = photoLabel(read, cardCopy.kinds.bill_or_payment);
    const title = headingOf(label, amount, date, "due");
    const upi =
      read.upi !== undefined && isPayeeAddress(read.upi) ? read.upi : undefined;
    const actions = [
      payAction(amount, upi, "photo", context),
      date === undefined ? undefined : remindAction(title, date, context),
      date === undefined ? undefined : calendarAction(title, date, context),
    ].filter(defined);
    if (actions.length === 0 && amount === undefined) return undefined;
    return {
      tag: context.tag,
      kind: "card",
      heading: title,
      notes: [
        from(
          [
            amount === undefined ? undefined : money(amount),
            upi === undefined ? undefined : `UPI ID ${upi}`,
          ]
            .filter(defined)
            .join(", ") || label
        ),
      ],
      rows: actions.map(rowOf),
    };
  }
  if (kind === "event_poster_or_ticket") {
    if (date === undefined) return undefined;
    const label = photoLabel(read, cardCopy.kinds.event_poster_or_ticket);
    const title = headingOf(label, undefined, date, "on");
    const actions = [
      calendarAction(title, date, context),
      remindAction(title, date, context),
      {
        kind: "words" as const,
        label: cardCopy.findTickets,
        words: `Find tickets for ${label} on ${dayLabel(date)}.`,
      },
    ].filter(defined);
    return {
      tag: context.tag,
      kind: "card",
      heading: title,
      notes: [from(title)],
      rows: actions.map(rowOf),
    };
  }
  if (kind === "business_card") {
    const name = photoLabel({ title: read.name }, cardCopy.kinds.business_card);
    const detail = [read.company, read.phone, read.email]
      .map(cardLine)
      .filter((value): value is string => value !== undefined && value !== "");
    // The button's words go as if they had typed them, and what a photo says is not theirs: only
    // a phone that is a phone and an email that is an email, never the company line, which the
    // notes still show (cold audit 274). The name has been through `photoLabel` already.
    const phone = cardLine(read.phone);
    const email = cardLine(read.email);
    const said = [
      phone !== undefined && printedPhone.test(phone) ? phone : undefined,
      email !== undefined && printedEmail.test(email) ? email : undefined,
    ].filter((value): value is string => value !== undefined);
    return {
      tag: context.tag,
      kind: "card",
      heading: name,
      notes: detail.length === 0 ? [] : [from(detail.join(", "))],
      rows: [
        rowOf({
          kind: "words",
          label: cardCopy.remember,
          words: `Remember ${name} from the business card I sent${said.length === 0 ? "" : ` (${said.join(", ")})`}.`,
        }),
        rowOf({
          kind: "words",
          label: cardCopy.introEmail,
          words: `Draft an intro email to ${name} from the business card I sent.`,
        }),
      ],
    };
  }
  // A medicine: a reminder in their words, never a dose (bet C2's rule).
  const medicine = photoLabel(
    { title: read.medicine ?? read.title },
    "your medicine"
  );
  return {
    tag: context.tag,
    kind: "card",
    heading: medicine,
    notes: [],
    rows: [
      rowOf({
        kind: "words",
        label: cardCopy.medicine,
        words: `Set me a daily reminder to take ${medicine}. Ask me what times, and give no advice about the dose.`,
      }),
    ],
  };
}

/** The words a share card shows, a founder can read and edit. */
const shareCopy = {
  watchPrice: "Watch the price",
  findCheaper: "Find it cheaper",
  saveIt: "Save it",
  bookIt: "Help me book it",
  fromPage: "From the page you shared",
} as const;

/**
 * The card for a link shared with no words (bet 30, S-32): a product gets [Watch the price] and
 * [Find it cheaper], a hotel or a place [Save it] and [Help me book it]; any other page gets none,
 * and a model answers. Its name and price are the page's own markup, a price only where the page's
 * words show it too (CD1); the buttons' words name the link, which is theirs, and nothing on it.
 */
export function shareCard(input: {
  readonly url: string;
  readonly media: PageMedia;
  /** The page's own words, which a price on the card has to be in. */
  readonly pageText: string;
  readonly context: CardContext;
}): Checklist | undefined {
  const { media, context } = input;
  if (media.kind === "page") return undefined;
  const name = photoLabel({ title: media.name }, "");
  if (name === "") return undefined;
  const price =
    media.price !== undefined &&
    priceShownIn(media.price.amount, input.pageText)
      ? mediaPriceText(media.price)
      : undefined;
  const store = media.store?.replaceAll(/\s+/gu, " ").trim().slice(0, 40);
  const heading = [name, price].filter(defined).join(", ");
  const rows: readonly RowAction[] =
    media.kind === "product"
      ? [
          {
            kind: "words",
            label: shareCopy.watchPrice,
            words:
              "Watch the price of the product at the link I just shared, and tell me when it drops.",
          },
          {
            kind: "job",
            label: shareCopy.findCheaper,
            jobKind: "research",
            words: `Find the product at ${input.url} for less at other stores, with a link to each.`,
          },
        ]
      : [
          {
            kind: "words",
            label: shareCopy.saveIt,
            words: "Remember the place at the link I just shared.",
          },
          {
            kind: "words",
            label: shareCopy.bookIt,
            words: "Help me book the place at the link I just shared.",
          },
        ];
  return zoned(
    {
      tag: context.tag,
      kind: "card",
      heading,
      notes:
        store === undefined || store === ""
          ? []
          : [`${shareCopy.fromPage}: ${store}`],
      rows: rows.map(rowOf),
    },
    context
  );
}
