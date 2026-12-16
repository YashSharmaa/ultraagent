/**
 * Feedback from the chat (the founder's ask of 2026-11-26, decisions FBK1 to FBK18): what a draft
 * may say before anyone sees it, in code. A draft describes what our product did, for our
 * developers, and nothing that points at a person: a name, a number, an email, an address, a link,
 * an account or card number, a date of birth or words quoted from their own mail, files or messages
 * is put back as its kind ("[a name]"). This is the first of two checks (FBK4): patterns only
 * pre-filter, and the decision layer's own reading (`question/feedback-personal`) must positively
 * find nothing before a draft is offered or stored. Pure.
 */
import { z } from "zod";

/** What a note is about, chosen from the turn, never from free text (FBK7). */
export const feedbackAreas = [
  "calendar",
  "email",
  "browsing",
  "bookings",
  "memory",
  "other",
] as const;
export type FeedbackArea = (typeof feedbackAreas)[number];
export const feedbackAreaSchema = z.enum(feedbackAreas);

/** The kinds a detail is put back as, each in its own words. */
const kinds = {
  email: "[an email]",
  link: "[a link]",
  handle: "[a handle]",
  phone: "[a phone number]",
  card: "[a card number]",
  account: "[an account number]",
  number: "[a number]",
  date: "[a date]",
  address: "[an address]",
  name: "[a name]",
  quoted: "[their words]",
} as const;
type FeedbackDetailKind = keyof typeof kinds;

/** Every kind's own words, so a scrubbed draft scrubs to itself (it is idempotent). */
const placeholder = /\[(?:an?|their) [a-z ]{3,20}\]/u;

function luhn(digits: string) {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let value = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
  }
  return sum % 10 === 0;
}

/** A run of digits a person could be found by: a phone, a card, an account, an order. */
function numberKind(run: string): FeedbackDetailKind {
  const digits = run.replaceAll(/\D/gu, "");
  if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) {
    return "card";
  }
  if (
    run.trimStart().startsWith("+") ||
    /\(\d{2,5}\)/u.test(run) ||
    (digits.length >= 10 && digits.length <= 13)
  ) {
    return "phone";
  }
  return "number";
}

const months =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** The street words an address ends in, in the markets we serve, as a pre-filter only. */
const streetWords =
  "street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|court|ct|place|pl|terrace|tce|close|crescent|cres|parade|pde|highway|hwy|marg|nagar|colony|sector";

/** Who a person is to them, before their name: "my wife Priya", "my boss Tom". */
const relations =
  "wife|husband|partner|boyfriend|girlfriend|fianc[eé]e?|mom|mum|mother|dad|father|son|daughter|sister|brother|aunt|uncle|cousin|friend|boss|manager|colleague|coworker|client|customer|landlord|doctor|dentist|lawyer|accountant|assistant|neighbou?r|kid|child|baby|grandma|grandpa|grandmother|grandfather";

/** A name as it is written, one or two words, without a possessive "'s" after it. */
const nameWord = "\\p{Lu}\\p{L}*(?:-\\p{L}+|'(?!s\\b)\\p{L}+)*";
const fullName = `${nameWord}(?:\\s+${nameWord})?`;

/**
 * Each rule in the order it runs: what holds the most first, so an email is not read as a link
 * and a date is not read as a number.
 */
