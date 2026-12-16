/**
 * A disconnect's last step (MC-06, decision RR12): every session of theirs ends, and its framework
 * rows go, because a session that read the account holds what it read, word for word, in its
 * history. The turn that disconnected ends its own as soon as it is over
 * (`disconnectFromTurn`); this ends every other one, on any channel of theirs, from the sweep that
 * runs each minute with a way to end a session, a little after the deletion so that turn goes
 * first. Their next message starts a new session, told the lines still kept. A legal hold keeps
 * the sessions as they are.
 */
import type { SessionEnder } from "@compose/production";
import { db } from "@db";
import {
  conversationsOfUser,
  markSessionsEnded,
  sessionsOwedAnEnd,
} from "@db/services/disconnect";
import {
  deleteRunTrees,
  runTreesAnswering,
  runTreesBegunBy,
  runTreesOf,
  runTreesStillOpen,
} from "@db/services/erasure";
import { holdOn } from "@db/services/retention";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { logFailure } from "@agent/lib/messaging/trace";

/** The turn that disconnected ends its own session first; this waits that long behind it. */
const afterTheTurnMs = 20_000;
const stopWaitMs = 10_000;
const stopPollMs = 200;
const perSweep = 5;

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Ends one person's sessions, then deletes the framework rows of every tree that has stopped. One
 * that takes longer than the wait is a finished tree by tonight, and the schedule takes it then; a
 * session their next message started meanwhile is open, and theirs, and stays. Says whether every
 * end was taken: one that was refused stays owed (finding 60).
 *
 * Only the sessions that were there when the deletion was asked (`askedAt`, S2): a conversation
 * begun after it, or one whose session began after it, never read what the account gave then, and
 * a hold's release a month on must not end what a connection made since. A session there then
 * ends whole, though it went on after: what it read then cannot be told from the rest.
 */
async function endTheirSessions(
  userId: string,
  end: SessionEnder,
  askedAt: Date
) {
  const there = (await conversationsOfUser(db, userId)).filter(
    (conversation) => conversation.createdAt <= askedAt
  );
  const conversations: typeof there = [];
  for (const conversation of there) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One conversation at a time, a few at most.
    const answering = await runTreesAnswering(db, [conversation]);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const then = await runTreesBegunBy(db, answering, askedAt);
    // No session known there: nothing begun since, so it is ended as before.
    if (answering.length === 0 || then.length > 0) {
      conversations.push(conversation);
    }
  }
  let allEnded = true;
  for (const conversation of conversations) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One conversation at a time, a few at most.
    await end(conversation.channel, conversation.id).catch((cause: unknown) => {
      allEnded = false;
      logFailure("disconnect session end", cause);
    });
  }
  const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
  const trees = await runTreesBegunBy(
    db,
    await runTreesOf(db, { workspaceId, conversations }),
    askedAt
  );
  const deadline = Date.now() + stopWaitMs;
  /* oxlint-disable eslint/no-await-in-loop -- Watching something stop, so this has to look again. */
  while (Date.now() < deadline) {
    if ((await runTreesStillOpen(db, trees)) === 0) break;
    await sleep(stopPollMs);
  }
  const finished: string[] = [];
  for (const tree of trees) {
    if ((await runTreesStillOpen(db, [tree])) === 0) finished.push(tree);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await deleteRunTrees(db, finished);
  return { allEnded };
}

/**
 * Every disconnect whose sessions are still owed an end, a few a sweep. Anything that fails stays
 * owed and is tried again on the next sweep.
 */
export async function endSessionsOwed(end: SessionEnder, now = Date.now()) {
  const owed = await sessionsOwedAnEnd(db, perSweep);
  let ended = 0;
  for (const row of owed) {
    const at = row.deletedHereAt?.getTime() ?? now;
    if (now - at < afterTheTurnMs) continue;
    try {
      // A hold on any other chat of theirs keeps the sessions too (finding 62). One that could
      // not be read is no hold: the sessions stay owed, and the next sweep reads it again (120).
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person at a time.
      const hold = await holdOn(db, {
        subjectHash: row.subjectHash,
        userId: row.userId,
      });
      if (hold === "unread") continue;
      const held = row.held === "yes" || hold === "held";
      const result = held
        ? { allEnded: true }
        : // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await endTheirSessions(row.userId, end, row.requestedAt);
      // A session that would not end stays owed, and the next sweep tries it again.
      if (!result.allEnded) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await markSessionsEnded(db, row.id, new Date());
      ended += 1;
    } catch (cause) {
      logFailure("disconnect sessions", cause);
    }
  }
  return ended;
}
