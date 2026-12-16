/**
 * Their own records as rows our code counts over (decision OWN2): every message, meeting, contact
 * and deal a read handed back, kept to who, when and which way, so "who have I gone quiet with" is
 * worked out by code over all of them rather than read off one search's top results by a model.
 *
 * A row holds no words anyone wrote about anything: no subject, no preview, no description, no
 * place (a meeting keeps only whether a place or a video link was given, OWN59). Which way a message went is taken from the folder it was read from or Gmail's own SENT
 * label, never from its words. Names are the one thing of other people's a row keeps, as the
 * mailbox shows them, for the screen to read before anyone sees them (`agent/tools/tally.ts`).
 * Pure.
 */
import type { CalendarEvent } from "../ports/calendar";
import type { CrmDeal } from "../ports/crm";
import type { MailMessageSummary } from "../ports/mail";

/** One message: who it went between, when, which way, and whether it went to a list. */
export interface MailRow {
  readonly id: string;
  readonly threadId: string;
  readonly at: number;
  readonly direction: "sent" | "received";
  /** The other side's addresses, lower case: To and Cc of what they sent, From of what came in. */
  readonly counterparts: readonly string[];
  /** The address it came from, lower case: theirs on sent mail. */
  readonly from: string | undefined;
  /** Each counterpart's name as the mailbox shows it, where it shows one. Other people's words. */
  readonly names: Readonly<Record<string, string>>;
  /** It went to a list or a newsletter, by its headers or Gmail's own category labels. */
  readonly listed: boolean;
  /**
   * A program wrote it, by what its own headers show (`automatedMail`, QCN2): a program's mark on
   * it or a sender's address shaped as a machine's. It answers nothing in its thread.
   */
  readonly automated: boolean;
  /**
   * It came in addressed to more than `manyRecipients` at once (QCN2): written to many, not to them
   * alone, so it is no sign a person wrote to them. A person wrote it all the same, so a reply to
   * all still answers the thread it is in (qcn-check).
   */
  readonly broadcast: boolean;
  /**
   * Its subject as the mailbox shows it, with any Re: or Fwd: before it taken off (QCN4): other
   * people's words, read by the content screen before anyone sees them. Undefined where none.
   */
  readonly subject?: string | undefined;
  /** A delivery failure that came in, and the addresses it names, lower case (OWN80). */
  readonly bounced?: readonly string[] | undefined;
  /**
   * A delivery failure's own proof it is about their mail (sb-fix-1, F15): the Message-IDs it
   * answers, and the addresses it went to.
   */
  readonly bounceRefersTo?: readonly string[] | undefined;
  readonly bounceTo?: readonly string[] | undefined;
  /** A sent message's own Message-ID, for a delivery failure to name. */
  readonly messageId?: string | undefined;
}

/**
 * A meeting's form, read by its shape alone (OWN59): a video link on it, a place given and no link,
 * or neither. No word of the place is kept.
 */
type MeetingMode = "video" | "place" | "none";

/** One meeting on their calendar, by who was asked, when, for how long and in what form. */
export interface MeetingRow {
  readonly id: string;
  readonly at: number;
  readonly attendees: readonly string[];
  readonly cancelled: boolean;
  readonly declined: boolean;
  readonly allDay: boolean;
  readonly recurring: boolean;
  /** From its start to its end, whole minutes; undefined where either cannot be read. */
  readonly minutes: number | undefined;
  readonly mode: MeetingMode;
}

/** One contact they keep: names, addresses and organisation, as their contacts hold them. */
export interface ContactRow {
  readonly id: string;
  readonly names: readonly string[];
  readonly emails: readonly string[];
  readonly organization: string | undefined;
}

/** One deal in their CRM, by its stage, money and dates. */
export interface DealRow {
  readonly id: string;
  readonly name: string;
  readonly stage: string | undefined;
  readonly amount: string | undefined;
  readonly open: boolean;
  readonly closeDate: string | undefined;
  readonly lastActivityAt: number | undefined;
  readonly owner: string | undefined;
}

/** Gmail's own labels for mail sent to many at once. */
const listedLabels: ReadonlySet<string> = new Set([
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
]);

/** An address as plain mail writes one. */
const plainAddress =
  /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/u;

/**
 * Every mailbox an address header names, lower case, each with its name where the header gives
 * one: "Neha Rao <neha@acme.example>, ops@acme.example". A name with a comma in it, written without
 * quotes as some mail apps do, stays with the address after it. Anything that is no address is
 * left out, never guessed into one.
 */
