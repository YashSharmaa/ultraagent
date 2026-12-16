/**
 * The pseudonyms the usage counts and the cost ledger's person column are keyed by (decisions
 * OV8 and OV27), under a key derived for this purpose alone: `HMAC(SUBJECT_HASH_KEY, "usage-v1")`.
 *
 * - An identity's ref is that key over its subject hash, so a cost row that carries only a subject
 *   can be told which usage identity it is, where a subject hash is all there is.
 * - A person's ref is that key over their account's user id. Someone on Telegram and iMessage is
 *   one account after a link, so they are one person, not two cheaper ones.
 *
 * Both are pseudonymous, not anonymous: whoever holds the key can recompute them. They are personal
 * data, read only by the jobs and `ops_person_reader`, and never shown: a view shows an alias.
 */
import { createHmac } from "node:crypto";
import { purposeKeyOf } from "./subject-hash";

const usagePurpose = "usage-v1";

function usageRef(input: string) {
  return createHmac("sha256", purposeKeyOf(usagePurpose))
    .update(input)
    .digest("hex")
    .slice(0, 32);
}

/** One channel identity, from the subject hash its channel and id give. */
export function usageIdentityRef(subjectHash: string) {
  return usageRef(`identity:${subjectHash}`);
}

/** One person: the account a channel identity belongs to, after any link. */
export function usagePersonRef(userId: string) {
  return usageRef(`person:${userId}`);
}

/** The user id a session's principal names, as the door and a worker both set it. */
export function userIdOfPrincipal(principalId: string | undefined) {
  const prefix = "better-auth:";
  return principalId?.startsWith(prefix) && principalId.length > prefix.length
    ? principalId.slice(prefix.length)
    : undefined;
}
