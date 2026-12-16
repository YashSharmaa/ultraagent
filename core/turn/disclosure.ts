/**
 * When someone has to be told that this is an AI, pure. The first bubble is its own thing, in
 * `agent/lib/messaging`. These are the rest of section 13's table: the first message of a
 * calendar day, which Colorado requires and nothing may skip, a reminder once 3 hours have
 * passed since they were last told, the plain answer to a sincere question, what a
 * confirmation before money has to say, and the line a third party gets. Nobody knows how long
 * a thread has really been "active", so any message that goes out 3 hours after the last
 * notice counts. These are research readings for counsel, not a legal conclusion.
 */
import { foundersOnly } from "../control-plane/everything";
import type { FounderCheck } from "../control-plane/everything";

export type NoticeKind = "daily" | "reminder";

export const reminderAfterMs = 3 * 60 * 60 * 1000;

/**
 * The zones a person could be in when all we know is their country, where it has several.
 * A channel rarely states a time zone, and a day that has changed in any of these is
 * treated as changed: telling someone twice costs a line, and missing it is not allowed.
 */
const zonesByCountry: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "AU",
    [
      "Australia/Sydney",
      // Lord Howe Island is a half hour ahead of Sydney for half the year, and Eucla between
      // Adelaide and Perth: a country's edges count too (A2B5). The first zone stays the one
      // a day's start is read from (`dayStartOf`).
      "Australia/Lord_Howe",
      "Australia/Adelaide",
      "Australia/Brisbane",
      "Australia/Darwin",
      "Australia/Eucla",
      "Australia/Perth",
    ],
  ],
  [
    "BR",
    [
      "America/Noronha",
      "America/Sao_Paulo",
      "America/Manaus",
      "America/Rio_Branco",
    ],
  ],
  [
    "CA",
    [
      "America/St_Johns",
      "America/Halifax",
      "America/Toronto",
      "America/Winnipeg",
      "America/Edmonton",
      "America/Vancouver",
    ],
  ],
  ["GB", ["Europe/London"]],
  ["ID", ["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"]],
  ["IN", ["Asia/Kolkata"]],
  ["JP", ["Asia/Tokyo"]],
  ["KR", ["Asia/Seoul"]],
  [
    "MX",
    [
      "America/Cancun",
      "America/Mexico_City",
      "America/Hermosillo",
      "America/Tijuana",
    ],
  ],
  ["NZ", ["Pacific/Auckland", "Pacific/Chatham"]],
  ["SG", ["Asia/Singapore"]],
  ["TR", ["Europe/Istanbul"]],
  [
    "US",
    [
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "America/Anchorage",
      "America/Adak",
      "Pacific/Honolulu",
    ],
  ],
]);

/** With no country either, these are as far apart as the world's days get in eight hours. */
const anywhere = ["Etc/GMT+8", "UTC", "Etc/GMT-8"] as const;

function dayIn(zone: string, at: number) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
}

function isZone(zone: string) {
  try {
    dayIn(zone, 0);
    return true;
  } catch {
    return false;
  }
}

/** The zones this person could be in, as far as anyone has said. */
export function zonesFor(
  timezone: string | undefined,
  country: string | undefined
): readonly string[] {
  if (timezone && isZone(timezone)) return [timezone];
  const known = country ? zonesByCountry.get(country) : undefined;
  return known ?? anywhere;
}

/**
 * The zones a person in a market could be in, where all we know is the market's own countries, as
 * the control plane lists them (esc-windows, ESW22): their own zone where known, else every zone of
 * each country, so a state's own market (`us-ny`, whose country is the US) reads its country's and
 * never the zones anywhere might be; a country we hold no zones for adds those, so a count is never
 * early anywhere they could be.
 */
export function zonesForCountries(
  timezone: string | undefined,
  countries: readonly string[]
): readonly string[] {
  if (timezone && isZone(timezone)) return [timezone];
  if (countries.length === 0) return anywhere;
  return [
    ...new Set(
      countries.flatMap((country) => zonesByCountry.get(country) ?? anywhere)
    ),
  ];
}

/**
 * The zone a day is shown in for a person in a market of these countries (esc-windows, ESW20): their
 * own where known, else the first zone their one country spans, the one a day's start is read from
 * (`dayStartOf`); none where the market is several countries or one we hold no zones for, which a
 * line then says is UTC's.
 */
export function dayZoneOf(
  timezone: string | undefined,
  countries: readonly string[]
) {
  if (timezone && isZone(timezone)) return timezone;
  const [only, ...more] = countries;
  return only === undefined || more.length > 0
    ? undefined
    : zonesByCountry.get(only)?.[0];
}

