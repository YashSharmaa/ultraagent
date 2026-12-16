/**
 * The urgent ladder's first step (decision ID7): an urgent message that landed is watched, but only
 * where they have another chat to climb to, and never a climb itself. Kept apart from the climb so
 * that `reachPerson` can call it without the ladder calling back into it.
 */
import type { ProactiveKind } from "@core/proactive/decide";
import { db } from "@db";
import { directChatsOf, watchUrgentSend } from "@db/services/channel-links";
import { logFailure } from "./trace";

/** A climb's own key, so what climbed is never watched again. */
export const climbSuffix = ":climb";

/** Only what someone asked for or a job they set up climbs: never our own idea or a nudge. */
const climbableKinds: ReadonlySet<ProactiveKind> = new Set([
  "reminder",
  "report",
]);

export async function watchIfUrgent(input: {
  readonly urgent: boolean | undefined;
  readonly kind: ProactiveKind;
  readonly userId: string;
  readonly conversationId: string;
  readonly channel: string;
  readonly market: string;
  readonly key: string;
}) {
  if (input.urgent !== true || input.key.endsWith(climbSuffix)) return;
  if (!climbableKinds.has(input.kind)) return;
  try {
    const chats = await directChatsOf(db, input.userId);
    if (!chats.some(({ channel }) => channel !== input.channel)) return;
    await watchUrgentSend(db, {
      userId: input.userId,
      conversationId: input.conversationId,
      messageKey: input.key,
      channel: input.channel,
      market: input.market,
      kind: input.kind,
      sentAt: Date.now(),
    });
  } catch (cause) {
    logFailure("urgent watch", cause);
  }
}
