/**
 * Words for someone the agent cannot send to itself, as a link that opens the person's own app
 * with the words already in, so they read them and send them as themselves. Only standard
 * schemes: `sms:` (RFC 5724), which Messages opens for iMessage too, and `mailto:` (RFC 6068).
 * Nothing is sent from here, and nothing is kept.
 */

export type ReplyLinkKind = "text" | "email";

/** A number as a link can carry it: digits and a leading plus. Anything else is no number. */
function dialable(value: string) {
  const digits = value.replace(/[\s().-]/gu, "");
  return /^\+?\d{6,15}$/u.test(digits) ? digits : undefined;
}

function mailbox(value: string) {
  const trimmed = value.trim();
  return /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+$/u.test(trimmed)
    ? trimmed
    : undefined;
}

export function replyLink(input: {
  readonly kind: ReplyLinkKind;
  /** Left out, the link opens a new message with no one chosen. */
  readonly to?: string | undefined;
  readonly text: string;
  readonly subject?: string | undefined;
}): string | undefined {
  const body = encodeURIComponent(input.text);
  if (input.kind === "text") {
    const to = input.to === undefined ? "" : dialable(input.to);
    if (to === undefined) return undefined;
    // `?&body=` is what both phone platforms read, whichever separator each expects.
    return `sms:${to}?&body=${body}`;
  }
  const to = input.to === undefined ? "" : mailbox(input.to);
  if (to === undefined) return undefined;
  const subject = input.subject
    ? `subject=${encodeURIComponent(input.subject)}&`
    : "";
  return `mailto:${to}?${subject}body=${body}`;
}
