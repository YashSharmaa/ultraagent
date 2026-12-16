/**
 * age v1 with X25519 recipients, the envelope every project snapshot travels in (decision HX24).
 * Written fresh from the specification at age-encryption.org/v1 on Node's own crypto, nothing
 * copied, and held to the C2SP CCTV test vectors (`compose/tests/age.test.ts`). It reads and
 * writes the binary format only: no armor, no passphrases, no hybrid keys.
 *
 * Anyone with a project's public key can make a file for it, so a file is never trusted for who
 * wrote it, only for being whole: a restore checks what it reads against the manifest and the
 * hash the app recorded when the snapshot was committed.
 *
 * Both directions stream in 64 KiB chunks, so a snapshot never has to fit in memory. A failure
 * is an `AgeError` with a closed code, and never says which key or what was inside.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { KeyObject } from "node:crypto";
import {
  ageIdentityOf,
  ageKeyBytes,
  ageRecipientOf,
  publicKeyOfRecipient,
  secretKeyOfIdentity,
} from "@core/compute/age-keys";

export type AgeErrorCode =
  | "age.header_failure"
  | "age.no_match"
  | "age.hmac_failure"
  | "age.payload_failure";

export class AgeError extends Error {
  readonly code: AgeErrorCode;

  constructor(code: AgeErrorCode) {
    super(
      {
        "age.header_failure": "This is not a well-formed age file.",
        "age.no_match": "This age file is not for this key.",
        "age.hmac_failure": "This age file's header has been changed.",
        "age.payload_failure":
          "This age file's contents are cut short or changed.",
      }[code]
    );
    this.name = "AgeError";
    this.code = code;
  }
}

const intro = "age-encryption.org/v1";
const x25519Label = "age-encryption.org/v1/X25519";
const fileKeyBytes = 16;
const nonceBytes = 16;
const tagBytes = 16;
const chunkBytes = 64 * 1024;
const sealedChunkBytes = chunkBytes + tagBytes;
const columns = 64;
/** Far more than one recipient and some grease ever need, so a stream that never ends a header is refused early. */
const maxHeaderBytes = 64 * 1024;

const pkcs8Prefix = Buffer.from("302e020100300506032b656e04220420", "hex");
const spkiPrefix = Buffer.from("302a300506032b656e032100", "hex");

function privateKeyOf(secret: Uint8Array): KeyObject {
  return createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, secret]),
    format: "der",
    type: "pkcs8",
  });
}

function publicKeyOf(raw: Uint8Array): KeyObject {
  return createPublicKey({
    key: Buffer.concat([spkiPrefix, raw]),
    format: "der",
    type: "spki",
  });
}

function rawPublicOf(privateKey: KeyObject) {
  const der = createPublicKey(privateKey).export({
    format: "der",
    type: "spki",
  });
  return Uint8Array.from(der.subarray(der.length - ageKeyBytes));
}

/** X25519, refusing the all-zero answer a low-order point gives (the specification requires it). */
function sharedSecret(secret: Uint8Array, point: Uint8Array) {
  let shared: Buffer;
  try {
    shared = diffieHellman({
      privateKey: privateKeyOf(secret),
      publicKey: publicKeyOf(point),
    });
  } catch {
    throw new AgeError("age.header_failure");
  }
  if (shared.every((byte) => byte === 0)) {
    throw new AgeError("age.header_failure");
  }
  return shared;
}

function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string) {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, 32));
}

function seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array) {
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, {
    authTagLength: tagBytes,
  });
  return Buffer.concat([
    cipher.update(plaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** Undefined when the tag does not hold. */
function open(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array) {
  if (sealed.length < tagBytes) return undefined;
  const decipher = createDecipheriv("chacha20-poly1305", key, nonce, {
    authTagLength: tagBytes,
  });
  decipher.setAuthTag(sealed.subarray(sealed.length - tagBytes));
  try {
    return Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - tagBytes)),
      decipher.final(),
    ]);
  } catch {
    return undefined;
  }
}

const base64Pattern = /^[A-Za-z0-9+/]*$/u;

function encode64(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64").replace(/=+$/u, "");
}

/** Strict: the standard alphabet, no padding, no space, and canonical, or undefined. */
function decode64(text: string) {
  if (!base64Pattern.test(text) || text.length % 4 === 1) return undefined;
  const bytes = Buffer.from(text, "base64");
  return encode64(bytes) === text ? bytes : undefined;
}

