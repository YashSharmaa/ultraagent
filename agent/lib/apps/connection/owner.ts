/**
 * The id the connection service knows a person by (plan section 1.3). The service's guidance is
 * an id that never changes, is never an e-mail address, and is never shared; and since it keeps
 * this id even with zero retention on, ours is opaque too: `u_` and a keyed hash of our own user
 * id, under a key derived for this purpose alone, so nobody holding the service's records and
 * not our key can tie it to a person, a number or another of our hashes. It is stored on every
 * row it was used for, so forgetting reaches it even after the key behind it has changed.
 */
import { createHmac } from "node:crypto";
import { purposeKeyOf } from "@shared/identity/subject-hash";

export function appOwnerRefOf(userId: string) {
  const digest = createHmac("sha256", purposeKeyOf("app-owner"))
    .update(userId)
    .digest("hex");
  return `u_${digest}`;
}
