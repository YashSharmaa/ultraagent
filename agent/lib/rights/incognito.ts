/**
 * Incognito (TS-08, decision RR13): "go incognito" in their own chat, then "end incognito", both
 * whole messages read at the door with no model. While it lasts the turn keeps nothing new in
 * personal memory (it can still read and forget what is there), nothing is filed from their inbox,
 * and no file or voice note is kept for code: each reads `keeping.ts`. When it ends, by their word or a day after their last message in it, its
 * words go with its session and with everything made, set up or started in it, and the line that
 * ends it says what went. What still has to be kept is said when it starts. A legal hold keeps the
 * words as they were, and says so.
 */
import { ledgerKeyring } from "@compose/production";
import type { SessionEnder } from "@compose/production";
import controlPlane from "@config/control-plane";
import { ownEntry } from "@core/control-plane/decide";
import {
  incognitoEndLine,
  incognitoLapsed,
  incognitoLimits,
  incognitoStartLines,
} from "@core/rights/incognito";
import type { IncognitoCounts } from "@core/rights/incognito";
import { floorInForce } from "@core/rights/retention";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  deleteRunTrees,
  runTreesOf,
  runTreesStillOpen,
} from "@db/services/erasure";
import { groupOfConversation } from "@db/services/groups";
import {
  deleteIncognitoRows,
  dropUntoldWindows,
  forgetHeldIncognito,
  forgetIncognitoWindow,
  heldIncognito,
  noteHeldIncognitoRead,
  incognitoWindowOf,
  keepHeldIncognito,
  lapsedUntold,
  markIncognitoLapsed,
  openIncognito,
  quietWindows,
} from "@db/services/incognito";
import { deleteMadeFileRows } from "@db/services/files";
import { holdOn } from "@db/services/retention";
import { conversationIdFor, openTasksOfConversation } from "@db/services/tasks";
import { conversations } from "@db/schema/messaging";
import { eq } from "drizzle-orm";
import { productionComposition } from "@compose/production";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { attachmentPrefixOf } from "@agent/lib/media/blob-sandbox";
import { uploadPrefixOf } from "@agent/lib/media/uploads";
import { logFailure } from "@agent/lib/messaging/trace";
import { cancelTasks } from "@agent/lib/orchestration/start";
import { stopChainWatches } from "@agent/lib/errands/chain-events";
import { forgetTheirFiles } from "@agent/lib/compute/snapshot";
import { tellPerson } from "./desk";
import type { RightsPerson } from "./desk";

const hourMs = 60 * 60 * 1000;
const stopWaitMs = 10_000;
const stopPollMs = 200;
const perSweep = 5;

const copy = () => controlPlane.copy.rights;

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Our own id for the chat a person is writing in. */
async function chatOf(person: RightsPerson) {
  return conversationIdFor(db, {
    channel: person.channel,
    providerConversationId: person.conversation.conversationId,
  });
}

/** "go incognito". Only in their own chat: a group's other people never asked for it. */
export async function startIncognito(person: RightsPerson, key: string) {
  const conversationId = await chatOf(person);
  const inGroup =
    conversationId === undefined ||
    (await groupOfConversation(db, conversationId).catch(() => ({
      id: "unknown",
    }))) !== undefined;
  if (conversationId === undefined || inGroup) {
    await tellPerson(
      person,
      `${key}:incognito`,
      fillName(controlPlane, copy().incognitoInGroup)
    );
    return "refused" as const;
  }
  const opened = await openIncognito(db, {
    conversationId,
    userId: person.userId,
    subjectHash: person.subject,
  });
  const lines =
    opened === "opened"
      ? incognitoStartLines(copy())
      : [copy().incognitoAlreadyOn];
  await tellPerson(
    person,
    `${key}:incognito`,
    fillName(controlPlane, lines.join("\n"))
  );
  return opened;
}

/**
 * Everything kept from a window, gone: work it started stops, its session ends and the framework's
 * rows of it go, then its rows here in one transaction (its messages sealed first where a floor is
 * in force), then the bytes of what was made in it and what was staged for it. Under a legal hold
 * the words stay as they were and only the mode ends.
 */
