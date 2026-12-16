/**
 * Whose money a routine's run spends (decision CS3). A run used to carry its market and its own
 * trace and no person, so its calls passed no ceiling and landed on nobody's window: routine spend
 * sat outside every daily limit. The schedule's own conversation names them, read under the run's
 * lease the way a proactive message finds its subject (`decideReach`), as the same keyed hash the
 * gate and the meter already use for their turns. A schedule on the older web surface has no such
 * conversation, and runs as it did.
 */
import { channelIdSchema } from "@core/control-plane/types";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { usagePersonRef } from "@shared/identity/usage-ref";
import { subjectHash } from "../messaging/subject";

interface RoutinePerson {
  /** The keyed hash their turns' spend is counted under. Never a number or an id in clear. */
  readonly subject: string;
  /** The same person under the usage purpose key, for the cost row and nothing else (OV27). */
  readonly personRef: string;
  readonly channel: string;
}

export async function routinePerson(
  conversationId: string
): Promise<RoutinePerson | undefined> {
  const row = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  return {
    subject: subjectHash(channel.data, row.externalId),
    personRef: usagePersonRef(row.userId),
    channel: channel.data,
  };
}
