/**
 * The one gate every background claim reads before it works for someone (SAF42): whether their
 * account is paused (F51). "pause my account" promises that nothing is sent and no job runs for
 * them, in any chat, until "resume my account", so a chain's look, an automation's run, a
 * routine's run, a watch's or a monitor's look, a mail push look and a deal flow's reading each
 * wait here, and go on by themselves once it is lifted: the claim is let go with a time to look
 * again, and nothing is ended or dropped. A pause on any account of the person (theirs, or one
 * linked by their number) holds every one of them, as the door's read does.
 *
 * A read that fails holds the work too (fail closed, A2B4): it only ever waits, so a fault in
 * the read never runs anything the pause would have held, and never ends what it held.
 *
 * Kept apart from `./pause`, which stops jobs through the job runner: the claimers here are what
 * that runner reaches, so importing it from them would make a cycle.
 */
import { db } from "@db";
import { findChannelIdentity } from "@db/services/messaging";
import { pauseOver } from "@db/services/pauses";
import {
  identitiesOfPerson,
  readConversationForProactive,
} from "@db/services/proactive";
import { logFailure } from "@agent/lib/messaging/trace";

/** How soon a held claim is looked at again: a resume is noticed within this. */
const pausedRecheckMs = 5 * 60_000;

/** Whether work may run now, or until when it waits, and why. */
type RunStanding =
  | { readonly runs: true }
  | {
      readonly runs: false;
      readonly until: number;
      readonly reason: "paused" | "unread";
    };

/** Every account that is the person of any of these: their own, and any linked by number. */
async function everyAccountOf(userIds: readonly string[]) {
  const own = (
    await Promise.all(
      userIds.map((userId) => identitiesOfPerson(db, { userId }))
    )
  ).flat();
  const full = await Promise.all(
    own.map((identity) =>
      findChannelIdentity(db, identity.channel, identity.externalId)
    )
  );
  const linked = (
    await Promise.all(
      full.flatMap((identity) =>
        identity?.phoneE164
          ? [
              identitiesOfPerson(db, {
                userId: identity.userId,
                phoneE164: identity.phoneE164,
              }),
            ]
          : []
      )
    )
  ).flat();
  return [
    ...new Set([
      ...userIds,
      ...own.map((identity) => identity.userId),
      ...linked.map((identity) => identity.userId),
    ]),
  ];
}

/** Whether background work may run for these accounts now (SAF42). */
export async function mayRunFor(
  userIds: readonly string[],
  now = Date.now()
): Promise<RunStanding> {
  const until = now + pausedRecheckMs;
  try {
    // A schedule or a monitor names its owner as an access principal (`better-auth:<id>`); the
    // pause is kept under the account's own id.
    const accounts = await everyAccountOf(
      userIds.map((userId) => userId.replace(/^better-auth:/u, ""))
    );
    return (await pauseOver(db, accounts)) === undefined
      ? { runs: true }
      : { runs: false, until, reason: "paused" };
  } catch (cause) {
    logFailure("pause read", cause);
    return { runs: false, until, reason: "unread" };
  }
}

/**
 * The same, for the person whose conversation this is. A read that fails holds it; a conversation
 * with nobody's account behind it has no pause to find, and what its caller reads next
 * (`mayWorkFor`, or the reach a line goes through) refuses where nobody is found.
 */
export async function mayRunIn(
  conversationId: string,
  now = Date.now()
): Promise<RunStanding> {
  try {
    const row = await readConversationForProactive(db, conversationId);
    return row === undefined
      ? { runs: true }
      : await mayRunFor([row.userId], now);
  } catch (cause) {
    logFailure("pause read", cause);
    return { runs: false, until: now + pausedRecheckMs, reason: "unread" };
  }
}