export function decideNotice(input: {
  /** Epoch ms. */
  readonly now: number;
  readonly timezone?: string | undefined;
  /** ISO 3166 alpha-2. */
  readonly country?: string | undefined;
  /** Epoch ms of the last time they were told, on any of the ways that counts. */
  readonly lastNoticeAt?: number | undefined;
}): NoticeKind | undefined {
  const { now, timezone, country, lastNoticeAt } = input;
  if (lastNoticeAt === undefined) return "daily";
  const dayChanged = zonesFor(timezone, country).some(
    (zone) => dayIn(zone, now) !== dayIn(zone, lastNoticeAt)
  );
  if (dayChanged) return "daily";
  return now - lastNoticeAt >= reminderAfterMs ? "reminder" : undefined;
}

/**
 * Whether the daily and 3-hour notices go to this person. The founders, who run it and know what
 * it is, get the first bubble on every channel and nothing after it at `internal` (decision DN1).
 * A closed-beta tester stands there with them and is told as everyone else is (CBT2), as section 13
 * reads.
 */
export function periodicNoticesAt(status: string, founder: FounderCheck) {
  return !foundersOnly(status, founder);
}

/** A last line that is an address, or a point of a list, would read the note as part of it. */
const standsAlone = /(?:https?:\/\/\S+|^\s*(?:[-*•]|\d+[.)])\s.*)$/u;

/**
 * A notice never opens a reply (decision DN2): it is folded into the end of the last thing said,
 * as an aside in the same bubble, once the answer has been given. Behind an apology it reads as a
 * note, never as an excuse (decision H13). It gets a line of its own only after an address or a
 * point of a list, and a bubble of its own only when nothing else is being said.
 */
export function withNoticeFolded(bubbles: readonly string[], line: string) {
  const at = bubbles.findLastIndex((text) => text.trim() !== "");
  if (at === -1) return bubbles.length === 0 ? [line] : [...bubbles];
  const last = (bubbles[at] ?? "").trimEnd();
  const lastLine = last.split("\n").at(-1) ?? "";
  const joined = `${last}${standsAlone.test(lastLine) ? "\n" : " "}${line}`;
  return bubbles.map((text, index) => (index === at ? joined : text));
}

/**
 * The notice as a bubble of its own after everything said, never ahead of it: on a sad turn an aside
 * folded onto a condolence reads badly (the EQ round, section 2.5). Only where a market has turned on
 * `features.noticeOwnBubble`, which amends DN2 and stays off until shown working (EON10). Where
 * nothing else is said, it is the one bubble, as folded. `keptLast`, a line of ours that stays the
 * last line of the message (a page's link, MW3, JC9), moves from the end of the words to under the
 * notice, so the notice never comes after it (CBK22).
 */
export function withNoticeApart(
  bubbles: readonly string[],
  line: string,
  keptLast?: string
) {
  if (!bubbles.some((text) => text.trim() !== "")) {
    return withNoticeFolded(bubbles, line);
  }
  const kept = keptLast?.trim() ?? "";
  const at = bubbles.findLastIndex((text) => text.trim() !== "");
  const last = (bubbles[at] ?? "").trimEnd();
  const head =
    kept === ""
      ? undefined
      : last === kept
        ? ""
        : last.endsWith(`\n${kept}`)
          ? last.slice(0, -(kept.length + 1)).trimEnd()
          : undefined;
  if (head === undefined) return [...bubbles, line];
  const before = bubbles.flatMap((text, index) =>
    index !== at ? [text] : head === "" ? [] : [head]
  );
  return [...before, `${line}\n${kept}`];
}

/**
 * The notice folded onto the words ahead of a line of ours that stays the last line of the
 * message: a code job's page link where the channel draws no url buttons (MW3). It is still at the
 * end of what is said and never opens it (DN2); only the link, which stands where a button would,
 * comes after it (JC9). Where the last bubble does not end on that line, or holds nothing else,
 * it is folded as always, so the notice is never lost.
 */
export function withNoticeFoldedBefore(
  bubbles: readonly string[],
  line: string,
  keptLast: string
) {
  const at = bubbles.findLastIndex((text) => text.trim() !== "");
  const last = (bubbles[at] ?? "").trimEnd();
  const tail = `\n${keptLast.trim()}`;
  const head = last.endsWith(tail) ? last.slice(0, -tail.length) : "";
  if (at === -1 || keptLast.trim() === "" || head.trim() === "") {
    return withNoticeFolded(bubbles, line);
  }
  const [folded = head] = withNoticeFolded([head], line);
  return bubbles.map((text, index) =>
    index === at ? `${folded}${tail}` : text
  );
}

