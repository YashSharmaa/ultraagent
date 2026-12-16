/**
 * A mail the person wrote to their own agent address themselves, as a message from them (decisions
 * EMC1 to EMC8, EMC13, EMC14). Only a mail `decideInbound` already reads as theirs from their own
 * listed address gets this far, and it is their message only where it is proved to be: an address
 * they said yes to writing from, in their own chat (EMC14); its raw message's own proof of its From
 * domain, by DKIM our side checked or the receiving server's DMARC pass, never a verdict that names
 * no domain (EMC13); written to their agent address in its To or Cc, not passed on by a mailbox of
 * theirs by itself, and dated now, so a copy, a Bcc or an old mail sent again is filed instead
 * (`provenOwnMail`). A Gmail filter's forward, a reply from someone a mail went to (AM12) and anyone
 * else's mail never get here. What they wrote above the part it quotes or passes on is their
 * message, its subject only where the proof covers it (EMC17), and nothing below it is: a forward
 * stays someone else's words, filed as data (AM6, AM11), and a quote is left out. A mail any machine or list sent, a bounce, or our own mail come
 * back is never a message, so nothing answers it (EMC6). Pure.
 */
import type { MailAuthorship, MailLoopSign } from "../ports/agent-mail";
import { scanForCards } from "../safety/card-guard";
import { stripSmuggled } from "../safety/untrusted";
import { localPartOn } from "./address";
import { splitAtQuote } from "./replies";

/** What a message by mail is held to (`agentMailMessages` in `config/settings.ts`). */
export interface OwnMessageLimits {
  readonly perHour: number;
  readonly perDay: number;
  /** The most of their own words one mail may carry, in characters. */
  readonly maxChars: number;
  /** How old its proved date may be, and how far ahead of our clock, in minutes (EMC13). */
  readonly writtenWithinMinutes: number;
  readonly aheadMinutes: number;
}

/**
 * Why a mail from an address on their list is not proved to be one they wrote to their agent
 * themselves, now (EMC13, EMC14). Each is filed as before (AM6), and nothing of it is a message.
 */
export type UnprovedReason =
  /** An address on their list to forward from, which they never said yes to writing from. */
  | "not_writer"
  /** Nothing proves its From domain: no DKIM signature of that domain holds, and no DMARC pass. */
  | "unproved"
  /** Its proved To and Cc do not name the agent address it came to: a copy, a Bcc or a replay. */
  | "not_to_them"
  /** One of their own mailboxes passed it on by itself. */
  | "forwarded"
  /** Its proved date is too old, or ahead of us, or it has none: an old mail sent again. */
  | "stale";

/**
 * Whether a mail from an address on their list is proved to be one they wrote to their agent
 * themselves, just now (EMC13, EMC14): undefined when it is, or why not. `localPart` is the agent
 * address it came to (theirs now, or one they changed from that still receives). Pure.
 */
export function provenOwnMail(input: {
  /** They said yes, in their own chat, to writing from this address (EMC14). */
  readonly writer: boolean;
  readonly from: string;
  readonly authorship: MailAuthorship | undefined;
  readonly localPart: string;
  readonly domain: string;
  /** The adapter found one of their mailboxes forwarded it by itself (AM10). */
  readonly forwarded: boolean;
  readonly now: number;
  readonly limits: Pick<
    OwnMessageLimits,
    "writtenWithinMinutes" | "aheadMinutes"
  >;
}): UnprovedReason | undefined {
  if (!input.writer) return "not_writer";
  if (input.forwarded) return "forwarded";
  const proof = input.authorship;
  if (proof === undefined || proof.from !== input.from.trim().toLowerCase()) {
    return "unproved";
  }
  const toThem = proof.addressedTo.some(
    (address) => localPartOn(address, input.domain) === input.localPart
  );
  if (!toThem) return "not_to_them";
  const written =
    proof.writtenAt === undefined ? Number.NaN : Date.parse(proof.writtenAt);
  const minuteMs = 60_000;
  if (
    !Number.isFinite(written) ||
    written < input.now - input.limits.writtenWithinMinutes * minuteMs ||
    written > input.now + input.limits.aheadMinutes * minuteMs
  ) {
    return "stale";
  }
  return undefined;
}

/** A forward's subject, in the ways mail programs write it. */
const forwardSubject = /^\s*(?:fwd?|fw|wg|tr|rv|enc)\s*:/iu;
/** A reply's, which says nothing a person wrote this time. */
const replySubject = /^\s*(?:re|aw|sv|antw)\s*:/iu;
/** A signature's own line (RFC 3676's "-- "), below which nothing is the message. */
const signatureLine = /^--\s?$/u;

