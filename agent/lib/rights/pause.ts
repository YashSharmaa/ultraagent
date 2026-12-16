/**
 * Pausing the account from a second route (F51, AS-01): "pause my account" from any
 * chat of theirs stops every send and every job, on every channel of the person, until "resume my
 * account" comes from the chat that paused it. Read at the door with no model. While it lasts:
 * every message of theirs, on any channel, is answered with one fixed line and runs nothing
 * (rights requests still answer, since forgetting needs no sign-off); work under way stops; every
 * background claim (chains, automations, routines and reminders, monitors and watches, mail push
 * looks, trips and followed orders) waits at `mayRunFor` (`./may-run`, SAF42) and goes on once it
 * is lifted; and what would reach them is held back as a stop holds it (`decideReach`). The biometric check before a sensitive action waits for the Mini App on the
 * host (AS-02, AS-04).
 */
import controlPlane from "@config/control-plane";
import type { PauseRequestKind } from "@core/rights/requests";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { conversationsOfUser } from "@db/services/disconnect";
import { findChannelIdentity } from "@db/services/messaging";
import { pauseAccount, pauseOver, resumeAccount } from "@db/services/pauses";
import { identitiesOfPerson } from "@db/services/proactive";
import { openTasksOfConversation } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { cancelTasks } from "@agent/lib/orchestration/start";
import { stopDealFlowsOf } from "@agent/lib/orchestration/ending";
import { tellPerson } from "./desk";
import type { RightsPerson } from "./desk";

const copy = () => controlPlane.copy.rights;

/** Every account of the person: theirs, and any linked by their number. */
async function accountsOf(userId: string, phoneE164?: string | null) {
  const identities = await identitiesOfPerson(db, { userId, phoneE164 });
  return [...new Set([userId, ...identities.map((row) => row.userId)])];
}

/** Every open job of the person's, in every chat of every account, stopped. How many. */
async function stopTheirWork(userIds: readonly string[]) {
  const chats = (
    await Promise.all(userIds.map((userId) => conversationsOfUser(db, userId)))
  ).flat();
  const open = (
    await Promise.all(chats.map((chat) => openTasksOfConversation(db, chat.id)))
  ).flat();
  // A deal flow run still reading is their work too (A2B5).
  await stopDealFlowsOf(userIds);
  if (open.length === 0) return 0;
  const stopped = await cancelTasks(
    undefined,
    [...new Set(open.map((task) => task.rootId))],
    "stopped"
  );
  return stopped.length;
}

/** "pause my account" or "resume my account", answered in fixed words. */
export async function answerPause(input: {
  readonly person: RightsPerson;
  readonly kind: PauseRequestKind;
  readonly key: string;
  readonly phoneE164?: string | null | undefined;
}) {
  const { person, kind, key } = input;
  const userIds = await accountsOf(person.userId, input.phoneE164);
  let text: string;
  if (kind === "pause") {
    const done = await pauseAccount(db, {
      userId: person.userId,
      channel: person.channel,
      subject: person.subject,
    });
    if (done === "paused") {
      await stopTheirWork(userIds).catch((cause: unknown) => {
        logFailure("pause stops work", cause);
      });
    }
    text = done === "paused" ? copy().pauseOn : copy().pauseAlready;
  } else {
    const done = await resumeAccount(db, { userIds, subject: person.subject });
    text =
      done === "resumed"
        ? copy().pauseResumed
        : done === "elsewhere"
          ? copy().pauseElsewhere
          : copy().pauseNotOn;
  }
  await tellPerson(person, `${key}:pause`, fillName(controlPlane, text));
}

/**
 * Whether whoever wrote this is paused, on any account of theirs: the door's read for every
 * ordinary message. A read that fails says no, as the stop's read does, so a fault never holds
 * someone's chat shut.
 */
export async function pausedSender(channel: string, senderId: string) {
  try {
    const identity = await findChannelIdentity(db, channel, senderId);
    if (!identity) return false;
    const userIds = await accountsOf(identity.userId, identity.phoneE164);
    return (await pauseOver(db, userIds)) !== undefined;
  } catch (cause) {
    logFailure("pause read", cause);
    return false;
  }
}

/** The fixed line a paused person hears for anything else they send, on any channel. */
export function pauseHeldLine() {
  return fillName(controlPlane, copy().pauseHeld);
}