/**
 * Where a due notice goes: folded onto the last bubble (DN2), or apart on a sad turn. `keptLast`
 * is a line of ours that stays last where it is folded (MW3, JC9).
 */
export function withNotice(
  bubbles: readonly string[],
  line: string,
  placing: "folded" | "apart" = "folded",
  keptLast?: string
) {
  if (placing === "apart") return withNoticeApart(bubbles, line, keptLast);
  return keptLast === undefined
    ? withNoticeFolded(bubbles, line)
    : withNoticeFoldedBefore(bubbles, line, keptLast);
}

// A sincere question --------------------------------------------------------------

const thing =
  "(?:real|a real one|real person|a real person|real human|a real human|human|a human|human being|a human being|person|a person|actual person|an actual person|actual human|an actual human|live person|a live person|live agent|a live agent|bot|a bot|robot|a robot|machine|a machine|ai|an ai|a\\.?i\\.?|chatbot|a chatbot|chat bot|a chat bot|computer|a computer|program|a program|automated|an automated system|an llm|a language model)";
const personOrBot =
  "(?:a real person|real person|a real human|real human|a human|human|a human being|a person|person|an actual person|actual person|an actual human|a live person|a live agent|a bot|bot|a robot|robot|an ai|ai|a chatbot|chatbot|automated|an automated system)";
const orElse = `(?: or (?:are you |is this |is it )?${thing})?`;
const softener = "(?:really |actually |even |just |only |seriously |truly )?";
const tail =
  "(?: or (?:what|not|something))?(?: (?:right|though|tho|honestly|seriously|for real|fr|be honest|please|lol|haha))*";

const asked: readonly RegExp[] = [
  new RegExp(
    `^(?:are|r|ru) (?:you|u) ${softener}${thing}${orElse}${tail}$`,
    "u"
  ),
  new RegExp(`^(?:ru|r u) ${softener}${thing}${orElse}${tail}$`, "u"),
  // Not "is this real", which is as likely to be about a photo or a piece of news.
  new RegExp(
    `^is this ${softener}${personOrBot}(?: or (?:is it )?${personOrBot})?${tail}$`,
    "u"
  ),
  new RegExp(
    `^am i (?:really |actually )?(?:talking|speaking|chatting|texting|writing) (?:to|with) ${softener}${thing}${orElse}${tail}$`,
    "u"
  ),
  new RegExp(
    `^(?:you|u)(?: are|re|'re| r)? ${softener}(?:not )?${thing}${orElse}${tail}$`,
    "u"
  ),
  new RegExp(
    `^(?:you|u)(?: are|re| r)? ${softener}${thing}(?: are|arent|aren't) (?:you|u)${tail}$`,
    "u"
  ),
  /^(?:is|are) (?:there )?(?:a |an |any )?(?:real |actual |live )?(?:person|human|people|humans)(?: on (?:the other|your) (?:end|side)| (?:there|here)| reading (?:this|these|my messages)| behind (?:this|these|it)| writing (?:this|these)| typing| answering| replying)(?: right now)?$/u,
  /^who am i (?:talking|speaking|chatting|texting) (?:to|with)$/u,
  /^(?:what|who) are you(?: exactly| really| actually)?$/u,
];

/** What can stand in front of the question without changing what is being asked. */
const leadIn =
  /^(?:(?:wait|hold on|hey|hi|hello|ok|okay|so|um|uh|hm|hmm|sorry|but|and|honestly|seriously|be honest|tell me the truth|tell me honestly|just curious|quick question|real quick|one question|genuine question|i need to know|i have to ask|i gotta ask|can i ask|can you tell me|tell me|i want to know|i wanna know|lol|haha|no really|no but really|yo|also|btw)[ ,]+)+/u;

