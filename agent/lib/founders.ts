/**
 * Whether a person is one of the founders this deployment lists in INTERNAL_SUBJECTS, rather than a
 * closed-beta tester who stands at `internal` with them (the founders, 2026-11-24, FD2 and CBT2).
 * The few reads that relax a protection for the founders, or that are theirs alone, ask this
 * through `foundersOnly`, so a tester keeps abuse and safety handling. Unknown is not a founder.
 */
import { createHmac } from "node:crypto";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { identitiesOfAccount } from "@db/services/channel-links";
import { purposeKeyOf, subjectHash } from "@shared/identity/subject-hash";

export function isFounder(subject: string | undefined) {
  return (
    subject !== undefined &&
    productionComposition.internalSubjects().hashes.has(subject)
  );
}

/** The same, for an account, by any channel it is known on. A read that fails is no. */
export async function isFounderAccount(userId: string) {
  const listed = productionComposition.internalSubjects().hashes;
  if (listed.size === 0) return false;
  const identities = await identitiesOfAccount(db, userId).catch(() => []);
  return identities.some(({ channel, externalId }) =>
    listed.has(subjectHash(channel, externalId))
  );
}

/**
 * Which founder an account is, as the operator console names them (the registry design's D1, step
 * 2; decision PRG117): a reference made from the subject hash of their identity INTERNAL_SUBJECTS
 * lists, under a key for this purpose alone (OV8), so it is the same each time they sign in, one
 * founder's is never another's, and it joins with nothing else on record. Undefined for anyone else,
 * and for a read that fails.
 */
export async function founderRefOfAccount(userId: string) {
  const listed = productionComposition.internalSubjects().hashes;
  if (listed.size === 0) return undefined;
  const identities = await identitiesOfAccount(db, userId).catch(() => []);
  const [first] = identities
    .map(({ channel, externalId }) => subjectHash(channel, externalId))
    .filter((hash) => listed.has(hash))
    .toSorted();
  return first === undefined ? undefined : founderRefOf(first);
}

/** The console's reference for one listed subject hash, under the console's own purpose key. */
export function founderRefOf(subject: string) {
  return createHmac("sha256", purposeKeyOf("operator-console-founder-v1"))
    .update(subject)
    .digest("hex")
    .slice(0, 16);
}

/**
 * Whether a console reference (16 hex, as `founderRefOfAccount` makes one) is still a founder's that
 * INTERNAL_SUBJECTS lists, made from the same HMAC over every listed subject hash: a lead's link a
 * founder made from the console gives a place only while they are still listed (WLA2). No for an
 * empty list, and for anything else.
 */
export function isListedFounderRef(ref: string) {
  const listed = productionComposition.internalSubjects().hashes;
  for (const subject of listed) {
    if (founderRefOf(subject) === ref) return true;
  }
  return false;
}
