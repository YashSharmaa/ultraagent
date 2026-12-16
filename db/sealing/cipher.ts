/**
 * Fields kept sealed at rest, in our own code (decisions DAR1 to DAR12): the transcript and what we
 * keep from someone's mail are written to the database only as AES-256-GCM ciphertext, so a copy
 * of the database's disk, a dump or a backup holds none of their words.
 *
 * - **The key.** One of its own for each field, derived (HKDF-SHA256) from the deployment's
 *   `SECRET_ENCRYPTION_KEY`, read through the env module, so no field's key opens another's and no
 *   new secret has to be given to a deployment. Outside production only, a process given none uses
 *   local development's own default (`localSecretEncryptionKey`); a production process given none
 *   seals nothing and stores nothing (`FieldKeyMissingError`).
 * - **Every value its own nonce.** 96 random bits for each value written, never a counter, so two
 *   copies of the same words never look alike, and the field's name and the key's id are bound in
 *   as associated data, so a value moved to another field does not open there.
 * - **Versioned, so the key can rotate.** A sealed value names the key that sealed it:
 *   `sf1.<key id>.<nonce>.<ciphertext and tag>` (base64url; the key id is 8 hex of a keyed digest
 *   of the key, never the key). It opens under `SECRET_ENCRYPTION_KEY` or, during a rotation,
 *   `SECRET_ENCRYPTION_KEY_PREVIOUS`, and the pass in `db/services/fields-at-rest.ts` seals it again
 *   under the current one.
 * - **Fail closed.** A value in that form that no key opens is never shown as words: reading it
 *   throws (`FieldUnopenedError`), naming the field and the key id, never the value. A value not in
 *   that form was written before sealing began, in the clear, and is read as it is until the pass
 *   seals it in place.
 *
 * What is sealed is the list below, each a column in `db/schema/` built with `db/sealing/columns.ts`.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";
import {
  localSecretEncryptionKey,
  secretEncryptionKeySchema,
} from "@shared/environment/secret-key";

/** Every field kept sealed, as `<table>.<column>`: the name a value is bound to. */
export const sealedFields = [
  // The transcript, both ways: what they said, and what we said back, which is often what we read
  // from their mail.
  "conversation_messages.body",
  "conversation_messages.cut_at",
  "conversation_messages.offer",
  "conversation_messages.deferred",
  // What other people said in a group, kept for the group's hours.
  "group_context.body",
  "group_context.sender_label",
  // The work desk: our line about each thread (an email's summary), the drafts we wrote, and how
  // they write, learnt from their own sent mail.
  "work_cards.card",
  "work_drafts.to",
  "work_drafts.cc",
  "work_drafts.subject",
  "work_drafts.body",
  "work_style_notes.note",
  // What the agent's own address filed from their mail, and the subject of a mail sent for them.
  "filed_items.facts",
  "agent_mail_sent.subject",
] as const;
export type SealedField = (typeof sealedFields)[number];

/** The form's mark: field seals, version 1. */
const format = "sf1";
/** The whole of a sealed value. A nonce is 12 bytes; the ciphertext ends in its 16-byte tag. */
const sealedForm =
  /^sf1\.(?<keyId>[0-9a-f]{8})\.(?<nonce>[A-Za-z0-9_-]{16})\.(?<sealed>[A-Za-z0-9_-]{22,})$/u;
const nonceBytes = 12;
const tagBytes = 16;

/** The deployment's keys, base64: the one in use, and the one before it during a rotation. */
export interface FieldKeys {
  readonly current: string;
  readonly previous?: string | undefined;
}

export class FieldKeyMissingError extends Error {
  readonly code = "fields.key_missing";

  constructor(reason: string) {
    super(`No field can be sealed or opened: ${reason}`);
    this.name = "FieldKeyMissingError";
  }
}

/** A sealed value that none of the keys opens. Never its words: the field and the key's id. */
export class FieldUnopenedError extends Error {
  readonly code = "fields.unopened";

  constructor(
    readonly field: string,
    readonly keyId: string
  ) {
    super(
      `A value in ${field} is sealed under key ${keyId}, and no key given opens it.`
    );
    this.name = "FieldUnopenedError";
  }
}

/** Keys already checked in this process, so a read of many rows checks each once. */
const checkedKeys = new Map<string, FieldKeys>();

/** Each key checked as the vault's are: base64 of exactly 32 bytes. */
export function fieldKeysOf(
  current: string | undefined,
  previous: string | undefined
): FieldKeys {
  if (current === undefined || current.trim() === "") {
    throw new FieldKeyMissingError("SECRET_ENCRYPTION_KEY is not set.");
  }
  const before =
    previous === undefined || previous.trim() === "" ? undefined : previous;
  const name = `${current}\u0000${before ?? ""}`;
  const known = checkedKeys.get(name);
  if (known) return known;
  if (!secretEncryptionKeySchema.safeParse(current).success) {
    throw new FieldKeyMissingError(
      "SECRET_ENCRYPTION_KEY is not a base64 32-byte key."
    );
  }
  if (
    before !== undefined &&
    !secretEncryptionKeySchema.safeParse(before).success
  ) {
    throw new FieldKeyMissingError(
      "SECRET_ENCRYPTION_KEY_PREVIOUS is not a base64 32-byte key."
    );
  }
  const keys =
    before === undefined ? { current } : { current, previous: before };
  checkedKeys.set(name, keys);
  return keys;
}