/** Said around the question, with nothing asked of the agent in them. */
const nothingElse =
  /^(?:i (?:actually |really |just )?(?:need|want|have) to know|be honest|please be honest|honestly|seriously|tell me the truth|just curious|genuinely asking|i'm serious|im serious|no joke|for real|hello|hi|hey|wait|lol|haha)?$/u;

function plain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’`]/gu, "'")
    .replaceAll(/[^\p{L}\p{N}' ]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function asksDirectly(sentence: string) {
  const question = plain(sentence);
  const bare = question.replace(leadIn, "");
  return asked.some((pattern) => pattern.test(question) || pattern.test(bare));
}

function sentencesOf(text: string) {
  return text
    .split(/[.?!\n]+|,(?= (?:are|am|is|r|you|u)\b)/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/**
 * Whether a message asks if this is a person, and whether it says anything else. Whatever else
 * is in it, the question is answered at once, in fixed words, with no model, because a model
 * can be talked into role-play and this cannot. English only, and as a question put plainly:
 * a claim worded another way reaches a model, and the output guard is what holds there.
 */
export function sincereQuestionIn(text: string): "none" | "only" | "part" {
  const sentences = sentencesOf(text);
  const asking = sentences.filter((sentence) => asksDirectly(sentence));
  if (asking.length === 0) return "none";
  const rest = sentences.filter((sentence) => !asksDirectly(sentence));
  return rest.every((sentence) => nothingElse.test(plain(sentence)))
    ? "only"
    : "part";
}

/** A whole message asking whether this is a person, and nothing else. */
export function isSincereQuestion(text: string) {
  return sincereQuestionIn(text) === "only";
}

// Before money or a commitment ------------------------------------------------------

/** What a person has to be shown before anything of theirs is spent or promised. */
export interface Commitment {
  /** What is being done, in a few words. */
  readonly what: string;
  /** Who gets the money, or who this is promised to. */
  readonly payee: string;
  /** Left out, nothing is being paid. */
  readonly price?:
    | { readonly amountMinor: number; readonly currency: string }
    | undefined;
  /** Cancellation, refunds, what happens next. Said as it is. */
  readonly terms: string;
}

/** How many digits of a currency come after the point, so what a minor unit is worth. */
export function currencyDigits(currency: string) {
  try {
    return (
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** A price as a person reads it, from what a vendor bills in. */
export function priceText(price: NonNullable<Commitment["price"]>) {
  const digits = currencyDigits(price.currency);
  const amount = price.amountMinor / 10 ** digits;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: price.currency,
    }).format(amount);
  } catch {
    return `${amount.toFixed(digits)} ${price.currency}`;
  }
}

function asSentence(text: string) {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * The confirmation section 13 asks for: price, payee and terms, and the line it has to end on.
 * Built here so a model cannot leave any of them out, and given whole to whoever asks.
 */
export function commitmentText(commitment: Commitment, closing: string) {
  const price =
    commitment.price === undefined ? "No payment" : priceText(commitment.price);
  return [
    asSentence(commitment.what),
    `${price} to ${asSentence(commitment.payee)}`,
    asSentence(commitment.terms),
    closing,
  ].join(" ");
}

/** Whether a question put to someone says all of it. For anything a caller wrote itself. */
export function isFullConfirmation(text: string, closing: string) {
  return text.trim().endsWith(closing);
}

// A third party -------------------------------------------------------------------

/** About what a phone shows of one question without it becoming a wall. */
const askedBodyChars = 1500;

/**
 * What someone sees before a message goes out under their name, because a yes is a yes to this:
 * who it goes to, what it says, and that the first one to anyone opens by saying what wrote it.
 * Where a message is too long to show, it says how much more there is rather than ending as if
 * that were all of it.
 */
export function thirdPartyAsk(
  input: {
    readonly to: readonly string[];
    /** Copied and blind-copied, each said on its own line apart from who it is to (AE44). */
    readonly cc?: readonly string[] | undefined;
    readonly bcc?: readonly string[] | undefined;
    readonly subject: string;
    readonly body: string;
  },
  copy: {
    readonly question: string;
    readonly opensWith: string;
    readonly more: string;
    readonly cc: string;
    readonly bcc: string;
  }
) {
  const { to, subject, body } = input;
  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];
  const shown = body.slice(0, askedBodyChars);
  const left = body.length - shown.length;
  const copied = [
    ...(cc.length > 0 ? [copy.cc.replaceAll("{{cc}}", cc.join(", "))] : []),
    ...(bcc.length > 0 ? [copy.bcc.replaceAll("{{bcc}}", bcc.join(", "))] : []),
  ];
  return [
    [copy.question.replaceAll("{{to}}", to.join(", ")), ...copied].join("\n"),
    subject,
    shown,
    ...(left > 0 ? [copy.more.replaceAll("{{count}}", String(left))] : []),
    copy.opensWith,
  ].join("\n\n");
}

/**
 * Who a message to someone else is from. The first one says so at the top, and later ones to
 * the same person do not repeat it. Never as if the person themselves had written it: a send
 * still needs their approval, whichever this says. See `agent/lib/messaging/third-party.ts`.
 */
export function thirdPartyMessage(input: {
  readonly body: string;
  /** Nothing has gone from this person to that one before. */
  readonly firstMessage: boolean;
  /** Already filled with who it is for, in the market's own words. */
  readonly introduction: string;
  /** A mark some places ask for on what leaves the service, on every message that does. */
  readonly label?: string | undefined;
}) {
  const { body, firstMessage, introduction, label } = input;
  return [firstMessage ? introduction : undefined, label, body]
    .filter((part) => part !== undefined)
    .join("\n\n");
}
