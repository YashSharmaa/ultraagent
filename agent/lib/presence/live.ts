/**
 * The presence store, fed by a person's live share (wave 8, 8F from 8E; decisions LOC1 and LOC2).
 * 6B's fix keeps a move out of every turn (F-1, LM8); here the same move also becomes the person's
 * newest point, wherever they linked their chats, until the share ends. Only their own direct chat
 * feeds it, and only someone who has not stopped us. 8B's arrive and leave triggers and 9A's
 * "about" lines read `latestPointOf`, never a trail.
 */
import { currentPoint, shareEndsAt, validPoint } from "@core/presence/latest";
import type { PresencePoint } from "@core/presence/latest";
import { db } from "@db";
import { groupOfConversation } from "@db/services/groups";
import { presenceOf, savePresence } from "@db/services/presence";
import { logFailure } from "../messaging/trace";

/**
 * A point of their live share: the share itself, or one of its moves. A share with no time left is
 * its end, and the point goes with it. Never throws: a move is never worth a failed turn.
 */
export async function notePresence(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly providerMessageId: string;
  readonly latitude: number;
  readonly longitude: number;
  /** Epoch ms of the share itself, which its period counts from. */
  readonly sharedAt: number;
  readonly livePeriodSeconds: number;
  readonly now: number;
}) {
  try {
    if (!validPoint(input.latitude, input.longitude)) return;
    // A room reads a group: nobody's whereabouts are kept from one (GR4).
    if (await groupOfConversation(db, input.conversationId)) return;
    await savePresence(db, {
      userId: input.userId,
      conversationId: input.conversationId,
      providerMessageId: input.providerMessageId,
      latitude: input.latitude,
      longitude: input.longitude,
      at: input.now,
      until: shareEndsAt(input.sharedAt, input.livePeriodSeconds),
    });
  } catch (cause) {
    logFailure("presence", cause);
  }
}

/** Where they are now, while a live share of theirs runs. Undefined once it has ended. */
export async function latestPointOf(
  userId: string,
  now = Date.now()
): Promise<PresencePoint | undefined> {
  const row = await presenceOf(db, { userId, now });
  return currentPoint(
    row && {
      latitude: row.latitude,
      longitude: row.longitude,
      at: row.at.getTime(),
      until: row.until.getTime(),
    },
    now
  );
}