/** A new key pair for a project: the recipient a runner may hold, and the identity it may not. */
export function newAgeKeyPair() {
  const { privateKey } = generateKeyPairSync("x25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  const secret = Uint8Array.from(der.subarray(der.length - ageKeyBytes));
  return {
    recipient: ageRecipientOf(rawPublicOf(privateKey)),
    identity: ageIdentityOf(secret),
  };
}

/** The recipient an identity answers to, so a key pair can be checked against itself. */
export function recipientOfIdentity(identity: string) {
  return ageRecipientOf(
    rawPublicOf(privateKeyOf(secretKeyOfIdentity(identity)))
  );
}

function chunkNonce(counter: number, last: boolean) {
  const nonce = new Uint8Array(12);
  let rest = counter;
  for (let index = 10; index >= 0 && rest > 0; index -= 1) {
    nonce[index] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  nonce[11] = last ? 1 : 0;
  return nonce;
}

function concat(parts: readonly Uint8Array[]) {
  return Buffer.concat(parts);
}

/** The header for one X25519 recipient, its MAC included, and the key for the payload. */
function headerFor(recipient: string) {
  const theirs = publicKeyOfRecipient(recipient);
  const fileKey = randomBytes(fileKeyBytes);
  const ephemeral = randomBytes(ageKeyBytes);
  const share = rawPublicOf(privateKeyOf(ephemeral));
  const wrapKey = hkdf(
    sharedSecret(ephemeral, theirs),
    concat([share, theirs]),
    x25519Label
  );
  const body = seal(wrapKey, new Uint8Array(12), fileKey);
  const covered = `${intro}\n-> X25519 ${encode64(share)}\n${encode64(body)}\n---`;
  const mac = createHmac("sha256", hkdf(fileKey, new Uint8Array(0), "header"))
    .update(covered)
    .digest();
  const nonce = randomBytes(nonceBytes);
  return {
    header: Buffer.from(`${covered} ${encode64(mac)}\n`, "latin1"),
    nonce,
    payloadKey: hkdf(fileKey, nonce, "payload"),
  };
}

/**
 * Encrypts a stream to one recipient. The plaintext is read as it comes and each 64 KiB goes
 * out sealed, so nothing larger than a chunk is ever held.
 */
export async function* encryptTo(
  recipient: string,
  plaintext: AsyncIterable<Uint8Array>
): AsyncGenerator<Uint8Array> {
  const { header, nonce, payloadKey } = headerFor(recipient);
  yield header;
  yield nonce;
  let counter = 0;
  let pending = Buffer.alloc(0);
  for await (const piece of plaintext) {
    pending =
      pending.length === 0 ? Buffer.from(piece) : concat([pending, piece]);
    // A chunk is only known not to be the last once more follows it.
    while (pending.length > chunkBytes) {
      yield seal(
        payloadKey,
        chunkNonce(counter, false),
        pending.subarray(0, chunkBytes)
      );
      counter += 1;
      pending = pending.subarray(chunkBytes);
    }
  }
  yield seal(payloadKey, chunkNonce(counter, true), pending);
}

interface Stanza {
  readonly args: readonly string[];
  readonly body: Uint8Array;
}

/** One argument: printable ASCII, at least one character. The header is ASCII by then. */
function isVisible(text: string) {
  if (text.length === 0) return false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

/** The header's stanzas, and the bytes its MAC covers, or a header failure. */
function parseHeader(text: string) {
  const lines = text.split("\n");
  // The text ends with the MAC line's newline, so the last split piece is empty.
  if (lines.at(-1) !== "") throw new AgeError("age.header_failure");
  lines.pop();
  if (lines[0] !== intro) throw new AgeError("age.header_failure");
  const stanzas: Stanza[] = [];
  let index = 1;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.startsWith("---")) break;
    if (!line.startsWith("-> ")) throw new AgeError("age.header_failure");
    const args = line.slice(3).split(" ");
    if (!args.every(isVisible)) throw new AgeError("age.header_failure");
    index += 1;
    const bodyLines: string[] = [];
    for (;;) {
      const bodyLine = lines[index];
      if (bodyLine === undefined || bodyLine.length > columns) {
        throw new AgeError("age.header_failure");
      }
      bodyLines.push(bodyLine);
      index += 1;
      if (bodyLine.length < columns) break;
    }
    const body = decode64(bodyLines.join(""));
    if (!body) throw new AgeError("age.header_failure");
    stanzas.push({ args, body });
  }
  const macLine = lines[index];
  if (
    stanzas.length === 0 ||
    macLine === undefined ||
    index !== lines.length - 1
  ) {
    throw new AgeError("age.header_failure");
  }
  if (!macLine.startsWith("--- ")) throw new AgeError("age.header_failure");
  const mac = decode64(macLine.slice(4));
  if (mac?.length !== 32) throw new AgeError("age.header_failure");
  const coveredLength = text.length - macLine.length - 1 + 3;
  return { stanzas, mac, covered: text.slice(0, coveredLength) };
}

function unwrap(stanzas: readonly Stanza[], identity: string) {
  const secret = secretKeyOfIdentity(identity);
  const ours = rawPublicOf(privateKeyOf(secret));
  for (const stanza of stanzas) {
    if (stanza.args[0] !== "X25519") continue;
    const share =
      stanza.args.length === 2 ? decode64(stanza.args[1] ?? "") : undefined;
    if (
      share?.length !== ageKeyBytes ||
      stanza.body.length !== fileKeyBytes + tagBytes
    ) {
      throw new AgeError("age.header_failure");
    }
    const wrapKey = hkdf(
      sharedSecret(secret, share),
      concat([share, ours]),
      x25519Label
    );
    const fileKey = open(wrapKey, new Uint8Array(12), stanza.body);
    if (fileKey) return fileKey;
  }
  throw new AgeError("age.no_match");
}

/**
 * Decrypts a stream with one identity. Plaintext is released one authenticated chunk at a time,
 * so a reader sees nothing that was not sealed by whoever had the file key, and a stream cut or
 * changed anywhere ends in a payload failure after what came before it.
 */
export async function* decryptWith(
  identity: string,
  ciphertext: AsyncIterable<Uint8Array>
): AsyncGenerator<Uint8Array> {
  const source = ciphertext[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  /** Reads on until `want` bytes are pending or the stream ends, and says which. */
  const fill = async (want: number) => {
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read one piece at a time, in order. */
    while (pending.length < want) {
      const next = await source.next();
      if (next.done) return false;
      pending =
        pending.length === 0
          ? Buffer.from(next.value)
          : concat([pending, next.value]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return true;
  };

  // The header ends at the first line that starts "---", and its newline.
  let headerEnd = -1;
  /* oxlint-disable eslint/no-await-in-loop -- The header arrives a piece at a time. */
  for (;;) {
    const marker = pending.indexOf("\n---");
    if (marker !== -1) {
      const newline = pending.indexOf("\n", marker + 1);
      if (newline !== -1) {
        headerEnd = newline + 1;
        break;
      }
    }
    if (pending.length > maxHeaderBytes || !(await fill(pending.length + 1))) {
      throw new AgeError("age.header_failure");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const headerBytes = pending.subarray(0, headerEnd);
  if (headerBytes.some((byte) => byte > 0x7f || byte === 0x0d)) {
    throw new AgeError("age.header_failure");
  }
  const { stanzas, mac, covered } = parseHeader(headerBytes.toString("latin1"));
  const fileKey = unwrap(stanzas, identity);
  const expected = createHmac(
    "sha256",
    hkdf(fileKey, new Uint8Array(0), "header")
  )
    .update(covered, "latin1")
    .digest();
  if (!timingSafeEqual(expected, mac)) throw new AgeError("age.hmac_failure");
  pending = pending.subarray(headerEnd);

  if (!(await fill(nonceBytes))) throw new AgeError("age.header_failure");
  const payloadKey = hkdf(fileKey, pending.subarray(0, nonceBytes), "payload");
  pending = pending.subarray(nonceBytes);

  let counter = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each chunk is opened before the next is read. */
  for (;;) {
    await fill(sealedChunkBytes);
    if (pending.length >= sealedChunkBytes) {
      // A whole chunk: a middle one, or a last one that happens to be full.
      const chunk = pending.subarray(0, sealedChunkBytes);
      pending = pending.subarray(sealedChunkBytes);
      const middle = open(payloadKey, chunkNonce(counter, false), chunk);
      if (middle) {
        yield middle;
        counter += 1;
        continue;
      }
      const last = open(payloadKey, chunkNonce(counter, true), chunk);
      if (!last) throw new AgeError("age.payload_failure");
      yield last;
      // Nothing may follow the last chunk.
      if (pending.length > 0 || (await fill(1)))
        throw new AgeError("age.payload_failure");
      return;
    }
    // The stream ended part-way into a chunk, so this one is the last. It may be empty only when
    // it is the only one, and a stream that ends between chunks was cut short.
    if (pending.length === 0 || (pending.length === tagBytes && counter > 0)) {
      throw new AgeError("age.payload_failure");
    }
    const last = open(payloadKey, chunkNonce(counter, true), pending);
    if (!last) throw new AgeError("age.payload_failure");
    if (last.length > 0) yield last;
    return;
  }
  /* oxlint-enable eslint/no-await-in-loop */
}
