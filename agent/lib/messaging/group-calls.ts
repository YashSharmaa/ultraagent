/**
 * Whether a one-off model call for a conversation holds a group's words. A group's call stays on
 * the stack's own adapters, never an internal-only stack's own route adapters (BV1), and the gate
 * reads a call that does not say as a group's (MFV3), so a caller states it from here.
 */
import { db } from "@db";
import { groupOfConversation } from "@db/services/groups";

/** A group's conversation, or one nobody can place, which is read as a group's. */
export async function heldAsGroup(conversationId: string): Promise<boolean> {
  const group = await groupOfConversation(db, conversationId).catch(() => ({
    id: "unknown",
  }));
  return group !== undefined;
}
