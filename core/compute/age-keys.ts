/**
 * A project's own key pair, written the way age writes X25519 keys (decision HX24): the public key
 * as a lower-case Bech32 string beginning `age1`, which a runner may hold, and the private key as
 * an upper-case one beginning `AGE-SECRET-KEY-1`, which only the app holds, sealed, and hands out
 * for one restore. Re-implemented from the age v1 specification and BIP 173, nothing copied.
 *
 * Pure: strings in and out, and the 32 raw bytes of each key. Making a key needs a random source
 * and the curve, so whoever makes one does that and only encodes it here.
 */
const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const generators = [
  0x3b_6a_57_b2, 0x26_50_8e_6d, 0x1e_a1_19_fa, 0x3d_42_33_dd, 0x2a_14_62_b3,
] as const;

const recipientPrefix = "age";
const identityPrefix = "age-secret-key-";

/** What the curve's keys are: 32 bytes, both halves. */
export const ageKeyBytes = 32;

class AgeKeyError extends Error {
  readonly code = "age.key_invalid";

  constructor() {
    // Never the string itself: a mistyped private key is still most of a private key.
    super("That is not an age X25519 key.");
    this.name = "AgeKeyError";
  }
}

function polymod(values: readonly number[]) {
  let check = 1;
  for (const value of values) {
    const top = check >>> 25;
    check = ((check & 0x1_ff_ff_ff) << 5) ^ value;
    for (const [bit, generator] of generators.entries()) {
      if (((top >>> bit) & 1) === 1) check ^= generator;
    }
  }
  return check;
}

function expandPrefix(prefix: string) {
  // Both prefixes are ASCII, so one code unit is one character.
  const codes = Array.from({ length: prefix.length }, (_, index) =>
    prefix.charCodeAt(index)
  );
  return [
    ...codes.map((code) => code >>> 5),
    0,
    ...codes.map((code) => code & 31),
  ];
}

/** Regroups bits, 8 to 5 with padding, or 5 to 8 where padding must be zero and short. */
function regroup(
  data: readonly number[],
  from: number,
  to: number,
  pad: boolean
): number[] | undefined {
  let accumulator = 0;
  let bits = 0;
  const out: number[] = [];
  const mask = (1 << to) - 1;
  for (const value of data) {
    if (value < 0 || value >>> from !== 0) return undefined;
    accumulator = (accumulator << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((accumulator >>> bits) & mask);
    }
  }
  if (pad) {
    if (bits > 0) out.push((accumulator << (to - bits)) & mask);
  } else if (bits >= from || ((accumulator << (to - bits)) & mask) !== 0) {
    return undefined;
  }
  return out;
}

function encode(prefix: string, bytes: Uint8Array) {
  const words = regroup([...bytes], 8, 5, true) ?? [];
  const check =
    polymod([...expandPrefix(prefix), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map(
    (index) => (check >>> (5 * (5 - index))) & 31
  );
  return `${prefix}1${[...words, ...checksum].map((word) => charset[word]).join("")}`;
}

/** The key bytes in a string, or undefined for any string that is not exactly that kind. */
function decode(text: string, prefix: string) {
  // One case or the other, never both (BIP 173).
  if (text !== text.toLowerCase() && text !== text.toUpperCase())
    return undefined;
  const lower = text.toLowerCase();
  const split = lower.lastIndexOf("1");
  if (split < 1 || lower.slice(0, split) !== prefix) return undefined;
  const words: number[] = [];
  for (const character of lower.slice(split + 1)) {
    const word = charset.indexOf(character);
    if (word === -1) return undefined;
    words.push(word);
  }
  if (words.length < 6) return undefined;
  if (polymod([...expandPrefix(prefix), ...words]) !== 1) return undefined;
  const bytes = regroup(words.slice(0, -6), 5, 8, false);
  return bytes?.length === ageKeyBytes ? Uint8Array.from(bytes) : undefined;
}

/** The public half as age writes it: `age1…`, lower case. */
export function ageRecipientOf(publicKey: Uint8Array) {
  if (publicKey.length !== ageKeyBytes) throw new AgeKeyError();
  return encode(recipientPrefix, publicKey);
}

/** The private half as age writes it: `AGE-SECRET-KEY-1…`, upper case. */
export function ageIdentityOf(secretKey: Uint8Array) {
  if (secretKey.length !== ageKeyBytes) throw new AgeKeyError();
  return encode(identityPrefix, secretKey).toUpperCase();
}

export function publicKeyOfRecipient(recipient: string) {
  // age writes recipients in lower case and reads only those.
  if (recipient !== recipient.toLowerCase()) throw new AgeKeyError();
  const bytes = decode(recipient, recipientPrefix);
  if (!bytes) throw new AgeKeyError();
  return bytes;
}

export function secretKeyOfIdentity(identity: string) {
  const bytes = decode(identity, identityPrefix);
  if (!bytes) throw new AgeKeyError();
  return bytes;
}

export function isAgeRecipient(text: string) {
  try {
    publicKeyOfRecipient(text);
    return true;
  } catch {
    return false;
  }
}