/** Their words above any signature, with what nobody types taken out. */
function ownPart(text: string) {
  const lines = text.split("\n");
  const signature = lines.findIndex((line) => signatureLine.test(line));
  const kept = signature === -1 ? lines : lines.slice(0, signature);
  return stripSmuggled(kept.join("\n"))
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * Their own words in a mail they wrote, and what it passes on. `words` is their message: the
 * subject they wrote, where it is not a reply's or a forward's and the proof covers it
 * (`subjectSigned`, EMC17), and what they wrote above any quote, forward or signature, with card
 * details taken out. `forwarded` is the part below a forward's head, or the whole of a mail whose
 * subject says it is a forward, which is never theirs, whoever wrote that subject (fail closed).
 */
export function ownWordsOf(
  mail: {
    readonly subject: string;
    readonly text: string;
  },
  subjectSigned = true
) {
  const cut = splitAtQuote(mail.text);
  // A forward's subject with no head to cut at: none of it is theirs (fail closed).
  const split =
    forwardSubject.test(mail.subject) && cut.below === ""
      ? { above: "", below: mail.text, forward: true }
      : cut;
  const forward = split.forward || forwardSubject.test(mail.subject);
  const above = ownPart(split.above);
  const subject = stripSmuggled(mail.subject).replaceAll(/\s+/gu, " ").trim();
  const subjectIsTheirs =
    subjectSigned &&
    subject !== "" &&
    !forwardSubject.test(subject) &&
    !replySubject.test(subject);
  const parts = [
    subjectIsTheirs && !above.toLowerCase().includes(subject.toLowerCase())
      ? subject
      : "",
    above,
  ].filter((part) => part !== "");
  return {
    words: scanForCards(parts.join("\n\n")).scrubbed.trim(),
    /** The words of their message alone, for the cap: the subject is short by nature. */
    aboveChars: above.length,
    forwarded: forward ? split.below : "",
  };
}

export type OwnMessageVerdict =
  /** Their message: a turn like a chat message, answered in chat and to this address (EMC1). */
  | {
      readonly action: "message";
      readonly words: string;
      readonly forwarded: string;
    }
  /**
   * Nothing of theirs to answer, something no message may come of, or a mail not proved to be one
   * they wrote to their agent themselves just now: filed as before (AM6).
   */
  | {
      readonly action: "file";
      readonly reason: "no_words" | "automatic" | UnprovedReason;
    }
  /** Theirs, but held: past the cap on size or on how many a day (EMC7). Never read by a model. */
  | { readonly action: "hold"; readonly reason: "too_long" | "rate_limited" };

/**
 * Whether a mail from their own listed address is a message from them. Fail closed: any sign a
 * machine, a list or a bounce sent it, or that it is ours come back, and it is not one; nor is one
 * whose proof falls short (`provenOwnMail`, EMC13, EMC14); a mail with nothing of theirs above
 * what it passes on is filed as before; past the caps it is held.
 */
export function decideOwnMessage(input: {
  readonly mail: { readonly subject: string; readonly text: string };
  /** Its Subject is covered by its proof, so it may be their words (EMC17). */
  readonly subjectSigned: boolean;
  readonly autoSubmitted: boolean;
  readonly loopSigns: readonly MailLoopSign[];
  /** What `provenOwnMail` found: undefined when it is proved theirs, written to their agent now. */
  readonly unproved: UnprovedReason | undefined;
  readonly takenLastHour: number;
  readonly takenLastDay: number;
  readonly limits: OwnMessageLimits;
}): OwnMessageVerdict {
  if (input.autoSubmitted || input.loopSigns.length > 0) {
    return { action: "file", reason: "automatic" };
  }
  if (input.unproved !== undefined) {
    return { action: "file", reason: input.unproved };
  }
  const own = ownWordsOf(input.mail, input.subjectSigned);
  if (own.words === "") return { action: "file", reason: "no_words" };
  // Their words above what it quotes, and everything taken as theirs, its subject included.
  if (
    own.aboveChars > input.limits.maxChars ||
    own.words.length > input.limits.maxChars
  ) {
    return { action: "hold", reason: "too_long" };
  }
  if (
    input.takenLastHour >= input.limits.perHour ||
    input.takenLastDay >= input.limits.perDay
  ) {
    return { action: "hold", reason: "rate_limited" };
  }
  return { action: "message", words: own.words, forwarded: own.forwarded };
}

/** What starts the id a mail's line goes by in their chat, which no channel's own id ever does. */
const mailIdPrefix = "agent-mail:";

/** The event and message id a mail's message goes by in their chat, which no channel ever uses. */
export function mailMessageId(mailId: string) {
  return `${mailIdPrefix}${mailId}`;
}

/**
 * Whether a stored line of their chat came by mail, by the id `mailMessageId` gave it, its filed
 * line's included (EMC15): such a line is words for a turn, and never a code a page showed them,
 * which only their own chat sends (FX15).
 */
export function isMailMessageId(id: string | null | undefined) {
  return id?.startsWith(mailIdPrefix) === true;
}

/** A chat app's own links (a start code, a Mini App, a share sheet), which open a chat: kept there. */
const chatLinkHosts: readonly string[] = ["t.me", "telegram.me", "wa.me"];

/**
 * The words of an answer as they may go by email (EMC10): every link to one of our own addresses
 * (`origins`: a one-time link, a page made for them, a sign-in, an approval) and every chat app's
 * own link comes out for `replacement`, so a link that opens something of theirs is only ever in
 * their chat. Links elsewhere stay. Pure.
 */
export function withoutOwnLinks(
  text: string,
  origins: readonly string[],
  replacement: string
) {
  const hosts = new Set([
    ...chatLinkHosts,
    ...origins.flatMap((origin) => {
      try {
        return [new URL(origin).host.toLowerCase()];
      } catch {
        return [];
      }
    }),
  ]);
  return text.replaceAll(/\bhttps?:\/\/[^\s<>"')\]]+/giu, (found) => {
    // The stop that ends a sentence after a link is the sentence's, so it stays.
    const link = found.replace(/[.,;:!?]+$/u, "");
    const after = found.slice(link.length);
    let host: string;
    try {
      host = new URL(link).host.toLowerCase();
    } catch {
      // A link nothing can read is not sent on (fail closed).
      return `${replacement}${after}`;
    }
    return `${hosts.has(host) ? replacement : link}${after}`;
  });
}

/** The subject an answer goes with: theirs, as a reply. */
export function answerSubject(subject: string, fallback: string) {
  const cleaned = subject
    .replaceAll(/[\r\n]+/gu, " ")
    .trim()
    .slice(0, 200);
  if (cleaned === "") return fallback;
  return replySubject.test(cleaned) ? cleaned : `Re: ${cleaned}`;
}