/**
 * This process's keys, read through the env module each time, so a rotation is the next start's.
 * Outside production, with none set, local development's default, as `env.ts` gives it.
 */
export function deploymentFieldKeys(): FieldKeys {
  const current =
    readEnvironmentVariable("SECRET_ENCRYPTION_KEY") ??
    (isProductionEnvironment() ? undefined : localSecretEncryptionKey);
  return fieldKeysOf(
    current,
    readEnvironmentVariable("SECRET_ENCRYPTION_KEY_PREVIOUS")
  );
}

/** Each key's derived keys, so the digest is worked out once per key and field in a process. */
const derived = new Map<string, Buffer>();

function derive(key: string, label: string) {
  const name = `${key}\u0000${label}`;
  const known = derived.get(name);
  if (known) return known;
  const made = Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(key, "base64"),
      Buffer.alloc(0),
      `field-seal/${format}/${label}`,
      32
    )
  );
  derived.set(name, made);
  return made;
}

const keyIds = new Map<string, string>();

/** The id a sealed value names its key by: 8 hex of a keyed digest, which says nothing of the key. */
export function fieldKeyIdOf(key: string) {
  const known = keyIds.get(key);
  if (known) return known;
  const id = createHmac("sha256", Buffer.from(key, "base64"))
    .update(`field-seal/${format}/key-id`)
    .digest("hex")
    .slice(0, 8);
  keyIds.set(key, id);
  return id;
}

function associated(keyId: string, field: SealedField) {
  return Buffer.from(`${format}|${keyId}|${field}`, "utf8");
}

/** Whether a stored value is in the sealed form (not whether any key opens it). */
export function isSealedValue(stored: string) {
  return sealedForm.test(stored);
}

/** The id of the key a stored value is sealed under, or undefined for a value in the clear. */
export function sealedKeyIdOf(stored: string) {
  return sealedForm.exec(stored)?.groups?.keyId;
}

/** Words sealed under the current key, with a nonce of their own. */
export function sealFieldWith(
  keys: FieldKeys,
  field: SealedField,
  plain: string
) {
  const keyId = fieldKeyIdOf(keys.current);
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv(
    "aes-256-gcm",
    derive(keys.current, field),
    nonce,
    {
      authTagLength: tagBytes,
    }
  );
  cipher.setAAD(associated(keyId, field));
  const sealed = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return [
    format,
    keyId,
    nonce.toString("base64url"),
    sealed.toString("base64url"),
  ].join(".");
}

function openUnder(key: string, field: SealedField, stored: RegExpExecArray) {
  const { keyId = "", nonce = "", sealed = "" } = stored.groups ?? {};
  const bytes = Buffer.from(sealed, "base64url");
  if (bytes.length < tagBytes) return undefined;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      derive(key, field),
      Buffer.from(nonce, "base64url"),
      // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
      { authTagLength: tagBytes }
    );
    decipher.setAAD(associated(keyId, field));
    decipher.setAuthTag(bytes.subarray(bytes.length - tagBytes));
    return Buffer.concat([
      decipher.update(bytes.subarray(0, bytes.length - tagBytes)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Not this key's, or not this field's, or changed since it was sealed.
    return undefined;
  }
}

/**
 * A stored value's words: opened under whichever given key it names, or as it is for a value in
 * the clear from before sealing began. A sealed value no key opens throws, and is never words.
 */
export function openFieldWith(
  keys: FieldKeys,
  field: SealedField,
  stored: string
) {
  const match = sealedForm.exec(stored);
  if (!match) return stored;
  const keyId = match.groups?.keyId ?? "";
  for (const key of [keys.current, keys.previous]) {
    if (key === undefined || fieldKeyIdOf(key) !== keyId) continue;
    const opened = openUnder(key, field, match);
    if (opened !== undefined) return opened;
  }
  throw new FieldUnopenedError(field, keyId);
}

/**
 * Where a stored value stands against these keys, without opening it: in the clear, sealed under
 * the current key, under the previous one, or under neither (a key this deployment no longer has).
 */
export function sealStateOf(keys: FieldKeys, stored: string) {
  const keyId = sealedKeyIdOf(stored);
  if (keyId === undefined) return "clear" as const;
  if (keyId === fieldKeyIdOf(keys.current)) return "current" as const;
  if (keys.previous !== undefined && keyId === fieldKeyIdOf(keys.previous)) {
    return "previous" as const;
  }
  return "unknown" as const;
}
