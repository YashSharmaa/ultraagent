/**
 * The cadence for standing news (decisions BD2 and AT14; wave 7's leftover 7): a watch that goes on
 * after telling them, and a routine on a rhythm, each tell them again only as often as the cadence
 * lets one errand (every 5 minutes) and one person (every 2 minutes, across their jobs' lines and
 * their watches' alerts) have a new message. What is held waits and goes then; it is never dropped,
 * and never folded into the morning's digest, since they asked for it.
 */
import { cadenceFor } from "@core/errands/cadence";
import { db } from "@db";
import { lastWatchAlertIn } from "@db/services/automations";
import { lastStatusLineIn } from "@db/services/tasks";

/** Epoch ms to wait until, or nothing when it may go now. */
export async function standingNewsWaits(input: {
  readonly conversationId: string;
  /** When this errand last told them anything. */
  readonly errandLastAt?: number | undefined;
  /** A watch's own id, so its own last alert counts for it and not twice for the person. */
  readonly monitorId?: string | undefined;
  readonly now: number;
}) {
  const [line, alert] = await Promise.all([
    lastStatusLineIn(db, input.conversationId).catch(() => undefined),
    lastWatchAlertIn(db, {
      conversationId: input.conversationId,
      except: input.monitorId,
    }).catch(() => undefined),
  ]);
  const person = Math.max(line?.getTime() ?? 0, alert?.getTime() ?? 0);
  const decision = cadenceFor({
    kind: "progress",
    now: input.now,
    lastForErrandAt: input.errandLastAt,
    lastForPersonAt: person === 0 ? undefined : person,
    standing: true,
  });
  if (decision.go) return undefined;
  return "until" in decision ? decision.until : undefined;
}
