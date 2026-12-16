/**
 * A "find a time" errand's one status (agents round 2, s1; AGR-s1-2): drawn in code from its record
 * every time it is read, and moved on by each route's own send, after the person's yes there:
 * `agent_ask` to the agent's domain, `agent-email-send` to the address, `circle-propose-time` to the
 * person in their circle and that person's tap. A send that finds no open errand moves nothing, and
 * a failure here never fails the send it follows.
 */
import { findTimeCopy } from "@config/copy";
import {
  meetStatusLine,
  stageAfterSend,
} from "@core/agent-protocols/find-time";
import type { MeetRoute, MeetStage } from "@core/agent-protocols/find-time";
import type { PeerTaskState } from "@core/ports/agent-peers";
import { db } from "@db";
import { moveMeetErrand } from "@db/services/agent-peers";
import type { MeetErrand } from "@db/services/agent-peers";
import { logFailure } from "../messaging/trace";

/** The errand's status line, as their chat reads it. */
export function meetStatusOf(errand: MeetErrand) {
  return meetStatusLine(findTimeCopy.status, {
    route: errand.route,
    stage: errand.stage,
    who: errand.who,
    target: errand.route === "circle" ? "" : errand.target,
    minutes: errand.minutes,
    times: errand.slots.length,
  });
}

/**
 * A route's send went (or the other side answered): their newest open errand on that route to that
 * target moves on. Its status line, or nothing where there was none to move.
 */
export async function noteMeetSent(input: {
  readonly userId: string;
  readonly route: MeetRoute;
  readonly target: string;
  readonly peerState?: PeerTaskState | undefined;
  /** Set where the answer itself is known (a circle tap), over what the send alone says. */
  readonly stage?: MeetStage | undefined;
}) {
  try {
    const moved = await moveMeetErrand(db, {
      userId: input.userId,
      route: input.route,
      target: input.target,
      stage: input.stage ?? stageAfterSend(input.route, input.peerState),
      now: new Date(),
    });
    return moved === undefined ? undefined : meetStatusOf(moved);
  } catch (cause) {
    logFailure("find-time errand", cause);
    return undefined;
  }
}
