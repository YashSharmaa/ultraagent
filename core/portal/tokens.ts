/**
 * The two tags that tie a message to a visit of the sign-up page (design 1.3, critic A5), and the
 * team pass. A Telegram start token, `go_` and 44 characters, fits the 64 that Telegram allows and
 * uses only its safe characters. A six-character reference, "Hi Agent! (ref K7QF2M)", goes in a
 * pre-filled iMessage: a tag that links the message to the page, never a code to type, so nothing
 * here teaches anyone to send a code in chat. Pure: the nonce comes from whoever holds a random
 * source, and the MAC from whoever holds the key, both named here only by their layout.
 */

const startPrefix = "go_";
/** A nonce of 12 random bytes, in base64url. */
const nonceChars = 16;
/** The minute it runs out, since the epoch, in base 36. Six digits last until the year 5000. */
const expiryChars = 6;
/** The first 16 bytes of an HMAC-SHA256, in base64url. */
const macChars = 22;
export const startTokenLength =
  startPrefix.length + nonceChars + expiryChars + macChars;
/** Telegram's own limit on a start parameter. */
export const startParameterMax = 64;

const base64url = /^[A-Za-z0-9_-]+$/u;
const base36 = /^[0-9a-z]+$/u;

export interface StartToken {
  readonly nonce: string;
  /** Epoch ms of the minute it runs out. */
  readonly expiresAt: number;
  readonly mac: string;
}

/** What the MAC is taken over, so the signer and the reader agree. */
export function startMacInput(nonce: string, expiresAt: number) {
  return `portal-start\u0000${nonce}\u0000${expiryOf(expiresAt)}`;
}

function expiryOf(expiresAt: number) {
  return Math.ceil(expiresAt / 60_000)
    .toString(36)
    .padStart(expiryChars, "0");
}

export function startTokenOf(token: StartToken) {
  return `${startPrefix}${token.nonce}${expiryOf(token.expiresAt)}${token.mac}`;
}

/** The parts of a whole, well-formed token, or nothing. Says nothing about whether it is ours. */
export function readStartToken(text: string): StartToken | undefined {
  if (text.length !== startTokenLength || !text.startsWith(startPrefix)) {
    return undefined;
  }
  const body = text.slice(startPrefix.length);
  const nonce = body.slice(0, nonceChars);
  const expiry = body.slice(nonceChars, nonceChars + expiryChars);
  const mac = body.slice(nonceChars + expiryChars);
  if (!base64url.test(nonce) || !base64url.test(mac) || !base36.test(expiry)) {
    return undefined;
  }
  return { nonce, expiresAt: Number.parseInt(expiry, 36) * 60_000, mac };
}

/** A start token arriving as Telegram's `/start go_…`, alone on the message. */
const startCommand = /^\/start(?:@\w+)?\s+(go_[A-Za-z0-9_-]{1,61})\s*$/u;

export function startTokenIn(text: string) {
  const token = startCommand.exec(text.trim())?.[1];
  return token !== undefined && readStartToken(token) !== undefined
    ? token
    : undefined;
}

/** The invite alphabet, in capitals: no 0, O, 1, I or L, so nobody misreads one. */
const refAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const refLength = 6;
const refDigits = "23456789";

/**
 * A reference from six bytes of a digest. Always at least one digit, so it never reads as a word,
 * and so `refIn` can tell it from one.
 */
export function refCodeOf(bytes: Uint8Array) {
  const chars = Array.from({ length: refLength }, (_, at) => {
    const byte = bytes[at] ?? 0;
    return refAlphabet[byte % refAlphabet.length] ?? "A";
  });
  if (!chars.some((char) => refDigits.includes(char))) {
    chars[refLength - 1] = refDigits[(bytes[0] ?? 0) % refDigits.length] ?? "2";
  }
  return chars.join("");
}

const refPattern = new RegExp(
  `(?:^|[^A-Za-z0-9])ref[\\s:#.-]*([${refAlphabet}${refAlphabet.toLowerCase()}]{${String(refLength)}})(?![A-Za-z0-9])`,
  "u"
);

/**
 * The reference a message holds, anywhere in it and in any case: "Hi Agent! (ref K7QF2M)", or a
 * person retyping it as "ref k7qf2m". Only after "ref", so no ordinary word is ever read as one.
 */
export function refIn(text: string | undefined) {
  if (text === undefined) return undefined;
  const found = refPattern.exec(text)?.[1]?.toUpperCase();
  if (found === undefined) return undefined;
  return /[2-9]/u.test(found) ? found : undefined;
}

/** A founder's team pass (design 1.10): when it runs out, and its MAC, with no one named in it. */
export function passMacInput(expiresAt: number) {
  return `portal-pass\u0000${expiryOf(expiresAt)}`;
}

export function passTokenOf(expiresAt: number, mac: string) {
  return `${expiryOf(expiresAt)}${mac}`;
}

export function readPassToken(text: string | undefined) {
  if (text?.length !== expiryChars + macChars) return undefined;
  const expiry = text.slice(0, expiryChars);
  const mac = text.slice(expiryChars);
  if (!base36.test(expiry) || !base64url.test(mac)) return undefined;
  return { expiresAt: Number.parseInt(expiry, 36) * 60_000, mac };
}
