/**
 * A keyed hash kept beside a sealed field where a lookup needs equality (decision DAR4): the field's
 * words stay sealed, and the database can still find the rows whose value equals one asked for. It
 * is keyed by a purpose key of its own from `SUBJECT_HASH_KEY`, which neither the database nor its
 * backups hold, so a guessed value cannot be checked against it without that key, and it does not
 * change when `SECRET_ENCRYPTION_KEY` rotates. A hash only narrows a lookup: the caller still
 * compares the opened value itself.
 */
import { createHmac } from "node:crypto";
import { purposeKeyOf } from "@shared/identity/subject-hash";

/** The lookups that need one, each its own purpose, so one field's hashes join no other's. */
type LookupField = "filed_items.reference";

export function lookupHashOf(field: LookupField, value: string) {
  return createHmac("sha256", purposeKeyOf(`field-lookup:${field}`))
    .update(value)
    .digest("hex")
    .slice(0, 32);
}
