import { createHash, createHmac } from "node:crypto";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";

/**
 * Outside production there is no one to protect, and local tools must agree on it. The web app
 * `pnpm dev:telegram` runs beside a development agent is a production process, and is handed this
 * so both hash the same person the same way (decision RH4).
 */
export const developmentSubjectKey = "development-only-subject-key";

class SubjectKeyMissingError extends Error {
  readonly code = "subject.key_missing";

  constructor() {
    super("SUBJECT_HASH_KEY is not set, so no subject can be hashed safely.");
    this.name = "SubjectKeyMissingError";
  }
}

function subjectKey() {
  const key = readEnvironmentVariable("SUBJECT_HASH_KEY");
  if (key) return key;
  if (isProductionEnvironment()) throw new SubjectKeyMissingError();
  return developmentSubjectKey;
}

/**
 * The hash a beta allowlist and a decline record hold, and the same one everywhere, so
 * `pnpm ctl subject-hash` can compute an allowlist entry without anyone pasting a phone
 * number into config. A phone number comes from a small space, so a plain digest of one
 * is a lookup table away from the number. This is keyed, and the key lives in neither
 * the database nor the config, so what they hold cannot be reversed without it.
 */
export function subjectHash(channel: string, externalId: string) {
  return createHmac("sha256", subjectKey())
    .update(`${channel}:${externalId}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * A key for one purpose alone, derived from the subject key (decision OV8). What it keys cannot
 * be joined with a subject hash, or with another purpose's refs, by anyone who holds the rows and
 * not the key.
 */
export function purposeKeyOf(purpose: string) {
  return createHmac("sha256", subjectKey()).update(purpose).digest();
}

/** The purpose the registry's ledger at the model's door keys its digests under (decision PRG266). */
const sessionLedgerPurpose = "registry.session-ledger";

/**
 * What stands in for SESSION_WORDS_KEY outside production, where there is no one to protect. In
 * production it is refused, by the boot check and where the key is read, as every constant of this
 * repository is.
 */
const developmentSessionWordsKey = "development-only-session-words-key";

/**
 * Every constant of this repository a key could be set to: the development subject key and the
 * ledger's own, and the development audit keyring, which deploy/au-host/env-layer.ts carries to
 * a host as base64 of each one's SHA-256 (AH10). Each is known by its text, its bytes
 * and its SHA-256, so no encoding of one passes for a secret.
 */
const repositoryConstants: readonly Buffer[] = [
  developmentSubjectKey,
  developmentSessionWordsKey,
  "development-only-audit-master-key",
  "development-only-audit-signing-key",
].flatMap((constant) => [
  Buffer.from(constant, "utf8"),
  createHash("sha256").update(constant).digest(),
]);

/**
 * The other keys a deployment holds, none of which the ledger's key may be: its own secret, so
 * that the subject key a host carries from development (AH10), or any key a row or a
 * log could ever be checked against, opens no ledger digest.
 */
const otherDeploymentKeys = [
  "SUBJECT_HASH_KEY",
  "BETTER_AUTH_SECRET",
  "SECRET_ENCRYPTION_KEY",
  "SECRET_ENCRYPTION_KEY_PREVIOUS",
  "MESSAGING_SWEEP_SECRET",
  "AUDIT_MASTER_KEY",
  "AUDIT_SIGNING_KEY",
  "OPS_ACCESS_TOKEN",
  "POSTGRES_PASSWORD",
  "BROWSER_POD_SECRET",
  "COMPUTE_POD_SECRET",
  "TELEGRAM_WEBHOOK_SECRET_TOKEN",
] as const;

const hexKey = /^(?:[0-9a-f]{2})+$/iu;
const base64Key = /^[A-Za-z0-9+/]+={0,2}$/u;

/**
 * A key's bytes, as the deploy kit writes one: hex (only hex digits, read as hex whatever their
 * length) or standard base64 that decodes and encodes back to the same text. Undefined for
 * anything else, which production refuses.
 */
function keyBytesOf(value: string): Buffer | undefined {
  const text = value.trim();
  if (/^[0-9a-f]+$/iu.test(text)) {
    return hexKey.test(text) ? Buffer.from(text, "hex") : undefined;
  }
  if (!base64Key.test(text) || text.length % 4 !== 0) return undefined;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? bytes : undefined;
}

/** A value's bytes for a comparison: as a key's when it is written as one, or as its text. */
function comparedBytes(value: string) {
  return keyBytesOf(value) ?? Buffer.from(value.trim(), "utf8");
}

type ReadEnv = (name: string) => string | undefined;

/**
 * What is wrong with a value for SESSION_WORDS_KEY in production, or undefined when nothing is
 * (the convergence cold check on batch 7b, H7): 32 random bytes or more, written as 64 or more hex
 * characters or as standard base64 with both cases of letter, of at least 10 different characters
 * and 16 different bytes, no constant of this repository in any encoding, and no other key the
 * deployment holds (`otherDeploymentKeys`, as text or as the same bytes). The boot check
 * (`deploymentEnvIssues`) and `sessionLedgerKey` both ask it, so a weak or known key stops a
 * server before it digests anything.
 */
export function sessionWordsKeyProblem(
  value: string,
  readEnv: ReadEnv
): string | undefined {
  const text = value.trim();
  const bytes = keyBytesOf(text);
  const known = Buffer.from(text, "utf8");
  if (
    repositoryConstants.some(
      (constant) =>
        constant.equals(known) ||
        (bytes !== undefined && constant.equals(bytes))
    )
  ) {
    return "is a constant of this repository, which anyone with the source has";
  }
  if (bytes === undefined || bytes.length < 32) {
    return "has to be 32 or more random bytes, as 64 or more hex characters or as base64";
  }
  const mixedCase =
    /^[0-9a-f]+$/iu.test(text) || (/[a-z]/u.test(text) && /[A-Z]/u.test(text));
  if (
    !mixedCase ||
    new Set(text.toLowerCase()).size < 10 ||
    new Set(bytes).size < 16
  ) {
    return "has too few different characters to be random bytes";
  }
  const same = otherDeploymentKeys.find((name) => {
    const other = readEnv(name);
    return (
      other !== undefined &&
      other.trim() !== "" &&
      (other.trim() === text || comparedBytes(other).equals(bytes))
    );
  });
  return same === undefined
    ? undefined
    : `is the same as another key this deployment holds (${same}): the ledger's key has to be its own`;
}

class SessionWordsKeyError extends Error {
  readonly code = "session_words.key_refused";

  constructor(problem: string) {
    super(`SESSION_WORDS_KEY ${problem}.`);
    this.name = "SessionWordsKeyError";
  }
}

/**
 * The key the registry's ledger at the model's door digests each paragraph a session is handed
 * under (registry batch 7b, decision PRG266; the convergence cold check, H7): HMAC-SHA-256 of the
 * ledger's purpose under SESSION_WORDS_KEY's bytes alone, a secret of its own that lives in
 * neither the database nor the config and that no other key is or derives, so a ledger row is no
 * unkeyed hash of a person's words, cannot be joined with a subject hash or another purpose's
 * refs, and cannot be recomputed from the development subject key a host carries
 * (AH10). In production it is required, and a weak or known one throws here as at boot
 * (`sessionWordsKeyProblem`); outside production a development constant of its own stands in. The
 * door and the composition's gate each take it from here, so they digest alike.
 */
export function sessionLedgerKey(): Uint8Array {
  const value = readEnvironmentVariable("SESSION_WORDS_KEY");
  if (isProductionEnvironment()) {
    if (value === undefined) {
      throw new SessionWordsKeyError(
        "is not set, so the ledger at the model's door has no key of its own"
      );
    }
    const problem = sessionWordsKeyProblem(value, readEnvironmentVariable);
    if (problem !== undefined) throw new SessionWordsKeyError(problem);
  }
  const key =
    value === undefined
      ? Buffer.from(developmentSessionWordsKey, "utf8")
      : comparedBytes(value);
  return new Uint8Array(
    createHmac("sha256", key).update(sessionLedgerPurpose).digest()
  );
}
