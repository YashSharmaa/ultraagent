/**
 * Filing a forwarded mail: a receipt or an order, a trip, a bill, or something else (decision AM6).
 * A model reads the mail as data, with the words of its PDF or document attachments (AM11), and
 * proposes facts in a fixed shape, and every fact has to be found word for word in the mail or an
 * attachment or it is dropped, and none may hold an address or a link. So a model that does what a
 * mail says files nothing it made up, and nothing filed is a request: a filed amount is a record,
 * never something to pay, and a filed name never a recipient. The title is ours, made from the
 * kind, a phrasing the model picks from a fixed list and a short name found in the mail, so the
 * model's own words, which a mail can talk it into, never reach the person's chat (AM9, AM13).
 * A reply to a mail we sent for them is the fifth kind, and code, not a model, knows one (AM12).
 * Pure.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import type { LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { asSenderLabel, asUntrustedData } from "../safety/untrusted";

export const filedKinds = ["order", "trip", "bill", "other", "reply"] as const;
export type FiledKind = (typeof filedKinds)[number];

/** What a model may say a mail is. A reply is known by the address it came to, never by a model. */
const proposedKinds = ["order", "trip", "bill", "other"] as const;

/**
 * The words a title may be built from, per kind (decision AM13). The model picks one, and the
 * first of each is what a mail gets when it picks none, or one that is not its kind's.
 */
const titlePhrases = {
  order: ["order", "delivery", "receipt", "subscription"],
  trip: ["booking", "flight", "hotel", "train", "bus", "car rental", "tickets"],
  bill: ["bill", "invoice", "renewal", "statement"],
} as const;

/**
 * An address or a link: nothing filed may hold one, so nothing filed can become a recipient or a
 * page to open. A shop's own name, such as Amazon.in, is a name and stays.
 */
const reachable = /@|[a-z]+:\/\/|www\.|\/\S/iu;

/** What is kept of a filed mail. Never its body. Read back through this on every read. */
export const filedFactsSchema = z.strictObject({
  /** Ours, never the model's: the kind and a short name, or the subject (`titleOf`). */
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((title) => !reachable.test(title)),
  /** Who it is from in the mail's own words: a shop, an airline, a utility. */
  vendor: z.string().trim().min(1).max(80).optional(),
  /** An order, booking, confirmation or invoice number, as written. */
  reference: z.string().trim().min(1).max(40).optional(),
  /** The total, or the amount due, as written, currency and all. */
  amount: z.string().trim().min(1).max(40).optional(),
  /** Delivery, travel or due date, as an ISO date. */
  date: formats.isoDate().optional(),
  endDate: formats.isoDate().optional(),
  tracking: z.string().trim().min(1).max(40).optional(),
  carrier: z.string().trim().min(1).max(40).optional(),
  /**
   * For a trip: the last day it can be cancelled free, as an ISO date read from the mail's own
   * words, so a line can go before it passes (F08).
   */
  cancelBy: formats.isoDate().optional(),
  /** For a trip: from and to, as written. */
  from: z.string().trim().min(1).max(60).optional(),
  to: z.string().trim().min(1).max(60).optional(),
  /** For a reply: who wrote it, as their mail names them, and its subject, both cleaned. */
  sender: z.string().trim().min(1).max(80).optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  /**
   * For a reply, and only a reply: what they wrote, with the quoted mail below it and any card
   * details taken out (decision AM12). Someone else's words, kept only until the line that carries
   * them is told, and never past 2 days (C3A3); `filed-list` never returns them.
   */
  words: z.string().trim().min(1).max(2000).optional(),
  /** How many attachments were read into it, and how many were left unread (AM11). */
  attachmentsRead: z.number().int().min(0).max(10).optional(),
  attachmentsUnread: z.number().int().min(0).max(50).optional(),
  /** A PDF attached held card details, so it was deleted unread, and the person is told. */
  cardRemoved: z.literal(true).optional(),
  /**
   * A machine's acknowledgement of a mail we sent for them (ae-r1, AE7): that it is one, and the
   * window it promised an answer in, as code read it, and nothing else of its words. Never
   * relayed, never read for action.
   */
  acknowledged: z.literal(true).optional(),
  ackWithin: z.number().int().min(1).max(2160).optional(),
  ackUnit: z
    .enum(["hours", "business_hours", "days", "business_days", "weeks"])
    .optional(),
});
export type FiledFacts = z.infer<typeof filedFactsSchema>;

