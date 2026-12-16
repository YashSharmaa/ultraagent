/**
 * Their terms, kept in code (ahead-email round 3, decisions AE40 onwards). "Don't mention my phone
 * number, only contact info is email" is kept as a list of kinds of detail, never their values, and
 * every mail or message that goes to someone else for them is read for those kinds before they are
 * asked, and once more as it goes. What is theirs is found two ways: their own value written out
 * (their number however it is spaced or spelled, their date of birth in any usual form, their
 * address line, a card number by its check digit) is positive proof; anything else that only looks
 * like one (a number beside "call me", a date beside "born") is a candidate a typed question then
 * confirms, so a pattern alone never decides (feedback "fail closed, not word lists"). Pure.
 */
import { z } from "zod";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion } from "../ports/llm";
import { scanForCards } from "./card-guard";
import { identifiersIn, isTheirLongNumber, whatTheySaid } from "./saved-text";

/** The kinds of detail a person can keep out. Kinds only: a value is never kept for this. */
export const keepOutCategories = [
  "phone",
  "home_address",
  "alt_email",
  "dob",
  "passport",
  "booking_pin",
  "card",
] as const;
export type KeepOutCategory = (typeof keepOutCategories)[number];

/** Each kind as the card and the model are told it, after "your". */
export const keepOutWords: Readonly<Record<KeepOutCategory, string>> = {
  phone: "phone number",
  home_address: "home address",
  alt_email: "other email address",
  dob: "date of birth",
  passport: "passport number",
  booking_pin: "booking PIN",
  card: "card number",
};

/** What a kind's question asks: is it in what goes out, do they ask to keep it out, or let it go. */
const keepOutAsked = {
  found: { artifact: "question/keep-out.found", prefix: "keeps_out_" },
  keep: { artifact: "question/keep-out.asks-keep", prefix: "asks_keep_out_" },
  lift: { artifact: "question/keep-out.lifts", prefix: "lifts_keep_out_" },
} as const;

/** The artifact each way of asking reads, for a call's cache key (decision PRG70's rule). */
export const keepOutArtifact = {
  found: keepOutAsked.found.artifact,
  keep: keepOutAsked.keep.artifact,
  lift: keepOutAsked.lift.artifact,
} as const;

/**
 * One kind's typed question, worded by the registry's view (decision PRG80), its id the kind's own.
 * The view is read through its type alone, so this pure module takes no value from the registry.
 */
export function keepOutQuestion(
  prompts: RegistryView,
  category: KeepOutCategory,
  asked: keyof typeof keepOutAsked
): DecideQuestion {
  const { artifact, prefix } = keepOutAsked[asked];
  const question = prompts.question(artifact, {
    words: keepOutWords[category],
  });
  return {
    id: `${prefix}${category}`,
    kind: "predicate",
    prompt: question.prompt,
    whenTrue: question.whenTrue,
    whenFalse: question.whenFalse,
  };
}

/**
 * One kept-out kind as stored: when it was set, and whether it stands for good. One that does not
 * stand holds for the errand it was said for, which is `errandDays` from when it was said (AE41).
 */
const keepOutRuleSchema = z.strictObject({
  category: z.enum(keepOutCategories),
  standing: z.boolean(),
  /** Epoch ms. */
  setAt: z.number().int().positive(),
});
export type KeepOutRule = z.infer<typeof keepOutRuleSchema>;
export const keepOutRulesSchema = z
  .array(keepOutRuleSchema)
  .max(keepOutCategories.length);

const dayMs = 24 * 60 * 60_000;

/** The kinds that hold now: a standing one always, an errand's for its days. */
export function activeKeepOut(
  rules: readonly KeepOutRule[],
  now: number,
  errandDays: number
): readonly KeepOutCategory[] {
  return rules
    .filter((rule) => rule.standing || now - rule.setAt < errandDays * dayMs)
    .map((rule) => rule.category);
}

/** When an errand's rule lapses, epoch ms; undefined for one that stands. */
export function keepOutUntil(rule: KeepOutRule, errandDays: number) {
  return rule.standing ? undefined : rule.setAt + errandDays * dayMs;
}