function mailboxesIn(
  header: string | undefined
): readonly { readonly address: string; readonly name: string | undefined }[] {
  if (header === undefined || header.trim() === "") return [];
  const found: { address: string; name: string | undefined }[] = [];
  const pattern = /<(?<angled>[^<>\s]+)>|(?<bare>[^\s<>",;]+@[^\s<>",;]+)/gu;
  // What stands between one address and the next, before angle brackets, is the next one's name.
  let after = 0;
  for (const match of header.matchAll(pattern)) {
    const groups = match.groups ?? {};
    const angled = groups.angled !== undefined;
    const address = (groups.angled ?? groups.bare ?? "").toLowerCase();
    const before = header.slice(after, match.index);
    after = match.index + match[0].length;
    if (!plainAddress.test(address)) continue;
    const name = angled
      ? before
          .replace(/^[\s,;]+/u, "")
          .replaceAll('"', "")
          .replaceAll(/\s+/gu, " ")
          .trim()
      : "";
    found.push({
      address,
      name: name === "" || name.includes("@") ? undefined : name,
    });
  }
  return found;
}

/**
 * The words of a sender's address that only a machine's carries (QCN2): its local part, or a label
 * of its domain before the organisation's own, is one of these, whole or joined by `.`, `-`, `_`
 * or `+`. A role address a person answers (support, info, hello, team, sales) is none of them.
 */
const machineWords: ReadonlySet<string> = new Set([
  "noreply",
  "no-reply",
  "no_reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "notification",
  "notifications",
  "notify",
  "alert",
  "alerts",
  "mailer-daemon",
  "mailerdaemon",
  "postmaster",
  "bounce",
  "bounces",
  "automated",
  "newsletter",
  "newsletters",
  "digest",
  "mailer",
]);

/** The most addresses a message to them may go to and still be one written to them (QCN2). */
export const manyRecipients = 10;

/** Whether an address is shaped as a machine's by its own words (`machineWords`). */
export function machineAddress(address: string | undefined) {
  if (address === undefined) return false;
  const [local = "", domain = ""] = address.toLowerCase().split("@");
  const labels = domain.split(".").slice(0, -2);
  // A number after the word is the same word: noreply7, alerts2.
  const word = (text: string) => machineWords.has(text.replace(/\d+$/u, ""));
  // A dot in the address's own part joins a person's names (alert.ravi), so it is read whole with
  // its dots taken out (no.reply), and split only at `+`, `-` and `_` (qcn-check).
  const own = (part: string) => word(part.replaceAll(".", ""));
  return (
    own(local) ||
    local.split(/[+_-]/u).some(own) ||
    labels.some(
      (label) => word(label) || label.split(/[+_-]/u).some((one) => word(one))
    )
  );
}

/**
 * Whether a program wrote a message (QCN2), by its own headers alone and never by its words: its
 * own mark (`MailMessageSummary.automated`: Auto-Submitted, Precedence) or a sender's address shaped
 * as a machine's. One to more than `manyRecipients` is `broadcast`, apart. List mail and Gmail's
 * bulk tabs are `listed` already, and are left out apart.
 */
function automatedMail(message: MailMessageSummary, from: string | undefined) {
  return message.automated === true || machineAddress(from);
}

/** A subject as a line may say it: one line, Re: and Fwd: taken off, none where empty. */
function subjectOf(subject: string | undefined) {
  if (subject === undefined) return undefined;
  let plain = subject.replaceAll(/[\r\n\t]+/gu, " ").trim();
  for (let at = 0; at < 4; at += 1) {
    const next = plain.replace(
      /^(?:re|fwd?|aw|wg|sv|vs)\s*(?:\[\d+\])?\s*:\s*/iu,
      ""
    );
    if (next === plain) break;
    plain = next;
  }
  return plain === "" ? undefined : plain;
}

/** The domain an address is at, lower case. */
export function domainOfAddress(address: string) {
  return (address.split("@")[1] ?? "").toLowerCase().trim();
}

/** A date a mailbox wrote, as epoch ms, or undefined where it cannot be read. */
function timeOf(written: string | undefined) {
  if (written === undefined) return undefined;
  const at = Date.parse(written);
  return Number.isNaN(at) ? undefined : at;
}

/**
 * A message as a row, by the folder it was read from: `sent` or `inbox` say which way it went, and
 * a read of the whole mailbox (`all`) goes by Gmail's own SENT label. Undefined where it says no
 * date that can be read: a message nobody can place in a window is never counted in one.
 */
