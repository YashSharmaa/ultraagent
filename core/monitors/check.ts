/**
 * What one check of a monitor found, in code and with no model: whether a price crossed the line,
 * whether the person they named wrote back, whether an event moved, whether a page changed. What
 * a page, a mail or an invite says is other people's words, and nothing here takes an instruction,
 * a recipient, an amount or an address from it: a judge reads numbers, ids, times and digests, and
 * the few words that reach an alert (a product's name, a subject line, a changed line) are cleaned
 * of links, addresses and long numbers first (`shownWords`). Decisions MN1, MN5 and MN7.
 */
import { currencyDigits } from "../turn/disclosure";
import type { ChaseHit } from "./chase";
import type { FareHit } from "./fare";
import type { MailMessageSummary, MailReplyHeaders } from "../ports/mail";
import type { ErrandReplyKind, MonitorState, MonitorTarget } from "./model";
import type { Pulled } from "./pull";
import type { SlotHit } from "./slot";

/** Something worth telling them, with what its sentence needs. */
export type MonitorHit =
  | {
      readonly kind: "price";
      readonly how: "under" | "drop" | "restock";
      readonly name: string | undefined;
      readonly nowMinor: number;
      readonly wasMinor: number;
      readonly belowMinor?: number | undefined;
      readonly currency: string | undefined;
    }
  | {
      readonly kind: "reply";
      /** Who sent it, as an alert names them; empty where a subject watch's mail names nobody. */
      readonly from: string;
      readonly subject: string | undefined;
      readonly count: number;
      /** On an errand watch (ae-r1): what the reply is, and the typed fields its line is made of. */
      readonly errand?: ErrandHit | undefined;
      /** On a subject watch (R7-12): the words it watched for, as they named them. */
      readonly words?: string | undefined;
      /** The mail it reads its fields out of (R7-13), by its ids alone, where it pulls any. */
      readonly message?:
        | { readonly id: string; readonly threadId: string }
        | undefined;
      /** What it read out of that mail (R7-13): each value word for word from it, or none. */
      readonly pulled?: readonly Pulled[] | undefined;
    }
  | {
      readonly kind: "calendar";
      readonly how: "moved" | "place" | "gone";
      readonly summary: string;
      readonly wasStart: string;
      readonly nowStart?: string | undefined;
      readonly location?: string | undefined;
    }
  | {
      readonly kind: "page";
      readonly how: "appears" | "disappears" | "changed";
      readonly phrase?: string | undefined;
      readonly line?: string | undefined;
      /** A changed line's words before and now, paired in page order, once it held (XH4). */
      readonly before?: string | undefined;
      readonly after?: string | undefined;
      /** How many more lines changed with it. */
      readonly more?: number | undefined;
    }
  | {
      /** A filed trip changed, or a filed bill is due (decision AM14). */
      readonly kind: "filed";
      /**
       * A trip changed; a bill is due; a flight is tomorrow; an order arrives today (WT8); a trip's
       * last day to cancel free is near (F08).
       */
      readonly how: "changed" | "due" | "check_in" | "arrives" | "cancel_by";
      /** The filed item as the person knows it: its title, and its reference. */
      readonly item: string;
      readonly changes?: readonly FiledChange[] | undefined;
      readonly amount?: string | undefined;
      /** A bill's due date, or a trip's last day to cancel free, as an ISO date. */
      readonly due?: string | undefined;
    }
  /** A fare under their line, or down 5% (WT2); a time open on a booking page (WT3). */
  | FareHit
  | SlotHit
  /** A chaser whose time came with no reply (WT5). */
  | ChaseHit
  /** A place reminder whose move came, or the time standing in for one (wave 8, 8B; AT9). */
  | { readonly kind: "place"; readonly how: "arrive" | "leave" | "fallback" };

/**
 * An errand reply's line, in typed fields only (ae-r1, AE6; core-build, AE125): one line per told
 * reply, its words made from the reading the log keeps.
 */