/**
 * The rules once these are added and those lifted. A kind said again is said anew: its time starts
 * again, and it stands if either saying did. Lapsed ones are dropped as it goes.
 */
export function withKeepOut(
  rules: readonly KeepOutRule[],
  change: {
    readonly add: readonly KeepOutCategory[];
    readonly lift: readonly KeepOutCategory[];
    readonly standing: boolean;
    readonly now: number;
    readonly errandDays: number;
  }
): KeepOutRule[] {
  const live = new Set(activeKeepOut(rules, change.now, change.errandDays));
  const kept = rules.filter(
    (rule) =>
      live.has(rule.category) &&
      !change.lift.includes(rule.category) &&
      !change.add.includes(rule.category)
  );
  const added = [...new Set(change.add)]
    .filter((category) => !change.lift.includes(category))
    .map((category) => ({
      category,
      standing:
        change.standing ||
        rules.some(
          (rule) =>
            rule.category === category && rule.standing && live.has(category)
        ),
      setAt: change.now,
    }));
  return [...kept, ...added].toSorted(
    (left, right) =>
      keepOutCategories.indexOf(left.category) -
      keepOutCategories.indexOf(right.category)
  );
}

/** Their own words make a rule stand for good only by saying so: "never", "always", "from now on". */
export function saysStanding(ownWords: string) {
  return /\b(?:never|always|ever|any ?more|from now on|going forward|in future|in the future|every time|for good|at all times)\b/iu.test(
    ownWords
  );
}

// What they said ------------------------------------------------------------------------------------

/** The words that name each kind in their own message. */
const kindWords: readonly (readonly [KeepOutCategory, RegExp])[] = [
  [
    "phone",
    /\b(?:phone|mobile|cell|whats ?app|contact number)\b|(?<!\b(?:passport|card|booking|reference|pin|account|flight|ticket|order) )\bnumber\b/iu,
  ],
  ["home_address", /\b(?:home address|my address|address|where i live)\b/iu],
  [
    "dob",
    /\b(?:date of birth|dob|d\.o\.b|birthday|birth date|birthdate|age)\b/iu,
  ],
  ["passport", /\bpassport\b/iu],
  ["booking_pin", /\b(?:pin|booking code|passcode)\b/iu],
  ["card", /\b(?:card|card number|card details)\b/iu],
  [
    "alt_email",
    /\b(?:other|personal|second|work|backup|alternate|alternative) e-?mail\b/iu,
  ],
];

/** "Don't mention", "leave out", "no", "keep ... out": a kind they want left out, when it follows. */
const leaveOut = () =>
  /\b(?:don'?t|do not|dont|never|please don'?t|no need to|not to|without)\s+(?:\w+\s+){0,3}?(?:mention|share|give|include|put|send|pass on|use|disclose|add|reveal|provide|hand over)\b[^.!?\n]{0,60}|\b(?:leave|keep)\s+(?:out\s+)?my\b[^.!?\n]{0,40}?\bout\b|\b(?:leave|keep) out\b[^.!?\n]{0,40}|\b(?:no|not my|without my|without the)\s+(?:\w+\s+){0,2}?(?:phone|mobile|number|address|date of birth|dob|birthday|passport|pin|card)\b[^.!?\n]{0,20}/giu;
/** "Only contact info is email", "email only": nothing but their email to reach them by. */
const emailOnly =
  /\b(?:only (?:contact(?: info| details| detail)?|way to (?:reach|contact) me) (?:is |by |via |should be )?(?:my )?e-?mail|e-?mail only|only (?:by |via )?e-?mail|contact me (?:only )?by e-?mail(?: only)?|just (?:my )?e-?mail)\b/iu;
