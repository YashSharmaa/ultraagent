/**
 * Which session waits on an approval asked in someone's chat (9D, AP5), noted as it is asked so the
 * app can read its terms from that session and answer through it: a chat's sessions belong to their
 * own channel, and the app is a channel of its own. Ids only, never a word. It never throws: a
 * question the app cannot find is still answered in chat.
 */
import { db } from "@db";
import { noteAsk } from "@db/services/app";
import type { TurnAttributes } from "../messaging/attributes";
import { logFailure } from "../messaging/trace";

export async function noteAppAsk(input: {
  readonly turn: TurnAttributes;
  readonly userId: string;
  readonly sessionId: string;
  readonly interactionId: string;
}) {
  try {
    await noteAsk(db, {
      conversationId: input.turn.conversationId,
      userId: input.userId,
      sessionId: input.sessionId,
      interactionId: input.interactionId,
      turnKey: input.turn.turnKey,
      at: new Date(),
    });
  } catch (cause) {
    logFailure("app ask", cause);
  }
}