async function closeWindow(input: {
  readonly conversationId: string;
  readonly channel: string;
  readonly userId: string;
  readonly subject: string;
  readonly market: string;
  readonly since: Date;
  readonly endSession: () => Promise<void>;
}): Promise<{
  readonly held: boolean;
  /** The hold could not be read: kept as a hold keeps it, never said as one (finding 120). */
  readonly holdUnread?: boolean;
  readonly counts: IncognitoCounts;
  /** Bytes that could not go yet: the nightly purge and retention take them (finding 66). */
  readonly bytesPending?: boolean;
  /** A code project from the window whose machine, files or copies could not all go (39). */
  readonly workspaceLeft?: boolean;
}> {
  const { conversationId } = input;
  // A hold on any chat of theirs keeps the words (finding 62), and one that could not be read
  // keeps them too. Either way the window's bounds are kept, so what was said in it, and only
  // that, goes once no hold covers them: "kept as it was until the hold ends" (finding 120).
  const hold = await holdOn(db, {
    subjectHash: input.subject,
    userId: input.userId,
  });
  if (hold !== "free") {
    await keepHeldIncognito(db, {
      conversationId,
      userId: input.userId,
      subjectHash: input.subject,
      market: input.market,
      channel: input.channel,
      startedAt: input.since,
    });
    return {
      held: hold === "held",
      holdUnread: hold === "unread",
      counts: {},
    };
  }
  // Work it started that is still going stops first, so nothing it read outlives the window, and so
  // does work made before it whose words were written in it, a change or a restart (item 4).
  const started = (await openTasksOfConversation(db, conversationId)).filter(
    (task) =>
      task.createdAt.getTime() >= input.since.getTime() ||
      task.wordsAt.getTime() >= input.since.getTime()
  );
  if (started.length > 0) {
    await cancelTasks(
      undefined,
      started.map((task) => task.id),
      "stopped"
    ).catch((cause: unknown) => {
      logFailure("incognito work", cause);
    });
  }
  await input.endSession().catch((cause: unknown) => {
    logFailure("incognito session end", cause);
  });
  const { workspaceId } = accessScopeForUser(`better-auth:${input.userId}`);
  const trees = await runTreesOf(db, {
    workspaceId,
    conversations: [{ id: conversationId, channel: input.channel }],
  });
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
  const framework = await deleteRunTrees(db, finished);
  // A code job run in the window wrote into this chat's project: its copies go whole, read before
  // the window's rows go, since a job's row goes with its task (F48). Nothing they send is kept in
  // the window, and any file that was anyway goes with it, never handed to a later job (SF6); a
  // file they sent before the window stays (SF10).
  const theirFiles = await forgetTheirFiles({
    conversationIds: [conversationId],
    since: input.since,
    held: false,
    market: input.market,
    stopJobs: stopJobsUsingTheWindow,
  });
  const workspace = {
    projects: theirFiles.code.projects,
    incomplete: theirFiles.incomplete,
  };
  const { counts, bytesPending } = await deleteKept({
    conversationId,
    userId: input.userId,
    subject: input.subject,
    market: input.market,
    since: input.since,
    attachmentRoots: finished,
  });
  return {
    held: false,
    bytesPending,
    workspaceLeft: workspace.incomplete.length > 0,
    counts: {
      ...counts,
      made: (counts.made ?? 0) + workspace.projects,
      session: framework.runs > 0 || finished.length > 0 ? 1 : 0,
    },
  };
}

/**
 * The window's rows in one transaction (its messages sealed first where a floor is in force),
 * then the bytes of what was made in it and what was staged for it. `until` bounds a window a
 * hold kept, so nothing said after it goes (finding 120).
 */
