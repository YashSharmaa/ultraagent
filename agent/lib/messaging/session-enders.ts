/**
 * Ending a session on any of the messaging channels, from code a channel's own file imports, such
 * as a forget, which may not import a channel back. Each messaging channel says here how its
 * sessions end as it is made (`createMessagingChannel`), and a tool's `to` carries the end there, as
 * the sweep's `sessionEnderWith` does from a schedule. A channel that never said keeps its session,
 * whose next turn the retired tag starts anew (MEM-FORGET-EDGES).
 */
import type { ScheduleToFn } from "eve/schedules";
import { SessionNotActiveError } from "eve/sessions";

type EndThrough = (to: ScheduleToFn, conversationId: string) => Promise<void>;

/** One per channel, written once as each channel's file loads, the same in every process. */
const enders = new Map<string, EndThrough>();

export function noteSessionEnder(channel: string, end: EndThrough) {
  enders.set(channel, end);
}

/**
 * Ends the session at this conversation, through a tool's or a schedule's `to`. False where the
 * channel never said how; nothing open there is what this wanted anyway.
 */
export async function endSessionAt(
  to: ScheduleToFn,
  channel: string,
  conversationId: string
) {
  const end = enders.get(channel);
  if (!end) return false;
  await end(to, conversationId).catch((cause: unknown) => {
    if (!SessionNotActiveError.is(cause)) throw cause;
  });
  return true;
}