/** "You can share my number now": a kind they let go again. */
const letGo = () =>
  /\b(?:you can|ok(?:ay)? to|go ahead and|feel free to|fine to|it'?s fine to|happy for you to)\s+(?:\w+\s+){0,2}?(?:share|give|include|mention|use|send|add)\b[^.!?\n]{0,40}/giu;

function kindsIn(words: string) {
  return kindWords
    .filter(([, pattern]) => pattern.test(words))
    .map(([category]) => category);
}

/**
 * The kinds their own message asks to keep out of what we send, or to let go again: a pre-filter
 * only, which one typed question then confirms (`agent/lib/messaging/keep-out.ts`). "Only contact
 * info is email" is the number and the home address.
 */
export function keepOutSaidIn(ownWords: string) {
  const add = new Set<KeepOutCategory>();
  for (const match of ownWords.matchAll(leaveOut())) {
    for (const category of kindsIn(match[0])) add.add(category);
  }
  if (emailOnly.test(ownWords)) {
    add.add("phone");
    add.add("home_address");
  }
  const lift = new Set<KeepOutCategory>();
  for (const match of ownWords.matchAll(letGo())) {
    for (const category of kindsIn(match[0])) {
      if (!add.has(category)) lift.add(category);
    }
  }
  return {
    add: keepOutCategories.filter((category) => add.has(category)),
    lift: keepOutCategories.filter((category) => lift.has(category)),
  };
}

// What is theirs -----------------------------------------------------------------------------------

/** What is known of the person, to find their own values. Nothing here is ever stored for this. */
export interface OwnDetails {
  readonly phones: readonly string[];
  readonly emails: readonly string[];
  /** The address they are reached at, which is not "another" one. */
  readonly mainEmail?: string | null | undefined;
  readonly firstName?: string | null | undefined;
  readonly lastName?: string | null | undefined;
  /** ISO date. */
  readonly dateOfBirth?: string | null | undefined;
  readonly addressLine1?: string | null | undefined;
  readonly addressLine2?: string | null | undefined;
  readonly city?: string | null | undefined;
  readonly postalCode?: string | null | undefined;
}

/** A kind found in a text: on their own value (`exact`), or only on its look (`pattern`). */
export interface KeepOutCandidate {
  readonly category: KeepOutCategory;
  readonly proof: "exact" | "pattern";
  /** The words around it, for the typed question to read. Never stored. */
  readonly excerpt: string;
}

/** What one mail or message is: its words, its subject and the names of its files. */
export interface OutgoingText {
  readonly subject?: string | undefined;
  readonly body: string;
  readonly attachments?: readonly string[] | undefined;
}

function textOf(outgoing: OutgoingText) {
  return [
    outgoing.subject ?? "",
    outgoing.body,
    ...(outgoing.attachments ?? []),
  ]
    .filter((part) => part.trim() !== "")
    .join("\n");
}

function normalised(text: string) {
  return text
    .toLowerCase()
    .replaceAll(/(\d)(?:st|nd|rd|th)\b/gu, "$1")
    .replaceAll(/[^\p{L}\p{N}@./-]+/gu, " ")
    .replaceAll(/[./-]+(?=\s|$)|(?<=^|\s)[./-]+/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/**
 * Their number, with or without the country code or the trunk 0 a national number starts with:
 * "+61 412 345 678", "0412 345 678" and "412 345 678" are the same number (`isTheirLongNumber`).
 */
function theirNumberIn(longs: readonly string[], phones: readonly string[]) {
  const digits = phones.map((phone) => phone.replaceAll(/\D/gu, ""));
  const theirs = whatTheySaid(
    [...digits, ...digits.map((one) => one.replace(/^0+/u, ""))]
      .filter((one) => one.length >= 7)
      .join(" ; ")
  );
  if (theirs.long.length === 0) return undefined;
  return longs.find(
    (found) =>
      isTheirLongNumber(found, theirs) ||
      (found.startsWith("0") &&
        isTheirLongNumber(found.replace(/^0+/u, ""), theirs))
  );
}

const excerptChars = 120;

function excerptAt(text: string, index: number, length: number) {
  return text
    .slice(
      Math.max(0, index - excerptChars),
      Math.min(text.length, index + length + excerptChars)
    )
    .trim();
}

const monthNames = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
] as const;

/** Every usual way their date of birth is written, normalised as `normalised` leaves a text. */
function writtenDates(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(iso);
  if (!match) return [];
  const [, year = "", month = "", day = ""] = match;
  const monthIndex = Number(month) - 1;
  const name = monthNames[monthIndex];
  if (name === undefined) return [];
  const short = name.slice(0, 3);
  const days = [...new Set([day, String(Number(day))])];
  const months = [...new Set([month, String(Number(month))])];
  const years = [year, year.slice(2)];
  return [
    `${year}-${month}-${day}`,
    `${year}/${month}/${day}`,
    ...days.flatMap((d) =>
      months.flatMap((m) =>
        ["/", "-", "."].flatMap((sep) =>
          years.flatMap((y) => [
            `${d}${sep}${m}${sep}${y}`,
            `${m}${sep}${d}${sep}${y}`,
          ])
        )
      )
    ),
    ...days.flatMap((d) => [
      `${d} ${name} ${year}`,
      `${d} ${short} ${year}`,
      `${name} ${d} ${year}`,
      `${short} ${d} ${year}`,
    ]),
  ];
}

/** A date written in any usual form, for the pattern pre-filter. */
const anyDate = () =>
  /\b(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b/giu;
const birthWords =
  /\b(?:born|birth|birthday|dob|d\.o\.b|date of birth|birthdate)\b/iu;
const phoneWords =
  /\b(?:phone|mobile|mob|cell|call|ring|whats ?app|contact (?:number|no)|tel|telephone|reach me|text me|my number|number is|sms)\b/iu;
/** Their own address being given, not a desk asking for one ("please share your postal address"). */
const addressWords =
  /\b(?:i live at|my (?:home |postal |residential |street )?address is|my address:|i reside at|deliver to me at|send it to me at)\b/iu;
const streetPattern = () =>
  /\b\d{1,5}[a-z]?,?\s+(?:[\p{L}'-]+\s+){0,4}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|court|ct|place|pl|boulevard|blvd|way|terrace|tce|crescent|cres|highway|hwy|nagar|marg|colony|sector|parade|close|grove)\b/giu;
const passportPattern = () =>
  /\bpassport\b[^\n.]{0,40}?\b([a-z]{1,2}\d{6,8}|\d{8,9})\b|\b[a-z]\d{7}\b/giu;
const pinPattern = () =>
  /\b(?:pin|passcode|pass code|security code|access code|booking code|password|otp)\b[^\n.]{0,24}?\b\d{4,8}\b/giu;
const contactEmailWords =
  /\b(?:my (?:other |personal |work |alternate |alternative |second |backup )?e-?mail|reach me at|contact me at|write to me at|email me at|or at)\b/iu;

function hasNear(text: string, index: number, words: RegExp, span = 60) {
  return words.test(text.slice(Math.max(0, index - span), index + span));
}

/**
 * Every kept-out kind this text may hold. Exact first: their own number (by `isTheirLongNumber`),
 * another of their own addresses, their date of birth, their address line, any card number by its
 * check digit. Then the patterns, each only where nothing exact was found for its kind.
 */
export function keepOutCandidates(input: {
  readonly outgoing: OutgoingText;
  readonly categories: readonly KeepOutCategory[];
  readonly own: OwnDetails;
}): readonly KeepOutCandidate[] {
  const { categories, own } = input;
  if (categories.length === 0) return [];
  const text = textOf(input.outgoing);
  const lower = text.toLowerCase();
  const flat = normalised(text);
  const ids = identifiersIn(text);
  const found: KeepOutCandidate[] = [];
  const wants = (category: KeepOutCategory) =>
    categories.includes(category) &&
    !found.some((candidate) => candidate.category === category);
  // Proof needs no reading, so nothing of the text goes with it.
  const exact = (category: KeepOutCategory) => {
    found.push({ category, proof: "exact", excerpt: "" });
  };
  const pattern = (category: KeepOutCategory, at: number, length: number) => {
    found.push({
      category,
      proof: "pattern",
      excerpt: excerptAt(text, Math.max(0, at), length),
    });
  };

  // Their number: positive proof, however it is spaced, prefixed or spelled out.
  if (
    categories.includes("phone") &&
    theirNumberIn(ids.long, own.phones) !== undefined
  ) {
    exact("phone");
  }
  // A card number by its check digit is one whoever it belongs to.
  if (
    categories.includes("card") &&
    scanForCards(text).findings.includes("card_number")
  ) {
    exact("card");
  }
  // Another address of theirs, exactly.
  if (categories.includes("alt_email")) {
    const main = own.mainEmail?.toLowerCase();
    const other = new Set(
      own.emails
        .map((email) => email.toLowerCase())
        .filter((email) => email !== main && !email.endsWith(".invalid"))
    );
    const hit = ids.emails.find((email) => other.has(email));
    if (hit !== undefined) exact("alt_email");
  }
  // Their date of birth, in any usual form.
  if (categories.includes("dob") && own.dateOfBirth) {
    const hit = writtenDates(own.dateOfBirth).find((form) =>
      ` ${flat} `.includes(` ${form} `)
    );
    if (hit !== undefined) exact("dob");
  }
  // Their address line, or their postcode with their city.
  if (categories.includes("home_address")) {
    const line = own.addressLine1 ? normalised(own.addressLine1) : "";
    const postal = own.postalCode ? normalised(own.postalCode) : "";
    const city = own.city ? normalised(own.city) : "";
    if (
      (line.length >= 6 && flat.includes(line)) ||
      (postal.length >= 3 &&
        city !== "" &&
        ` ${flat} `.includes(` ${postal} `) &&
        flat.includes(city))
    ) {
      exact("home_address");
    }
  }

  // The patterns: a candidate only, which the typed question confirms.
  if (wants("phone")) {
    for (const match of text.matchAll(/\+?\d(?:[\s()./-]{0,3}\d){6,14}/gu)) {
      const digits = match[0].replaceAll(/\D/gu, "");
      if (digits.length < 8 || digits.length > 15) continue;
      if (hasNear(text, match.index, phoneWords)) {
        pattern("phone", match.index, match[0].length);
        break;
      }
    }
  }
  if (wants("dob")) {
    for (const match of text.matchAll(anyDate())) {
      if (hasNear(text, match.index, birthWords)) {
        pattern("dob", match.index, match[0].length);
        break;
      }
    }
  }
  if (wants("home_address")) {
    const said = addressWords.exec(text);
    const street = streetPattern().exec(text);
    const at = said?.index ?? street?.index;
    if (at !== undefined) pattern("home_address", at, 40);
  }
  if (wants("passport")) {
    const match = passportPattern().exec(text);
    if (match) pattern("passport", match.index, match[0].length);
  }
  if (wants("booking_pin")) {
    const match = pinPattern().exec(text);
    if (match) pattern("booking_pin", match.index, match[0].length);
  }
  if (wants("alt_email")) {
    const main = own.mainEmail?.toLowerCase();
    const hit = ids.emails.find(
      (email) =>
        email !== main &&
        hasNear(lower, lower.indexOf(email), contactEmailWords)
    );
    if (hit !== undefined) {
      pattern("alt_email", lower.indexOf(hit), hit.length);
    }
  }
  return found;
}

/** The kinds found on positive proof alone: what the last fence holds a send to. */
export function provenKeptOut(input: {
  readonly outgoing: OutgoingText;
  readonly categories: readonly KeepOutCategory[];
  readonly own: OwnDetails;
}): readonly KeepOutCategory[] {
  return keepOutCandidates(input)
    .filter((candidate) => candidate.proof === "exact")
    .map((candidate) => candidate.category);
}

// What the card says ---------------------------------------------------------------------------

/** What of theirs a message carries, as "About you" lists it. */
const sharedDetails = ["name", "email", "phone", "address", "dob"] as const;
export type SharedDetail = (typeof sharedDetails)[number];

const sharedWords: Readonly<Record<SharedDetail, string>> = {
  name: "name",
  email: "email",
  phone: "phone number",
  address: "address",
  dob: "date of birth",
};

/**
 * What of theirs this carries, read by code: their name where it says it (or the line that says
 * whose assistant wrote it names them), their email where it goes from their own mailbox or says
 * it, and their number, address and date of birth on positive proof only.
 */
export function detailsShared(input: {
  readonly outgoing: OutgoingText;
  readonly own: OwnDetails;
  /** It goes from their own mailbox, so their address is on it. */
  readonly fromTheirAddress: boolean;
  /** The line that says whose assistant wrote it, or its signature, names them. */
  readonly namesThem: boolean;
}): readonly SharedDetail[] {
  const { own } = input;
  const text = textOf(input.outgoing);
  const flat = ` ${normalised(text)} `;
  const named = [own.firstName ?? "", own.lastName ?? ""].some(
    (name) => name.trim().length >= 2 && flat.includes(` ${normalised(name)} `)
  );
  const ids = identifiersIn(text);
  const ownEmails = new Set(own.emails.map((email) => email.toLowerCase()));
  const proven = provenKeptOut({
    outgoing: input.outgoing,
    categories: ["phone", "home_address", "dob"],
    own,
  });
  const holds: Readonly<Record<SharedDetail, boolean>> = {
    name: input.namesThem || named,
    email:
      input.fromTheirAddress ||
      ids.emails.some((email) => ownEmails.has(email)),
    phone: proven.includes("phone"),
    address: proven.includes("home_address"),
    dob: proven.includes("dob"),
  };
  return sharedDetails.filter((detail) => holds[detail]);
}

/** "a, b and c". */
function listed(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/** The card's words for it, from config (`copy.thirdPartyAsk`). */
export interface AboutYouCopy {
  readonly aboutYou: string;
  readonly aboutYouNothing: string;
  readonly keptOut: string;
  readonly includesKept: string;
}

/**
 * The one line every card to someone else carries (AE43): what of theirs it holds, and which of
 * the kinds they ruled out it does not, read from the whole message, not only what the card shows.
 * "About you: your name and email. Not your phone number (you asked)." Where a kept-out kind is in
 * it after all, it says so plainly instead of saying it is not.
 */
export function aboutYouLine(input: {
  readonly shared: readonly SharedDetail[];
  /** The kinds they ruled out that hold now. */
  readonly kept: readonly KeepOutCategory[];
  /** Of those, the ones this message holds. */
  readonly found: readonly KeepOutCategory[];
  readonly copy: AboutYouCopy;
}) {
  const { copy } = input;
  const shared = input.shared.map((detail) => sharedWords[detail]);
  const first =
    shared.length === 0
      ? copy.aboutYouNothing
      : copy.aboutYou.replaceAll("{{shared}}", `your ${listed(shared)}`);
  const absent = input.kept
    .filter((category) => !input.found.includes(category))
    .map((category) => keepOutWords[category]);
  const present = input.found.map((category) => keepOutWords[category]);
  return [
    first,
    ...(absent.length > 0
      ? [copy.keptOut.replaceAll("{{kept}}", `your ${listed(absent)}`)]
      : []),
    ...(present.length > 0
      ? [copy.includesKept.replaceAll("{{kept}}", `your ${listed(present)}`)]
      : []),
  ].join(" ");
}

/** What the model is told when a draft holds a kind they ruled out. A tool result, never theirs. */
export function redraftReason(found: readonly KeepOutCategory[]) {
  const words = listed(found.map((category) => keepOutWords[category]));
  return `Not sent and not shown to them: this holds their ${words}, which they asked to keep out of anything sent for them. Write it again without it. If the other side needs it (a form or a desk that insists), do not put it in: tell them plainly that it is asked for and ask whether to include it this once.`;
}

/** What the model is told when the last fence stops a send. A tool result, never theirs. */
export function fenceReason(found: readonly KeepOutCategory[]) {
  const words = listed(found.map((category) => keepOutWords[category]));
  return `Nothing was sent: this holds their ${words}, which they asked to keep out, and the question they said yes to did not say so. Tell them plainly, and ask again only if they want it included.`;
}

/** Why a chain's mail was not put to them: said plainly, in a clause after "because". */
export function keptOutWhy(found: readonly KeepOutCategory[]) {
  const words = listed(found.map((category) => keepOutWords[category]));
  return `the email holds your ${words}, which you asked to keep out, so it isn't ready to send. Say what to change, or tell me to include it this once.`;
}
