/**
 * Whether a person's conversation holds what something nobody here wrote said, as the taint gate
 * reads it: a turn its session still holds carries the tag (`taint.ts` writes it). Its own module, so
 * work a turn starts can ask without pulling in the gate and the worker it calls (decision FC6).
 */
import { db } from "@db";
import { turnTagsInContext } from "@db/services/messaging";

/** The tag a turn carries once someone else's words are in it. */
export const untrustedTag = "untrusted";

/** Whether the session of this conversation has read something nobody here wrote. */
export async function conversationHasRead(conversationId: string) {
  const rows = await turnTagsInContext(db, conversationId);
  return rows.some((row) => row.tags[untrustedTag] !== undefined);
}