const rules: readonly {
  readonly pattern: RegExp;
  /** Undefined keeps the match as it was written. */
  readonly kind: (match: string) => FeedbackDetailKind | undefined;
}[] = [
  // Their own words, quoted: four words or more inside double or curly quotes.
  {
    pattern: /["“„«](?:[^"“”„«»\n]*?\s){3,}[^"“”„«»\n]*?["”»]/u,
    kind: () => "quoted",
  },
  {
    pattern:
      /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/u,
    kind: () => "email",
  },
  {
    pattern: /\b(?:https?:\/\/|www\.)\S+/iu,
    kind: () => "link",
  },
  // A bare host and its path ("airbnb.com/rooms/123"), letters for its last label.
  {
    pattern: /\b(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:\/\S*)?\b/iu,
    kind: () => "link",
  },
  { pattern: /(?<![\p{L}\p{N}])@[A-Za-z0-9_]{2,}/u, kind: () => "handle" },
  // An IBAN, before the digits in it are read as a number.
  {
    pattern: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/u,
    kind: () => "account",
  },
  // A whole date with its year: 12/03/1990, 1990-03-12, 12 March 1990, March 12, 1990.
  {
    pattern: /\b\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b/u,
    kind: () => "date",
  },
  {
    pattern: new RegExp(
      `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${months})\\.?,?\\s+(?:19|20)\\d{2}\\b`,
      "iu"
    ),
    kind: () => "date",
  },
  {
    pattern: new RegExp(
      `\\b(?:${months})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d{2}\\b`,
      "iu"
    ),
    kind: () => "date",
  },
  // A street address: a number, a few words, a street word.
  {
    pattern: new RegExp(
      `\\b\\d{1,5}[a-z]?,?\\s+(?:[\\p{L}'-]+\\s+){0,4}(?:${streetWords})\\b\\.?`,
      "iu"
    ),
    kind: () => "address",
  },
  // Five digits or more, with the spaces, dashes and dots people write them with.
  {
    pattern: /\+?\(?\d[\d\s().-]{3,}\d/u,
    kind: (match) =>
      match.replaceAll(/\D/gu, "").length >= 5 ? numberKind(match) : undefined,
  },
  // A name after a title, or after who they are to them, or "named"/"called".
  {
    pattern: new RegExp(
      `\\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Sir|Shri|Smt)\\.?\\s+${fullName}`,
      "u"
    ),
    kind: () => "name",
  },
  {
    pattern: new RegExp(`(?<=\\b(?:named|called)\\s+)${fullName}`, "u"),
    kind: () => "name",
  },
];

/** Who they are to them stays, and only the name goes: "my wife [a name]". */
const relationName = new RegExp(
  `\\b((?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir)\\s+(?:${relations})(?:'s)?)\\s+(${fullName})`,
  // No `i` flag: with it, an upper-case letter's class would take a small letter too.
  "u"
);

/**
 * A pattern made global for one call. The patterns above are kept without the flag, so none holds
 * a `lastIndex` between callers.
 */
function everywhere(pattern: RegExp) {
  return new RegExp(pattern.source, `${pattern.flags}g`);
}

/** A private-use mark around a held span's number, which no draft can type into a chat. */
const mark = "\uE000";
const heldPattern = /\uE000(\d+)\uE000/u;

export interface FeedbackScrub {
  /** The draft with every detail put back as its kind. */
  readonly text: string;
  /** What was put back, by kind, in the order found. Never the detail itself. */
  readonly found: readonly FeedbackDetailKind[];
}

/**
 * A draft with every detail code can see put back as its kind. A span already put back is never
 * read again, so the result scrubs to itself.
 */
export function scrubFeedback(draft: string): FeedbackScrub {
  const found: FeedbackDetailKind[] = [];
  // Kept placeholders are held aside, so no rule reads inside one.
  const held: string[] = [];
  const hold = (words: string) => {
    held.push(words);
    return `${mark}${String(held.length - 1)}${mark}`;
  };
  let text = draft
    .normalize("NFC")
    .replaceAll(mark, "")
    .replaceAll(everywhere(placeholder), hold);
  for (const rule of rules) {
    text = text.replace(everywhere(rule.pattern), (match) => {
      const kind = rule.kind(match);
      if (kind === undefined) return match;
      found.push(kind);
      return hold(kinds[kind]);
    });
  }
  text = text.replace(everywhere(relationName), (_match, who: string) => {
    found.push("name");
    return `${who} ${hold(kinds.name)}`;
  });
  const restored = text.replaceAll(
    everywhere(heldPattern),
    (_match, index: string) => held[Number(index)] ?? ""
  );
  return { text: restored, found };
}

/** Whether code still sees a detail in these words: the first check a draft must pass (FBK4). */
export function feedbackHoldsDetail(words: string) {
  return scrubFeedback(words).found.length > 0;
}

/**
 * The shape a note may take (FBK3): one to three short sentences, plain words. Measured in code so
 * neither the offer nor the store needs a model to say it.
 */
export const feedbackWordsSchema = z
  .string()
  .min(12)
  .max(480)
  .refine((words) => words.trim() === words, "No space around it.")
  .refine(
    (words) => (words.match(/[.!?](?=\s|$)/gu)?.length ?? 0) <= 3,
    "At most three sentences."
  )
  .refine(
    (words) => !/[\p{Cc}\uE000]/u.test(words.replaceAll("\n", "")),
    "Plain words."
  );