async function deleteKept(input: {
  readonly conversationId: string;
  readonly userId: string;
  readonly subject: string;
  readonly market: string;
  readonly since: Date;
  readonly until?: Date | undefined;
  readonly attachmentRoots: readonly string[];
}) {
  const { conversationId } = input;
  const now = new Date();
  const retention = ownEntry(controlPlane.markets, input.market)?.retention;
  const { counts, made, endedChains } = await deleteIncognitoRows(db, {
    conversationId,
    userId: input.userId,
    subjectHash: input.subject,
    market: input.market,
    since: input.since,
    until: input.until,
    now,
    floor: retention && floorInForce(retention, "messages", now.getTime()),
    keyring: ledgerKeyring(),
  });
  // A chain made before the window and planned again in it ended with its words: its watch stops and
  // its legs still running stop, as a forget's do (item 4).
  const legs = (
    await Promise.all(
      endedChains.map((chain) =>
        stopChainWatches(chain, Date.now()).catch((cause: unknown) => {
          logFailure("incognito chain watches", cause);
          return [];
        })
      )
    )
  ).flat();
  if (legs.length > 0) {
    await cancelTasks(undefined, legs, "stopped").catch((cause: unknown) => {
      logFailure("incognito chain legs", cause);
    });
  }
  const ctl = {
    market: input.market,
    signal: AbortSignal.timeout(30_000),
    correlationHash: input.subject,
  };
  const store = productionComposition.stackFor(input.market, {
    asDeployment: true,
  }).blob;
  // Each made file's row goes once its bytes have; one whose bytes did not go stays past its time
  // for the nightly purge, and an upload or attachment left goes with the retention schedule's
  // day. The line they read says so, never "everything is deleted" (finding 66).
  const madeGone = await Promise.allSettled(
    made.map(async (row) => {
      await store.delete(row.blobKey, ctl);
      return row.id;
    })
  );
  // A held window's uploads are not taken by prefix: the chat's later ones share it, and
  // retention takes each upload on its own day (finding 120).
  const prefixes = await Promise.allSettled([
    ...(input.until === undefined
      ? [store.deletePrefix(uploadPrefixOf(conversationId), ctl)]
      : []),
    ...input.attachmentRoots.map((root) =>
      store.deletePrefix(attachmentPrefixOf(root), ctl)
    ),
  ]);
  const goneIds = madeGone.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  const rowsLeft = await deleteMadeFileRows(db, goneIds)
    .then(() => false)
    .catch((cause: unknown) => {
      logFailure("incognito made rows", cause);
      return true;
    });
  const bytesPending =
    rowsLeft ||
    [...madeGone, ...prefixes].some((result) => result.status === "rejected");
  if (bytesPending)
    logFailure("incognito bytes", "some bytes could not go yet");
  return { counts, bytesPending };
}

/**
 * A job still running that the record links to a file kept in the window, stopped before its copies
 * go (SF20), as the window's own work is stopped at its end. Nothing they send is kept in a window,
 * so in practice none; a job the record does not link, one started before the window included, is
 * never stopped here.
 */
async function stopJobsUsingTheWindow(rootIds: readonly string[]) {
  const stopped = await cancelTasks(undefined, rootIds, "stopped");
  return new Set(stopped.map(({ rootId }) => rootId)).size;
}

/**
 * Windows a hold kept, deleted once no hold covers the person, or once a hold that could not be
 * read can be (finding 120): what was said in each, made, set up or sent and kept for code in it,
 * and only that, and the code project's copies a job could have made of them (SF10). A few a
 * sweep, the ones read longest ago first; one still held, not readable yet, or not finished, goes
 * to the back and waits (S2's sibling).
 */