export interface ErrandHit {
  readonly how: ErrandReplyKind;
  /** Their reference, letters and digits, checked in code. */
  readonly ref?: string | undefined;
  /** What they promised an answer by, epoch ms. */
  readonly dueAt?: number | undefined;
  /** At most 120 characters of what an answer said, cleaned (`shownWords`), read when placed. */
  readonly gist?: string | undefined;
  /** When the mailbox received it, epoch ms, for the latency count. */
  readonly receivedAt?: number | undefined;
  /**
   * From a sender on the thread who is none of the parties (ae-fix, AE81): told, it stops no
   * party's chaser, moves no chase and takes no party's acknowledgement line.
   */
  readonly someoneElse?: boolean | undefined;
  /**
   * A mail claiming to be a party with none of the proof that places a reply (er-r4, EC3): the
   * registrable domain it really came from. Never theirs; its line says so and relays nothing.
   */
  readonly claimed?: { readonly domain: string } | undefined;
  /** What the notify gate kept quiet since the last message, said as one more line (EC2). */
  readonly rider?: string | undefined;
}

/** One fact of a filed trip that a later mail under its reference says differently. */
export interface FiledChange {
  readonly field: "date" | "endDate" | "from" | "to";
  readonly was?: string | undefined;
  readonly now?: string | undefined;
}

/**
 * How a mail was placed as the reply a watch waits for, and what that did, as codes only
 * (`monitor.reply_match`; ON-RECOGNITION, decisions FC8 and B2X5): in its own thread, from the
 * address the mail went to, or on the sender's words alone; and a chaser closed, a reply watch's
 * hit, or a chaser kept to fire as planned because words alone do not close it.
 */
interface ReplyMatch {
  /** `subject`: a subject watch's words, with no sender named (R7-12). */
  readonly kind: "thread" | "address" | "words" | "subject";
  readonly outcome: "closed" | "hit" | "kept";
}

export type MonitorJudgement =
  /** Nothing to say. The state to keep for next time. */
  | {
      readonly outcome: "quiet";
      readonly state: MonitorState;
      readonly replyMatch?: ReplyMatch | undefined;
    }
  | {
      readonly outcome: "hit";
      readonly state: MonitorState;
      readonly hit: MonitorHit;
      readonly replyMatch?: ReplyMatch | undefined;
    }
  /** What it watches could not be read this time. Counted, and nothing else changes. */
  | { readonly outcome: "unreadable"; readonly reason: string }
  /**
   * What it watched is over (the meeting has happened, they replied to a chaser), so it ends
   * quietly, keeping what its own record says about why where there is something to keep.
   */
  | {
      readonly outcome: "ended";
      readonly state?: MonitorState | undefined;
      readonly replyMatch?: ReplyMatch | undefined;
    };

// Words from outside ---------------------------------------------------------------

// Made per call: a shared /g pattern keeps its place between callers.
const links = () => /\b(?:https?:\/\/|www\.)\S+/giu;
const emails = () => /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
/** Seven digits or more, with the spaces and dashes a phone number is written with. */
const longNumbers = () => /\+?\d[\d\s().-]{5,}\d/gu;
const controls = () => /[\p{Cc}\p{Cf}]/gu;

/**
 * Words a site or a sender wrote, made fit to be quoted to the person: no link, no address, no
 * long number, no control characters, one line, and short. A planted "call +1 800 ..." or "pay at
 * evil.example" in a product name or subject never reaches them as if we had said it.
 */