export function mailRowOf(
  message: MailMessageSummary,
  folder: "sent" | "inbox" | "all"
): MailRow | undefined {
  const at = timeOf(message.date) ?? message.receivedAt;
  if (at === undefined) return undefined;
  const direction =
    folder === "sent" || (folder === "all" && message.labels.includes("SENT"))
      ? "sent"
      : "received";
  const from = mailboxesIn(message.from)[0];
  const other =
    direction === "sent"
      ? [...mailboxesIn(message.to), ...mailboxesIn(message.cc)]
      : from === undefined
        ? []
        : [from];
  const recipients = new Set(
    [...mailboxesIn(message.to), ...mailboxesIn(message.cc)].map(
      ({ address }) => address
    )
  ).size;
  const names: Record<string, string> = {};
  for (const { address, name } of other) {
    if (name !== undefined && names[address] === undefined) {
      names[address] = name;
    }
  }
  return {
    id: message.id,
    threadId: message.threadId,
    at,
    direction,
    counterparts: [...new Set(other.map(({ address }) => address))],
    from: from?.address,
    names,
    listed:
      message.listed === true ||
      message.labels.some((label) => listedLabels.has(label)),
    // Only mail that came in: what they sent is theirs, however many it went to.
    automated:
      direction === "received" && automatedMail(message, from?.address),
    broadcast: direction === "received" && recipients > manyRecipients,
    subject: subjectOf(message.subject),
    bounced:
      direction === "received"
        ? message.bounced?.map((address) => address.toLowerCase())
        : undefined,
    bounceRefersTo:
      direction === "received" && message.bounced !== undefined
        ? message.bounceRefersTo
        : undefined,
    bounceTo:
      direction === "received" && message.bounced !== undefined
        ? mailboxesIn(message.to).map(({ address }) => address)
        : undefined,
    messageId: direction === "sent" ? message.messageId : undefined,
  };
}

/**
 * An event as a row: its start, how long it ran and its form (OWN59), who took part, and whether
 * it was held, declined or all day. Its
 * organiser is one who took part: Outlook lists them apart from those it asked, so a meeting a
 * customer set up with only the person invited is still a meeting with that customer, as the
 * pre-call note reads it (`core/proactive/precall.ts`).
 */
export function meetingRowOf(event: CalendarEvent): MeetingRow | undefined {
  const allDay = !event.start.includes("T");
  const at = timeOf(allDay ? `${event.start}T00:00:00Z` : event.start);
  if (at === undefined) return undefined;
  const ends = allDay ? undefined : timeOf(event.end);
  const minutes =
    ends === undefined || ends <= at
      ? undefined
      : Math.round((ends - at) / 60_000);
  return {
    minutes,
    mode:
      event.videoLink !== undefined && event.videoLink.trim() !== ""
        ? "video"
        : event.location !== undefined && event.location.trim() !== ""
          ? "place"
          : "none",
    id: event.id,
    at,
    attendees: [
      ...new Set(
        [
          ...event.attendees,
          ...(event.organizer === undefined ? [] : [event.organizer]),
        ]
          .map((attendee) => attendee.trim().toLowerCase())
          .filter((attendee) => plainAddress.test(attendee))
      ),
    ],
    cancelled: event.status === "cancelled",
    declined: event.selfResponse === "declined",
    allDay,
    recurring: event.recurring === true,
  };
}

/** A contact as a row: its names, its addresses in lower case, and its organisation. */
export function contactRowOf(
  contact: {
    readonly id?: string | undefined;
    readonly name: string | undefined;
    readonly emails: readonly string[];
    readonly organization?: string | undefined;
  },
  place: number
): ContactRow {
  return {
    id: contact.id ?? `c${String(place)}`,
    names: contact.name === undefined ? [] : [contact.name],
    emails: [
      ...new Set(
        contact.emails
          .map((email) => email.trim().toLowerCase())
          .filter((email) => plainAddress.test(email))
      ),
    ],
    organization: contact.organization,
  };
}

/** A deal as a row: its name, stage, money and dates, as its CRM keeps them. */
export function dealRowOf(deal: CrmDeal): DealRow {
  return {
    id: deal.id,
    name: deal.name,
    stage: deal.stage,
    amount:
      deal.amount === undefined
        ? undefined
        : `${deal.amount.currency ?? ""} ${String(deal.amount.amount)}`.trim(),
    open: deal.open,
    closeDate: deal.closeDate,
    lastActivityAt: timeOf(deal.lastActivityAt),
    owner: deal.owner,
  };
}
