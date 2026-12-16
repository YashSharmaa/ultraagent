/**
 * What this process holds of a person's reads goes (decision SXS2-S1-1), under every hash they are
 * known by, since each turn keeps its reads under its own chat's: on a forget every kind, on a
 * disconnect their calendar's and mail's, on a mailbox's push their mail's. A list of their chats
 * that cannot be read still leaves the hashes the caller knows, which go all the same. Never
 * throws: a drop must never be why a forget, a disconnect or a push did not go on.
 */
import { productionComposition } from "@compose/production";
import type {
  HeldConnection,
  HeldDropReason,
} from "@core/speed/speculation/counts";
import { db } from "@db";
import { identitiesOfAccount } from "@db/services/channel-links";
import { subjectHash } from "@agent/lib/messaging/subject";
import { logFailure } from "@agent/lib/messaging/trace";

export async function dropHeldReadsOf(input: {
  readonly userId: string;
  /** Hashes the caller already holds for them, which go whatever the list of chats says. */
  readonly known?: readonly (string | undefined)[];
  readonly why: HeldDropReason;
  /** Only these connections' reads; every kind where left out. */
  readonly only?: readonly HeldConnection[];
}) {
  const subjects = new Set(
    (input.known ?? []).flatMap((known) =>
      known === undefined || known === "" ? [] : [known]
    )
  );
  try {
    for (const identity of await identitiesOfAccount(db, input.userId)) {
      subjects.add(subjectHash(identity.channel, identity.externalId));
    }
  } catch (cause) {
    logFailure("held reads drop", cause);
  }
  for (const subject of subjects) {
    try {
      productionComposition.forgetResearchOf(subject, input.why, input.only);
    } catch (cause) {
      logFailure("held reads drop", cause);
    }
  }
}
