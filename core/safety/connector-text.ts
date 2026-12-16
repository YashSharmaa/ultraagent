/**
 * What comes out of a person's mail before a model reads it. A sign-in code, a key or a card
 * number in an email is something a planted instruction would want sent on, so each is taken out
 * and named. A sign-in code can be read on its own, with their yes (`gmail-read-code`), because
 * someone signing in on another device does need it. See docs/architecture.md section 8.
 */

const secretPatterns: readonly (readonly [RegExp, string])[] = [
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{12,}\b/gu, "[api key taken out]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu, "[token taken out]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu, "[key taken out]"],
  [/\bAIza[A-Za-z0-9_-]{30,}\b/gu, "[key taken out]"],
  [/\bbearer\s+[A-Za-z0-9._~+/-]+=*/giu, "Bearer [token taken out]"],
  [
    /\b(password|passcode|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
    "$1=[taken out]",
  ],
  [/\b(?:\d[ -]*?){13,19}\b/gu, "[card number taken out]"],
];

/** Words that say a number nearby is a code to sign in or confirm with. */
const codeContext =
  /\b(?:code|otp|one[- ]time|passcode|verification|verify|sign[- ]?in|log[- ]?in|login|2fa|two[- ]factor|security code|pin)\b|कोड|ओटीपी/iu;

/** A code as senders write them: 4 to 8 digits, sometimes split in two. Made per call. */
const codeDigits = String.raw`\b\d{3,4}[- ]?\d{3,4}\b|\b\d{4,8}\b`;

/** The codes in a message that says it carries one. Empty when it does not say so. */
export function loginCodesIn(text: string): readonly string[] {
  if (!codeContext.test(text)) return [];
  const codes = new Set<string>();
  for (const line of text.split(/\n/u)) {
    if (!codeContext.test(line) && !/^\s*[\d -]{4,9}\s*$/u.test(line)) continue;
    for (const match of line.matchAll(new RegExp(codeDigits, "gu"))) {
      const digits = match[0].replace(/[- ]/gu, "");
      // A year or a long reference number is not a code.
      if (
        digits.length >= 4 &&
        digits.length <= 8 &&
        !/^(?:19|20)\d{2}$/u.test(digits)
      ) {
        codes.add(match[0]);
      }
    }
  }
  return [...codes];
}

/**
 * The text a model may read: secrets out, and any sign-in code replaced by a note that one is
 * there, so the model can say so and ask, and cannot pass it on unasked.
 */
export function connectorTextShown(value: string, maxLength = 12_000) {
  let shown = value.slice(0, maxLength);
  for (const code of loginCodesIn(shown)) {
    shown = shown.replaceAll(code, "[sign-in code: ask with gmail-read-code]");
  }
  for (const [pattern, replacement] of secretPatterns) {
    shown = shown.replace(pattern, replacement);
  }
  return shown;
}