export function shownWords(text: string | undefined, max = 120) {
  if (text === undefined) return undefined;
  const cleaned = text
    .normalize("NFKC")
    .replaceAll(controls(), " ")
    .replaceAll(links(), " ")
    .replaceAll(emails(), " ")
    .replaceAll(longNumbers(), " ")
    .replaceAll(/["“”]/gu, "'")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (cleaned.length < 2) return undefined;
  return cleaned.length > max
    ? `${cleaned.slice(0, max - 1).trimEnd()}…`
    : cleaned;
}

// Prices ---------------------------------------------------------------------------

/** What a page's own markup said about the thing it is for (`core/ports/page-media.ts`). */
export interface PriceSeen {
  readonly complete: boolean;
  /** Major units, as the page wrote it. */
  readonly amount?: number | undefined;
  readonly currency?: string | undefined;
  readonly inStock?: boolean | undefined;
  readonly name?: string | undefined;
}

function toMinor(amount: number, currency: string | undefined) {
  return Math.round(amount * 10 ** currencyDigits(currency ?? "USD"));
}

export function judgePrice(input: {
  readonly target: Extract<MonitorTarget, { kind: "price" }>;
  readonly state: MonitorState;
  readonly seen: PriceSeen;
}): MonitorJudgement {
  const { target, state, seen } = input;
  if (!seen.complete) return { outcome: "unreadable", reason: "incomplete" };
  if (seen.amount === undefined || !Number.isFinite(seen.amount)) {
    return { outcome: "unreadable", reason: "no_price" };
  }
  const currency = seen.currency?.toUpperCase();
  const expected = target.currency ?? state.price?.currency;
  // A site that switched to another currency is not a drop, whatever its number did.
  if (
    expected !== undefined &&
    currency !== undefined &&
    currency !== expected
  ) {
    return { outcome: "unreadable", reason: "currency_changed" };
  }
  const nowMinor = toMinor(seen.amount, currency ?? expected);
  const before = state.price;
  const name = shownWords(seen.name) ?? before?.name;
  const next: MonitorState = {
    ...state,
    price: {
      firstMinor: before?.firstMinor ?? nowMinor,
      lastMinor: nowMinor,
      currency: currency ?? expected,
      inStock: seen.inStock ?? before?.inStock,
      name,
    },
  };
  // The first look sets where it starts from. What it is now they heard when they set it up.
  if (!before) return { outcome: "quiet", state: next };
  const shared = {
    kind: "price" as const,
    name,
    nowMinor,
    wasMinor: before.lastMinor,
    currency: currency ?? expected,
  };
  if (target.restock && before.inStock === false && seen.inStock === true) {
    return {
      outcome: "hit",
      state: next,
      hit: { ...shared, how: "restock" },
    };
  }
  if (target.belowMinor !== undefined) {
    // It crossed the line since the last look. One already under it said so when it was set.
    return nowMinor < target.belowMinor && before.lastMinor >= target.belowMinor
      ? {
          outcome: "hit",
          state: next,
          hit: { ...shared, how: "under", belowMinor: target.belowMinor },
        }
      : { outcome: "quiet", state: next };
  }
  return !target.restock && nowMinor < before.lastMinor
    ? { outcome: "hit", state: next, hit: { ...shared, how: "drop" } }
    : { outcome: "quiet", state: next };
}

// Replies --------------------------------------------------------------------------

export interface MailSeen {
  readonly id: string;
  readonly threadId: string;
  readonly from: string | undefined;
  readonly subject: string | undefined;
  readonly date: string | undefined;
  /** What the port already returns (ae-r1, AE2): an errand's typed question reads it. */
  readonly snippet?: string | undefined;
  readonly messageId?: string | undefined;
  readonly to?: string | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly replyHeaders?: MailReplyHeaders | undefined;
  readonly receivedAt?: number | undefined;
  /** The change counter that added it, where one history read served everyone (round 7, R7-2). */
  readonly addedIn?: string | undefined;
}

/** A message as a mailbox read hands it over, as a watch reads it: its headers, never a body. */
export function mailSeenOf(message: MailMessageSummary): MailSeen {
  return {
    id: message.id,
    threadId: message.threadId,
    from: message.from,
    to: message.to,
    subject: message.subject,
    date: message.date,
    snippet: message.snippet,
    messageId: message.messageId,
    labels: message.labels,
    replyHeaders: message.replyHeaders,
    receivedAt: message.receivedAt,
    addedIn: message.addedIn,
  };
}

/** The other way, for a reader that takes a mailbox's own summaries (help's bill finder). */
export function summaryOfSeen(message: MailSeen): MailMessageSummary {
  return {
    id: message.id,
    threadId: message.threadId,
    from: message.from,
    to: message.to,
    subject: message.subject,
    date: message.date,
    messageId: message.messageId,
    snippet: message.snippet ?? "",
    labels: message.labels ?? [],
    replyHeaders: message.replyHeaders,
    receivedAt: message.receivedAt,
    addedIn: message.addedIn,
  };
}

const fold = (text: string) =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();

/** The name in a From header, or its address where it has none. */
export function senderName(from: string) {
  const named = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/u.exec(from)?.[1];
  return named?.trim();
}

const wordsOf = (text: string) =>
  text.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");

/** The one address in a header or a name they gave, lower case, if it holds one. */
function addressOfHeader(text: string) {
  const angled = /<([^<>\s]+@[^<>\s]+)>/u.exec(text)?.[1];
  const bare = /[^\s<>",;]+@[^\s<>",;]+/u.exec(text)?.[0];
  return (angled ?? bare)?.toLowerCase();
}

/**
 * The words that name a header's sender: its display name's and its address's own first part's,
 * and never its domain's. "Om" is not in every `.com` address, and "Ann" is not "Joanna".
 */
function senderWords(from: string) {
  const folded = fold(from);
  const address = addressOfHeader(folded);
  const display = senderName(folded) ?? (address === undefined ? folded : "");
  const local = address?.split("@")[0] ?? "";
  return new Set([...wordsOf(display), ...wordsOf(local)]);
}

/**
 * Whether a From header is the person they named (ON-RECOGNITION, decision FC8): an address they
 * named is that address, whole; a name is every one of its words, whole, among the words that name
 * the sender. Not a substring of the whole header: over 531 made-up pairs that read 68 strangers as
 * the person (12.8%), against 3 real namesakes this way (0.6%).
 */
export function fromMatches(from: string | undefined, named: string) {
  if (!from) return false;
  const wanted = fold(named).trim();
  const address = addressOfHeader(wanted);
  if (address !== undefined) return addressOfHeader(fold(from)) === address;
  const words = wordsOf(wanted);
  if (words.length === 0) return false;
  const held = senderWords(from);
  return words.every((word) => held.has(word));
}

/**
 * Whether a mail's subject holds the words they named (the subject watch, R7-12): each a whole word,
 * in their order and side by side, folded as `fromMatches` folds a name, so case and accents aside.
 * "Apex Printers" is in "Re: Apex Printers - quote 12", and not in "Apex Printing" or
 * "ApexPrinters"; words only in a mail's body are never read here.
 */
export function subjectMatches(subject: string | undefined, named: string) {
  if (!subject) return false;
  const wanted = wordsOf(fold(named));
  if (wanted.length === 0) return false;
  const words = wordsOf(fold(subject));
  for (let at = 0; at + wanted.length <= words.length; at += 1) {
    if (wanted.every((word, index) => words[at + index] === word)) return true;
  }
  return false;
}

/** A mailbox's labels for mail of their own: what they sent, a draft, a chat. */
const ownLabels: ReadonlySet<string> = new Set(["SENT", "DRAFT", "CHAT"]);

/**
 * Whether a mail came in to them (R7-12): anything but mail of their own that never reached their
 * inbox. A mail they sent themselves counts, since it lands in their inbox, and one they sent to
 * someone else does not. A mailbox that labels nothing so (Outlook's) counts every one, as before.
 */
export function cameIn(message: Pick<MailSeen, "labels">) {
  const labels = message.labels ?? [];
  return (
    labels.includes("INBOX") || !labels.some((label) => ownLabels.has(label))
  );
}

/**
 * Who is watched for, and the search a mailbox is asked: their name or address, the words a subject
 * holds (R7-12), and the time. The judge reads every mail it finds again, so the search only has to
 * find no less than the watch would take.
 */
export function replyQuery(input: {
  readonly from?: string | undefined;
  readonly subject?: string | undefined;
  readonly since: number;
}) {
  const parts: string[] = [];
  if (input.from !== undefined) {
    const from = input.from
      .replaceAll(/[^\p{L}\p{M}\p{N}@._+' -]/gu, "")
      .trim();
    parts.push(
      `from:${from.includes(" ") ? `"${from.replaceAll('"', "")}"` : from}`
    );
  }
  // Its words with their marks, as the mail writes them (a Devanagari vowel sign is no break).
  const words = (input.subject ?? "")
    .normalize("NFKC")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "");
  if (words.length > 0) parts.push(`subject:"${words.join(" ")}"`);
  parts.push(`after:${String(Math.floor(input.since / 1000))}`);
  return parts.join(" ");
}

/** Mail seen this far back of `since` still counts, for a clock that is a little out. */
const mailSlackMs = 2 * 60_000;

/** When a mail came, epoch ms, or NaN where it does not say. */
const cameAt = (message: MailSeen) =>
  message.receivedAt ??
  (message.date === undefined ? Number.NaN : Date.parse(message.date));

/** The newest of the mail: what a subject watch's alert names and reads its fields out of. */
function newestOf(mail: readonly MailSeen[]) {
  return mail.reduce<MailSeen | undefined>((newest, message) => {
    if (newest === undefined) return message;
    const at = cameAt(message);
    const newestAt = cameAt(newest);
    return Number.isFinite(at) && !(newestAt >= at) ? message : newest;
  }, undefined);
}

export function judgeReply(input: {
  readonly target: Extract<MonitorTarget, { kind: "reply" }>;
  readonly state: MonitorState;
  readonly mail: readonly MailSeen[];
  readonly now: number;
}): MonitorJudgement {
  const { target, mail } = input;
  const since = input.state.reply?.since ?? input.now;
  const seen = input.state.reply?.seen ?? [];
  const fresh = mail.filter((message) => {
    if (seen.includes(message.id)) return false;
    // Their own mail that never came in to them is neither a reply nor a new email (R7-12).
    if (!cameIn(message)) return false;
    if (target.from !== undefined && !fromMatches(message.from, target.from)) {
      return false;
    }
    // A subject watch reads the subject alone, never the body (R7-12).
    if (
      target.subject !== undefined &&
      !subjectMatches(message.subject, target.subject)
    ) {
      return false;
    }
    if (target.threadId !== undefined && message.threadId !== target.threadId) {
      return false;
    }
    const at =
      message.date === undefined ? Number.NaN : Date.parse(message.date);
    return Number.isNaN(at) || at >= since - mailSlackMs;
  });
  const state: MonitorState = {
    ...input.state,
    reply: {
      since,
      seen: [...fresh.map((message) => message.id), ...seen].slice(0, 50),
    },
  };
  // A subject watch names the newest, and so does one that reads things out of it (R7-13).
  const first =
    target.subject === undefined && target.pull === undefined
      ? fresh[0]
      : newestOf(fresh);
  if (!first) return { outcome: "quiet", state };
  const named = shownWords(
    first.from === undefined ? undefined : senderName(first.from),
    60
  );
  const from =
    named ??
    (target.from === undefined
      ? ""
      : (shownWords(target.from, 60) ?? target.from));
  return {
    outcome: "hit",
    state,
    hit: {
      kind: "reply",
      from,
      subject: shownWords(first.subject, 100),
      count: fresh.length,
      words:
        target.subject === undefined
          ? undefined
          : (shownWords(target.subject, 80) ?? target.subject),
      // The one mail its fields are read out of, by its ids alone (R7-13).
      message:
        target.pull === undefined
          ? undefined
          : { id: first.id, threadId: first.threadId },
    },
    replyMatch: {
      kind:
        target.threadId !== undefined
          ? "thread"
          : target.from === undefined
            ? "subject"
            : addressOfHeader(fold(target.from)) === undefined
              ? "words"
              : "address",
      outcome: "hit",
    },
  };
}

// Calendar -------------------------------------------------------------------------

export interface EventSeen {
  readonly id: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly location: string | undefined;
  readonly status: string | undefined;
}

/** The same moment however it is written, and a date for an all-day event as it is. */
function sameTime(left: string, right: string) {
  const a = Date.parse(left);
  const b = Date.parse(right);
  return Number.isNaN(a) || Number.isNaN(b) ? left === right : a === b;
}

/** A meeting this long over is done, and its monitor ends without a word. */
const overAfterMs = 60 * 60_000;

/** What a calendar monitor starts from: the event as it is when they set it up. */
export function calendarBaseline(
  event: EventSeen
): NonNullable<MonitorState["calendar"]> {
  return {
    summary: shownWords(event.summary, 200) ?? "Your event",
    start: event.start,
    end: event.end,
    location: shownWords(event.location, 300),
  };
}

export function judgeCalendar(input: {
  readonly target: Extract<MonitorTarget, { kind: "calendar" }>;
  readonly state: MonitorState;
  /** Every event the read could see, or the one asked for. */
  readonly events: readonly EventSeen[];
  readonly now: number;
}): MonitorJudgement {
  const before = input.state.calendar;
  const event = input.events.find((each) => each.id === input.target.eventId);
  if (!before) {
    return event
      ? {
          outcome: "quiet",
          state: { ...input.state, calendar: calendarBaseline(event) },
        }
      : { outcome: "unreadable", reason: "no_event" };
  }
  const endedAt = Date.parse(before.end);
  const over = !Number.isNaN(endedAt) && input.now - endedAt > overAfterMs;
  if (!event || event.status === "cancelled") {
    return over
      ? { outcome: "ended" }
      : {
          outcome: "hit",
          state: input.state,
          hit: {
            kind: "calendar",
            how: "gone",
            summary: before.summary,
            wasStart: before.start,
          },
        };
  }
  const state: MonitorState = {
    ...input.state,
    calendar: {
      ...calendarBaseline(event),
      // The name they knew it by, whatever the organiser renamed it to.
      summary: before.summary,
    },
  };
  if (!sameTime(event.start, before.start)) {
    return {
      outcome: "hit",
      state,
      hit: {
        kind: "calendar",
        how: "moved",
        summary: before.summary,
        wasStart: before.start,
        nowStart: event.start,
      },
    };
  }
  if (over) return { outcome: "ended" };
  const location = shownWords(event.location, 300);
  if (location !== undefined && location !== before.location) {
    return {
      outcome: "hit",
      state,
      hit: {
        kind: "calendar",
        how: "place",
        summary: before.summary,
        wasStart: before.start,
        location,
      },
    };
  }
  return { outcome: "quiet", state };
}

// Pages ----------------------------------------------------------------------------

/** Words on a page that change on every load and mean nothing: clocks, dates, "5 minutes ago". */
const noise = () => [
  /\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?z?\b/giu,
  /\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:[ap]\.?m\.?)?/giu,
  /\b\d+\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\s+ago\b/giu,
  /\b(?:just now|today|yesterday)\b/giu,
];

function normalLine(line: string) {
  let out = fold(line);
  for (const pattern of noise()) out = out.replaceAll(pattern, " ");
  return out.replaceAll(/\s+/gu, " ").trim();
}

/** FNV-1a, 32 bits: a digest that says whether a line is the same, and nothing of what it said. */
function lineHash(line: string) {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < line.length; index += 1) {
    hash ^= line.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return hash | 0;
}

/** A page's lines as digests, each once, in page order, and only lines with words in them. */
export function pageLines(text: string) {
  const seen = new Set<number>();
  const kept: { readonly hash: number; readonly raw: string }[] = [];
  for (const raw of text.split(/\n+/u)) {
    const line = normalLine(raw);
    if (line.length < 3) continue;
    const hash = lineHash(line);
    if (seen.has(hash)) continue;
    seen.add(hash);
    kept.push({ hash, raw });
    if (kept.length >= 800) break;
  }
  return kept;
}

function phraseOn(text: string, phrase: string) {
  return normalLine(text).includes(normalLine(phrase));
}

/** A page's settled lines and their words, as a watch keeps them. */
function settle(hashes: readonly number[], said: readonly string[]) {
  return { lines: [...hashes], said: [...said] };
}

export function judgePage(input: {
  readonly target: Extract<MonitorTarget, { kind: "page" }>;
  readonly state: MonitorState;
  readonly page: {
    readonly complete: boolean;
    readonly text: string;
    readonly title?: string | undefined;
  };
}): MonitorJudgement {
  const { target, page } = input;
  if (!page.complete || page.text.trim() === "") {
    return { outcome: "unreadable", reason: "incomplete" };
  }
  const lines = pageLines(page.text);
  const before = input.state.page;
  const title = shownWords(page.title, 120) ?? before?.title;
  if (target.watchFor !== undefined) {
    const present = phraseOn(page.text, target.watchFor);
    const state: MonitorState = {
      ...input.state,
      page: { lines: [], present, title },
    };
    if (before?.present === undefined) return { outcome: "quiet", state };
    const appeared = !before.present && present;
    const disappeared = before.present && !present;
    const phrase = shownWords(target.watchFor, 80);
    if (appeared && (target.when === "appears" || target.when === "changes")) {
      return {
        outcome: "hit",
        state,
        hit: { kind: "page", how: "appears", phrase },
      };
    }
    if (
      disappeared &&
      (target.when === "disappears" || target.when === "changes")
    ) {
      return {
        outcome: "hit",
        state,
        hit: { kind: "page", how: "disappears", phrase },
      };
    }
    return { outcome: "quiet", state };
  }
  // A change counts once it holds on two looks running (XH4): a line seen on one look only (a
  // rotating quote, a banner that comes and goes, a clock) never settles and never alerts, and a
  // settled line that is gone on one look only has not gone.
  const now = lines.map((line) => line.hash);
  const wordsNow = new Map(
    lines.map((line) => [line.hash, shownWords(line.raw, 140)] as const)
  );
  // The first look: what it says now, settled only once a second look agrees.
  if (!before || (before.lines.length === 0 && before.last === undefined)) {
    return {
      outcome: "quiet",
      state: {
        ...input.state,
        page: { lines: [], said: [], last: now, title },
      },
    };
  }
  // A watch from before two looks counted: its lines were the last look, and it settles on them.
  const last = before.last ?? before.lines;
  const seenLast = new Set(last);
  if (before.lines.length === 0) {
    const stable = lines.filter((line) => seenLast.has(line.hash));
    return {
      outcome: "quiet",
      state: {
        ...input.state,
        page: {
          ...settle(
            stable.map((line) => line.hash),
            stable.map((line) => wordsNow.get(line.hash) ?? "")
          ),
          last: now,
          title,
        },
      },
    };
  }
  const settled = before.lines;
  const said = before.said ?? [];
  const settledSet = new Set(settled);
  const nowSet = new Set(now);
  const added = lines.filter(
    (line) => seenLast.has(line.hash) && !settledSet.has(line.hash)
  );
  const goneAt = settled.flatMap((hash, at) =>
    !nowSet.has(hash) && !seenLast.has(hash) ? [at] : []
  );
  if (added.length === 0 && goneAt.length === 0) {
    return {
      outcome: "quiet",
      state: {
        ...input.state,
        page: { lines: [...settled], said: [...said], last: now, title },
      },
    };
  }
  const gone = new Set(goneAt);
  const kept = settled.flatMap((hash, at) =>
    gone.has(at) ? [] : [{ hash, words: said[at] ?? "" }]
  );
  const next = [
    ...kept,
    ...added.map((line) => ({
      hash: line.hash,
      words: wordsNow.get(line.hash) ?? "",
    })),
  ].slice(0, 800);
  const firstGone = goneAt[0];
  const beforeWords =
    firstGone === undefined ? undefined : shownWords(said[firstGone], 140);
  const afterWords = wordsNow.get(added[0]?.hash ?? Number.NaN);
  return {
    outcome: "hit",
    state: {
      ...input.state,
      page: {
        ...settle(
          next.map((line) => line.hash),
          next.map((line) => line.words)
        ),
        last: now,
        title,
      },
    },
    hit: {
      kind: "page",
      how: "changed",
      line: afterWords,
      before: beforeWords,
      after: afterWords,
      more: Math.max(0, Math.max(added.length, goneAt.length) - 1),
    },
  };
}
