/**
 * A reply to a mail the agent sent for someone (decision AM12). It came to that mail's own reply
 * address, from an address the mail went to, and our receiving server confirmed who sent it, so
 * it is the person's to hear. What is kept is who wrote, the subject, and what they wrote above
 * the quoted mail with any card details taken out, for the market's message retention. Those are
 * someone else's words: the chat line names only who and the subject, cleaned as a monitor's
 * alert is, and the words themselves reach a model only through `filed-list`, which marks the turn
 * as having read them. Pure.
 */
import { shownWords } from "../monitors/check";
import { referenceIn } from "../monitors/errand";
import { readPromise } from "../safety/when-promised";
import { scanForCards } from "../safety/card-guard";
import { asSenderLabel } from "../safety/untrusted";
import type { FiledFacts, Filing } from "./filing";

/** The most of a reply kept. A host's or a shop's answer is a few lines. */
const replyChars = 2000;

/** A line that starts the mail being replied to, in the ways mail programs write it. */
const quoteHeads: readonly RegExp[] = [
  /^-{2,}\s*original message\s*-{2,}/iu,
  /^-{5,}\s*forwarded message/iu,
  /^_{10,}$/u,
  /^from:\s.+/iu,
  /^sent from my\s/iu,
];

/** "On Mon, 9 Nov 2026 at 10:00, Ana <ana@host.example> wrote:", over up to three lines. */
function startsAttribution(lines: readonly string[], at: number) {
  const first = lines[at]?.trim() ?? "";
  if (!/^on\s/iu.test(first)) return false;
  const span = lines
    .slice(at, at + 3)
    .map((line) => line.trim())
    .join(" ");
  return /\swrote:?\s*$/iu.test(span) || /^on\s.{1,200}\swrote:/iu.test(span);
}

/** Apple Mail's and others' head of a forward, which `quoteHeads` would not see. */
const forwardHeads: readonly RegExp[] = [
  /^-{2,}\s*forwarded message/iu,
  /^begin forwarded message:?$/iu,
];

/**
 * A mail's words split where the mail it quotes or passes on starts (EMC2): `above` is what the
 * sender wrote, `below` everything from the first line of a quote, a forward's head, an
 * attribution ("On ... wrote:") or a "Sent from my" line on, and `forward` whether that line is a
 * forward's own head. Fail closed: the first such line ends what is theirs, whatever follows it.
 */
export function splitAtQuote(text: string) {
  const lines = text.replaceAll(/\r\n?/gu, "\n").split("\n");
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith(">") ||
      quoteHeads.some((head) => head.test(trimmed)) ||
      forwardHeads.some((head) => head.test(trimmed)) ||
      startsAttribution(lines, index)
    ) {
      return {
        above: lines.slice(0, index).join("\n"),
        below: lines.slice(index).join("\n"),
        forward: forwardHeads.some((head) => head.test(trimmed)),
      };
    }
  }
  return { above: lines.join("\n"), below: "", forward: false };
}

/** What they wrote above the quoted mail, with card details taken out. */
export function replyWords(text: string) {
  const words = splitAtQuote(text)
    .above.replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
  return scanForCards(words).scrubbed.slice(0, replyChars).trim();
}

/** A subject as the mail it answers had it, without the "Re:" a reply adds. */
function subjectOf(subject: string) {
  return shownWords(
    asSenderLabel(subject, 200).replace(
      /^(?:\s*(?:re|aw|sv|antw)\s*:\s*)+/iu,
      ""
    ),
    100
  );
}

/** Who wrote, as their mail names them, else their domain: never their address. */
function senderOf(name: string | undefined, address: string) {
  const named = shownWords(
    name === undefined ? undefined : asSenderLabel(name, 60),
    60
  );
  if (named !== undefined && !/[@/]/u.test(named)) return named;
  const domain = address.split("@")[1];
  return domain !== undefined && /^[a-z0-9.-]+\.[a-z]{2,}$/u.test(domain)
    ? domain
    : undefined;
}

/** A reply, filed as itself (decision AM12). */
export function replyFiling(mail: {
  readonly fromName?: string | undefined;
  readonly from: string;
  readonly subject: string;
  readonly text: string;
}): Filing {
  const sender = senderOf(mail.fromName, mail.from);
  const subject = subjectOf(mail.subject);
  const words = replyWords(mail.text);
  const facts: FiledFacts = {
    title: sender ? `Reply from ${sender}` : "Reply",
  };
  if (sender) facts.sender = sender;
  if (subject) facts.subject = subject;
  if (words !== "") facts.words = words;
  return { kind: "reply", facts };
}

/**
 * A machine's acknowledgement of a mail we sent for them (ae-r1, AE7): who sent it, its reference
 * in a checked shape, and the window it promised an answer in. Kind, window and reference only:
 * nothing it said is kept, relayed or read for action (finding 92 holds).
 */
export function acknowledgementFiling(mail: {
  readonly fromName?: string | undefined;
  readonly from: string;
  readonly subject: string;
  readonly text: string;
}): Filing {
  const sender = senderOf(mail.fromName, mail.from);
  const first = mail.text.slice(0, 1500);
  const reference = referenceIn({ subject: mail.subject, snippet: first });
  const window = readPromise(`${mail.subject}\n${first}`);
  const facts: FiledFacts = {
    title: sender ? `Acknowledged by ${sender}` : "Acknowledged",
    acknowledged: true,
  };
  if (window) {
    facts.ackWithin = window.amount;
    facts.ackUnit = window.unit;
  }
  if (sender) facts.sender = sender;
  if (reference) facts.reference = reference;
  return { kind: "reply", facts };
}