export async function deleteReleasedIncognito() {
  const rows = await heldIncognito(db, perSweep);
  let deleted = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One window at a time, a few a sweep. */
  for (const row of rows) {
    const hold = await holdOn(db, {
      subjectHash: row.subjectHash,
      userId: row.userId,
    });
    if (hold !== "free") {
      await noteHeldIncognitoRead(db, row.id, new Date()).catch(
        (cause: unknown) => {
          logFailure("held incognito", cause);
        }
      );
      continue;
    }
    try {
      // The files kept in the window and the copies a job could have made of them, never a file
      // from before it or after it (SF10), read before the window's rows go.
      const workspace = await forgetTheirFiles({
        conversationIds: [row.conversationId],
        since: row.startedAt,
        until: row.endedAt,
        held: false,
        market: row.market,
        stopJobs: stopJobsUsingTheWindow,
      });
      const { bytesPending } = await deleteKept({
        conversationId: row.conversationId,
        userId: row.userId,
        subject: row.subjectHash,
        market: row.market,
        since: row.startedAt,
        until: row.endedAt,
        attachmentRoots: [],
      });
      // A project not finished keeps the bounds, so the next sweep tries it again; files still
      // being removed go with the nightly purge.
      if (workspace.incomplete.length > 0) {
        await noteHeldIncognitoRead(db, row.id, new Date());
        continue;
      }
      if (bytesPending)
        logFailure("held incognito", "some bytes could not go yet");
      await forgetHeldIncognito(db, row.id);
      deleted += 1;
    } catch (failure) {
      logFailure("held incognito", failure);
      // One that broke partway goes to the back too, as a held app deletion does (B2V4).
      await noteHeldIncognitoRead(db, row.id, new Date()).catch(
        (cause: unknown) => {
          logFailure("held incognito", cause);
        }
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return deleted;
}

/** "end incognito", from their chat: what went, in one line. */
export async function endIncognito(input: {
  readonly person: RightsPerson;
  readonly key: string;
  /** Ends this chat's session, by our own id for the chat, as the door that heard it can. */
  readonly endSession: (conversationId: string) => Promise<void>;
}) {
  const { person, key } = input;
  const conversationId = await chatOf(person);
  const window =
    conversationId === undefined
      ? undefined
      : await incognitoWindowOf(db, conversationId);
  if (
    conversationId === undefined ||
    window === undefined ||
    window.endedAt !== null
  ) {
    if (conversationId !== undefined && window?.endedAt) {
      await forgetIncognitoWindow(db, conversationId);
    }
    await tellPerson(
      person,
      `${key}:incognito`,
      fillName(controlPlane, copy().incognitoNotOn)
    );
    return "not_on" as const;
  }
  const closed = await closeWindow({
    conversationId,
    channel: person.channel,
    userId: person.userId,
    subject: person.subject,
    market: person.market,
    since: window.startedAt,
    endSession: () => input.endSession(conversationId),
  });
  await tellPerson(
    person,
    `${key}:incognito`,
    fillName(
      controlPlane,
      closed.held
        ? copy().incognitoOnHold
        : closed.holdUnread === true
          ? copy().incognitoHoldUnread
          : closed.workspaceLeft === true
            ? copy().incognitoOffIncomplete
            : closed.bytesPending === true
              ? copy().incognitoOffPending
              : incognitoEndLine(copy(), closed.counts)
    )
  );
  return closed.held || closed.holdUnread === true
    ? ("held" as const)
    : ("ended" as const);
}

/**
 * Whoever is writing now, told once that a window of theirs ended by itself, before their message
 * is answered as usual. Read at the door for every message, by their keyed hash.
 */
export async function sayLapsedIncognito(person: RightsPerson, key: string) {
  const lapsed = await lapsedUntold(db, person.subject);
  if (lapsed.length === 0) return false;
  // What could not all go is said, never "everything from it is deleted" (finding 66's sibling).
  const lefts = new Set(lapsed.map((window) => window.left));
  const line = lefts.has("project")
    ? copy().incognitoLapsedIncomplete
    : lefts.has("files")
      ? copy().incognitoLapsedPending
      : copy().incognitoLapsed;
  await tellPerson(
    person,
    `${key}:incognito-lapsed`,
    fillName(controlPlane, line)
  );
  await Promise.all(
    lapsed.map(({ conversationId }) =>
      forgetIncognitoWindow(db, conversationId)
    )
  );
  return true;
}

/**
 * Windows with no message from them for a day end by themselves, a few a sweep, from the sweep
 * that runs each minute with a way to end a session; their next message is told. Windows nobody
 * came back to within their days lose their row.
 */
export async function endLapsedIncognito(end: SessionEnder, now = Date.now()) {
  const quiet = await quietWindows(db, {
    quietSince: new Date(now - incognitoLimits.quietHours * hourMs),
    limit: perSweep,
  });
  let ended = 0;
  for (const window of quiet) {
    // The query found it; the rule says whether it is a day quiet (one owner of the number).
    const newest =
      window.newest === null ? undefined : new Date(window.newest).getTime();
    if (
      !incognitoLapsed({
        startedAt: window.startedAt.getTime(),
        lastMessageAt: Number.isNaN(newest) ? undefined : newest,
        now,
      })
    ) {
      continue;
    }
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One window at a time.
      const [chat] = await db
        .select({
          channel: conversations.channel,
          market: conversations.market,
        })
        .from(conversations)
        .where(eq(conversations.id, window.conversationId));
      if (!chat) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const closed = await closeWindow({
        conversationId: window.conversationId,
        channel: chat.channel,
        userId: window.userId,
        subject: window.subjectHash,
        market: chat.market,
        since: window.startedAt,
        endSession: () => end(chat.channel, window.conversationId),
      });
      if (!closed.held && closed.holdUnread !== true) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await markIncognitoLapsed(db, {
          conversationId: window.conversationId,
          userId: window.userId,
          subjectHash: window.subjectHash,
          at: new Date(now),
          left:
            closed.workspaceLeft === true
              ? "project"
              : closed.bytesPending === true
                ? "files"
                : undefined,
        });
      }
      ended += 1;
    } catch (cause) {
      logFailure("incognito lapse", cause);
    }
  }
  const told = new Date(now - incognitoLimits.toldWithinDays * 24 * hourMs);
  await dropUntoldWindows(db, told).catch((cause: unknown) => {
    logFailure("incognito rows", cause);
  });
  return ended;
}