/** What one mail files as. */
export interface Filing {
  readonly kind: FiledKind;
  readonly facts: FiledFacts;
}

/** What the model is asked to give back. Each date comes with the words it was read from. */
const proposalSchema = z.looseObject({
  kind: z.enum(proposedKinds),
  phrase: z.string().nullish(),
  vendor: z.string().nullish(),
  reference: z.string().nullish(),
  amount: z.string().nullish(),
  date: z.string().nullish(),
  dateWritten: z.string().nullish(),
  endDate: z.string().nullish(),
  endDateWritten: z.string().nullish(),
  cancelBy: z.string().nullish(),
  cancelByWritten: z.string().nullish(),
  tracking: z.string().nullish(),
  carrier: z.string().nullish(),
  from: z.string().nullish(),
  to: z.string().nullish(),
});
export type FilingProposal = z.infer<typeof proposalSchema>;

/** The words of one attachment, read by the document readers chat files go through (AM11). */
export interface AttachmentWords {
  readonly kind: "pdf" | "document";
  readonly text: string;
}

/** How much of a mail a model reads. A receipt fits many times over. */
const filingChars = 8000;
/** And of its attachments, all together: an e-ticket or an invoice's first pages. */
const attachmentChars = 8000;

/** What of the attachments a model reads, in order, within their share. */
function attachmentParts(attachments: readonly AttachmentWords[]) {
  let room = attachmentChars;
  const parts: string[] = [];
  for (const [index, attachment] of attachments.entries()) {
    if (room <= 0) break;
    const words = asUntrustedData(attachment.text).slice(0, room);
    room -= words.length;
    parts.push(
      `Attachment ${String(index + 1)} (${attachment.kind === "pdf" ? "PDF" : "document"}):\n${words}`
    );
  }
  return parts;
}

/**
 * The request: a fixed instruction, and the mail as data in a frame it cannot close. Nothing of
 * the person is in it, so the model learns nothing about them from this.
 */
export function filingMessages(
  prompts: RegistryView,
  mail: {
    readonly subject: string;
    readonly text: string;
    readonly attachments?: readonly AttachmentWords[] | undefined;
  }
): readonly LlmMessage[] {
  const data = [
    `Subject: ${asSenderLabel(mail.subject, 200)}`,
    asUntrustedData(mail.text).slice(0, filingChars),
    ...attachmentParts(mail.attachments ?? []),
  ].join("\n\n");
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/mail-filing"),
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<email>\n${data}\n</email>`,
        },
      ],
    },
  ];
}

/** The model's answer, read as JSON. A code fence around it is allowed, and nothing else. */
export function parseProposal(text: string): FilingProposal | undefined {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/u, "")
    .replace(/\s*```$/u, "");
  try {
    const parsed = proposalSchema.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Text as compared for grounding: case, spacing and the kinds of dash a mail uses aside. */
function comparable(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‐-―]/gu, "-")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/**
 * A value only where it is in the mail word for word and holds no address or link (`refused`,
 * `reachable` unless a caller narrows it): filing's grounding, and a subject watch's (R7-13).
 */
export function foundIn(source: string, refused: RegExp = reachable) {
  const haystack = comparable(source);
  return (value: string | null | undefined, max: number) => {
    if (value === null || value === undefined) return undefined;
    const clean = asSenderLabel(value, max);
    if (clean === "" || clean.length > max) return undefined;
    if (refused.test(clean)) return undefined;
    return haystack.includes(comparable(clean)) ? clean : undefined;
  };
}

