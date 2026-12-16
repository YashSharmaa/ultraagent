/**
 * The keys behind the ledger, none of which is in the database. A master key outside it wraps
 * each person's hash and data keys inside it, so a copy of the database alone can neither
 * test a guess against a hash nor read a detail, and destroying one person's row leaves their
 * rows linked to nobody. The private half of the signing key only ever signs checkpoints and
 * deletion receipts, and an independent verifier needs the public half alone.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

export function sha256Hex(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

export interface SubjectKeys {
  readonly hash: Buffer;
  readonly data: Buffer;
}

export interface AuditKeyring {
  readonly master: Buffer;
  /** Absent means this process can verify and cannot sign. */
  readonly signingKey?: KeyObject | undefined;
  readonly verifyKey?: KeyObject | undefined;
  readonly keyId?: string | undefined;
}

const masterBytes = 32;
const refHexChars = 32;
/** What a trace's hashes are keyed by moves on after this, so links die with the trace. */
const tracePepperMs = 35 * 24 * 60 * 60 * 1000;

/** Where a raw Ed25519 seed goes in a PKCS8 document. */
const ed25519Pkcs8Prefix = Buffer.from(
  "302e020100300506032b657004220420",
  "hex"
);

function ed25519FromSeed(seed: Buffer) {
  return createPrivateKey({
    key: Buffer.concat([ed25519Pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
}

function keyIdOf(publicKey: KeyObject) {
  return sha256Hex(
    publicKey.export({ format: "der", type: "spki" }).toString("hex")
  ).slice(0, 16);
}

function decodeBase64(value: string) {
  return Buffer.from(value, "base64");
}

const developmentMaster = () =>
  createHash("sha256").update("development-only-audit-master-key").digest();
const developmentSeed = () =>
  createHash("sha256").update("development-only-audit-signing-key").digest();

/** Outside production there is no one to protect, and local tools must agree on it. */
function developmentKeyring(): AuditKeyring {
  const master = developmentMaster();
  const signingKey = ed25519FromSeed(developmentSeed());
  const verifyKey = createPublicKey(signingKey);
  return { master, signingKey, verifyKey, keyId: keyIdOf(verifyKey) };
}

/**
 * The same development keyring as the three variables a production process reads, for the web
 * app `pnpm dev:telegram` runs beside a development agent (decision RH4): a `next start` is
 * production, and its ledger rows have to land on the agent's own chain. Never for a deployment.
 */
export function developmentKeyringEnv() {
  const verifyKey = createPublicKey(ed25519FromSeed(developmentSeed()));
  return {
    AUDIT_MASTER_KEY: developmentMaster().toString("base64"),
    AUDIT_SIGNING_KEY: developmentSeed().toString("base64"),
    AUDIT_VERIFY_KEY: verifyKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  };
}

export interface KeyringReading {
  readonly keyring: AuditKeyring | undefined;
  /** Names and shapes. A key's value never appears here. */
  readonly issues: readonly string[];
}

/**
 * `AUDIT_MASTER_KEY` is base64 for 32 random bytes. `AUDIT_SIGNING_KEY` is base64 for a
 * 32-byte seed. `AUDIT_VERIFY_KEY` is the public half, base64 DER SPKI, and it is what
 * a verifier pins, so a signature by anyone else's key fails however good it looks.
 */
export function readAuditKeyring(
  readEnv: (name: string) => string | undefined,
  production: boolean
): KeyringReading {
  const masterText = readEnv("AUDIT_MASTER_KEY");
  const signingText = readEnv("AUDIT_SIGNING_KEY");
  const verifyText = readEnv("AUDIT_VERIFY_KEY");
  if (!masterText && !signingText && !verifyText && !production) {
    return { keyring: developmentKeyring(), issues: [] };
  }
  const issues: string[] = [];
  const master = masterText ? decodeBase64(masterText) : undefined;
  if (master?.length !== masterBytes) {
    issues.push("AUDIT_MASTER_KEY must be base64 for 32 bytes.");
  }
  let signingKey: KeyObject | undefined;
  if (signingText) {
    const seed = decodeBase64(signingText);
    if (seed.length === masterBytes) signingKey = ed25519FromSeed(seed);
    else issues.push("AUDIT_SIGNING_KEY must be base64 for a 32-byte seed.");
  } else if (production) {
    issues.push("AUDIT_SIGNING_KEY must be set in production.");
  }
  let verifyKey = signingKey ? createPublicKey(signingKey) : undefined;
  if (verifyText) {
    try {
      verifyKey = createPublicKey({
        key: decodeBase64(verifyText),
        format: "der",
        type: "spki",
      });
    } catch {
      issues.push("AUDIT_VERIFY_KEY must be base64 for a DER public key.");
    }
  }
  return master?.length === masterBytes
    ? {
        keyring: {
          master,
          signingKey,
          verifyKey,
          keyId: verifyKey ? keyIdOf(verifyKey) : undefined,
        },
        issues,
      }
    : { keyring: undefined, issues };
}

function derived(master: Buffer, purpose: string) {
  return createHmac("sha256", master).update(purpose).digest();
}

/**
 * What ties a person's hash to their random id, with a key the database does not hold. Without
 * it someone with the database could swap two rows of `audit_subjects`, and one person would
 * hear another's record as their own, with every chain still whole.
 */
export function subjectLinkOf(
  keyring: AuditKeyring,
  subjectHash: string,
  subjectId: string
) {
  return createHmac("sha256", derived(keyring.master, "subject-link"))
    .update(`${subjectHash}\n${subjectId}`)
    .digest("hex");
}

/** A keyed hash, short enough to read and long enough not to collide. */
export function keyedRef(key: Buffer, kind: string, value: string) {
  return createHmac("sha256", key)
    .update(`${kind}\n${value}`)
    .digest("hex")
    .slice(0, refHexChars);
}

/** What refs on the system's own chains are keyed by. */
export function systemRefKey(keyring: AuditKeyring) {
  return derived(keyring.master, "system-refs");
}

/** A ref that stops meaning anything when the period rolls over. */
export function rotatingRef(
  keyring: AuditKeyring,
  kind: string,
  value: string,
  now: number,
  periodMs = tracePepperMs
) {
  const epoch = Math.floor(now / periodMs);
  return keyedRef(
    derived(keyring.master, `rotating:${String(periodMs)}:${String(epoch)}`),
    kind,
    value
  );
}

function seal(key: Buffer, plaintext: Buffer, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function open(key: Buffer, sealed: string, context: string) {
  const bytes = Buffer.from(sealed, "base64");
  // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

export function newSubjectKeys(): SubjectKeys {
  return { hash: randomBytes(32), data: randomBytes(32) };
}

export function wrapSubjectKeys(
  keyring: AuditKeyring,
  subjectId: string,
  keys: SubjectKeys
) {
  return seal(
    derived(keyring.master, "subject-key-wrap"),
    Buffer.concat([keys.hash, keys.data]),
    subjectId
  );
}

export function unwrapSubjectKeys(
  keyring: AuditKeyring,
  subjectId: string,
  wrapped: string
): SubjectKeys {
  const plain = open(
    derived(keyring.master, "subject-key-wrap"),
    wrapped,
    subjectId
  );
  return { hash: plain.subarray(0, 32), data: plain.subarray(32) };
}

export function sealDetail(dataKey: Buffer, eventId: string, text: string) {
  return seal(dataKey, Buffer.from(text), eventId);
}

export function openDetail(dataKey: Buffer, eventId: string, sealed: string) {
  return open(dataKey, sealed, eventId).toString("utf8");
}

export function newDetailSalt() {
  return randomBytes(16).toString("hex");
}

/** A commitment that says nothing about the detail once the salt is gone. */
export function detailCommitOf(salt: string, canonicalDetail: string) {
  return sha256Hex(`${salt}\n${canonicalDetail}`);
}

/**
 * A signature under the same key as a checkpoint's. What a receipt signs starts with its own
 * prefix, so neither can be taken for the other, and only the public half checks either.
 */
export function signReceipt(keyring: AuditKeyring, signedText: string) {
  return signCheckpoint(keyring, signedText);
}

export function signCheckpoint(keyring: AuditKeyring, text: string) {
  if (!keyring.signingKey) {
    throw new Error("No signing key is available here.");
  }
  return sign(null, Buffer.from(text), keyring.signingKey).toString("base64");
}

export function checkpointSignatureValid(
  keyring: AuditKeyring,
  text: string,
  signature: string
) {
  if (!keyring.verifyKey) return false;
  try {
    return verify(
      null,
      Buffer.from(text),
      keyring.verifyKey,
      Buffer.from(signature, "base64")
    );
  } catch {
    return false;
  }
}