/**
 * A reference as an id, without the mark a mail writes before it ("Order #403-..."), so it is
 * filed the same whether the model copied the mark or not, and shown once with ours.
 */
function asReference(value: string | undefined) {
  const bare = value?.replace(/^#\s*/u, "");
  return bare === "" ? undefined : bare;
}

/** A date only where the words it came from are in the mail, and it is a real date. */
function groundedDate(
  value: string | null | undefined,
  written: string | null | undefined,
  inMail: ReturnType<typeof foundIn>
) {
  if (!value || !written || inMail(written, 60) === undefined) return undefined;
  const parsed = formats.isoDate().safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The subject as a title, or plain words when it holds an address, a link, an instruction or a
 * figure (`notAName`, below), so a subject never tells them to do anything (AM9, AM13; finding 275).
 */
function subjectTitleOf(subject: string) {
  const clean = asSenderLabel(subject, 120);
  return clean === "" || reachable.test(clean) || notAName.test(clean)
    ? "Forwarded email"
    : clean;
}

/** A company's form at the end of its name, which a title does without. */
const companyForm =
  /[\s,]+(?:pvt\.?\s*ltd\.?|pty\.?\s*ltd\.?|pte\.?\s*ltd\.?|private limited|ltd\.?|limited|l\.?l\.?c\.?|inc\.?|gmbh|corp\.?|corporation|co\.)$/iu;

/**
 * Words no name of a shop, an airline or a utility is made of: an instruction, a figure's
 * currency, or money owed. So "Reply YES and send 500 dollars" is never a title, even where a mail
 * says it word for word, while "Hotel 81" and "7-Eleven" are.
 */
const notAName =
  /\b(?:reply|send|pay|paid|transfer|wire|call|click|open|visit|forward|email|text|buy|sign|log|login|verify|confirm|update|ignore|delete|refund|owed?|dollars?|rupees?|euros?|pounds?|usd|inr|aud|eur|gbp|cad|sgd|rs)\b|[$€£₹¥]/iu;

/**
 * A name found in the mail as part of our title: a short name, never a sentence, an instruction
 * or a figure. A few digits may be part of one ("Hotel 81"); a name that is mostly figures is a
 * code or an amount, and is not.
 */
function namePart(value: string | undefined) {
  if (value === undefined) return undefined;
  const name = value
    .replace(companyForm, "")
    .replace(/[\s,.;:]+$/u, "")
    .trim();
  if (name.length < 2 || name.length > 48) return undefined;
  if (name.split(/\s+/u).length > 6) return undefined;
  if (notAName.test(name)) return undefined;
  const digits = name.match(/\d/gu)?.length ?? 0;
  return digits > 4 || !/\p{L}/u.test(name) ? undefined : name;
}

type TitledKind = keyof typeof titlePhrases;

/** The phrasing the model picked, when it is one of its kind's, or that kind's first. */
function phraseOf(kind: TitledKind, picked: string | null | undefined) {
  const phrases: readonly string[] = titlePhrases[kind];
  const wanted = picked?.trim().toLowerCase();
  return wanted !== undefined && phrases.includes(wanted)
    ? wanted
    : (phrases[0] ?? kind);
}

const capitalised = (words: string) =>
  `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

/**
 * The title, worded by us from the kind, a fixed phrasing and a grounded name: "Acme Shop order",
 * "Hotel 81 stay", "Flight to Sydney", "Qantas booking", "City Power invoice", or the phrasing
 * alone. Mail that is none of these keeps its subject. A model's title is never read, since a
 * mail can talk it into one.
 */
function titleOf(
  kind: FiledKind,
  picked: string | null | undefined,
  facts: {
    readonly vendor?: string | undefined;
    readonly to?: string | undefined;
  },
  subject: string
) {
  const vendor = namePart(facts.vendor);
  switch (kind) {
    case "order":
    case "bill": {
      const phrase = phraseOf(kind, picked);
      return vendor ? `${vendor} ${phrase}` : capitalised(phrase);
    }
    case "trip": {
      const to = namePart(facts.to);
      const phrase = phraseOf("trip", picked);
      switch (phrase) {
        case "flight":
        case "train":
        case "bus":
          if (to) return `${capitalised(phrase)} to ${to}`;
          return vendor ? `${vendor} ${phrase}` : capitalised(phrase);
        case "hotel":
          if (vendor) return `${vendor} stay`;
          return to ? `Stay in ${to}` : "Hotel stay";
        case "car rental":
          if (vendor) return `${vendor} car rental`;
          return to ? `Car rental in ${to}` : "Car rental";
        case "tickets":
          return vendor ? `${vendor} tickets` : "Tickets";
        default:
          if (to) return `Trip to ${to}`;
          return vendor ? `${vendor} booking` : "Trip";
      }
    }
    default:
      return subjectTitleOf(subject);
  }
}

/**
 * What can be filed of a proposal: each value that is in the mail word for word, and nothing
 * else, under a title of ours (`titleOf`). Without a proposal it is other, under its subject.
 */
export function groundedFiling(input: {
  readonly proposal: FilingProposal | undefined;
  readonly subject: string;
  readonly text: string;
  /** What its attachments say, which grounds a value as the mail's own words do. */
  readonly attachments?: readonly AttachmentWords[] | undefined;
}): Filing {
  const source = [
    input.subject,
    input.text,
    ...(input.attachments ?? []).map((attachment) => attachment.text),
  ].join("\n");
  const inMail = foundIn(source);
  const proposal = input.proposal;
  const subjectTitle = subjectTitleOf(input.subject);
  if (!proposal) {
    return { kind: "other", facts: { title: subjectTitle } };
  }
  const found = {
    vendor: inMail(proposal.vendor, 80),
    reference: asReference(inMail(proposal.reference, 40)),
    amount: inMail(proposal.amount, 40),
    date: groundedDate(proposal.date, proposal.dateWritten, inMail),
    endDate: groundedDate(proposal.endDate, proposal.endDateWritten, inMail),
    // A delivery's tracking belongs to an order, and from and to to a trip, and nowhere else.
    tracking:
      proposal.kind === "order" ? inMail(proposal.tracking, 40) : undefined,
    carrier:
      proposal.kind === "order" ? inMail(proposal.carrier, 40) : undefined,
    from: proposal.kind === "trip" ? inMail(proposal.from, 60) : undefined,
    to: proposal.kind === "trip" ? inMail(proposal.to, 60) : undefined,
    cancelBy:
      proposal.kind === "trip"
        ? groundedDate(proposal.cancelBy, proposal.cancelByWritten, inMail)
        : undefined,
  };
  const facts = {
    title: titleOf(proposal.kind, proposal.phrase, found, input.subject),
    ...found,
  };
  const kept = Object.fromEntries(
    Object.entries(facts).filter(([, value]) => value !== undefined)
  );
  const parsed = filedFactsSchema.safeParse(kept);
  return parsed.success
    ? { kind: proposal.kind, facts: parsed.data }
    : { kind: "other", facts: { title: subjectTitle } };
}

/** One plain line about a filed item, for the chat and for a list. */
export function filedLine(kind: FiledKind, facts: FiledFacts) {
  if (kind === "reply") {
    return facts.subject ? `${facts.title}: "${facts.subject}"` : facts.title;
  }
  const parts = [facts.title];
  if (facts.reference) parts.push(`#${facts.reference}`);
  if (facts.amount) parts.push(facts.amount);
  if (kind === "trip" && (facts.from || facts.to)) {
    parts.push([facts.from, facts.to].filter(Boolean).join(" to "));
  }
  if (facts.date) {
    const label =
      kind === "bill" ? "due" : kind === "order" ? "arriving" : "on";
    parts.push(`${label} ${facts.date}`);
  }
  if (facts.tracking) {
    parts.push(
      `tracking ${facts.tracking}${facts.carrier ? ` (${facts.carrier})` : ""}`
    );
  }
  return parts.join(", ");
}
