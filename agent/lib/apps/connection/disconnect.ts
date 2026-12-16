/**
 * Disconnecting, forgetting and the sweep, for apps connected through the connection service
 * (plan section 1.5, with the plan review's disconnect finding). The order is fixed:
 *
 * 1. Our row becomes `deleting` first, in one update, so nothing can use the account from then on.
 * 2. The service is asked to delete the account, and to revoke it at the app where the app allows.
 * 3. The row goes only once the service has answered the delete (gone, or never there). Without
 *    an answer the row stays `deleting`, and the sweep tries again on a doubling wait and names any
 *    row still here 48 hours after it was asked to go.
 *
 * What the person is told stays inside what happened: "disconnected and access taken back" only
 * when the service answered and the app revoked; the key line ("works until you delete it there")
 * for an app connected with a key, which cannot be revoked from here; and the existing "I couldn't
 * reach it to take back its access" sentence whenever the delete or the revoke is not confirmed.
 * The app is named, never the service in the middle.
 */
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { appConnections as rules } from "@config/settings";
import { fillName } from "@core/turn/entry";
import {
  deletingSince,
  dueForDelete,
  endUnfinishedConnects,
  markAppsDeleting,
  noteDeleteFailed,
  ownerRefsOf,
  purgeAppAttempts,
  removeAllAppRowsOf,
  removeAppRow,
} from "@db/services/app-connections";
import type { AppConnectionRow } from "@db/services/app-connections";
import { db } from "@db";
import {
  conversationsOfUser,
  deleteWorkThatHeld,
} from "@db/services/disconnect";
import { deleteRunTrees, runTreesStillOpen } from "@db/services/erasure";
import { holdOn } from "@db/services/retention";
import { openTasksOfConversation } from "@db/services/tasks";
import { cancelTasks } from "@agent/lib/orchestration/start";
import {
  auditLater,
  logFailure,
  traceMetric,
} from "@agent/lib/messaging/trace";
import { dropHeldReadsOf } from "@agent/lib/speculation/drop";
import { appOwnerRefOf } from "./owner";

type Revoke = "revoked" | "unsupported" | "failed";

/** Deleting reaches the service whatever the market's gate says now: it only takes away. */
const deploymentPortOf = (market: string) =>
  productionComposition.stackFor(market, { asDeployment: true }).apps;

const ctlOf = (market: string) => ({
  market,
  signal: AbortSignal.timeout(15_000),
});

/**
 * One account deleted at the service, with its revoke. The row goes only on the service's
 * answer; on anything else it stays `deleting` and its next try is set. `keepRow` is for an
 * account that has no row of its own (one the service named that we never held).
 */
export async function deleteAtService(
  row: Pick<
    AppConnectionRow,
    "id" | "ownerRef" | "market" | "app" | "accountId" | "deleteAttempts"
  >,
  options: { readonly keepRow?: boolean } = {}
): Promise<
  { readonly gone: true; readonly revoke: Revoke } | { readonly gone: false }
> {
  const now = new Date();
  try {
    const done = await deploymentPortOf(row.market).disconnect(
      { owner: row.ownerRef, accountId: row.accountId, app: row.app },
      ctlOf(row.market)
    );
    if (options.keepRow !== true) await removeAppRow(row.id);
    return { gone: true, revoke: done.revoke };
  } catch (cause) {
    logFailure("app delete", cause);
  }
  if (options.keepRow !== true) {
    try {
      await noteDeleteFailed({
        id: row.id,
        attempts: row.deleteAttempts,
        now,
        baseMs: rules.deleteRetryBaseMs,
        mostMs: rules.deleteRetryMostMs,
      });
    } catch (cause) {
      logFailure("app delete retry", cause);
    }
  }
  return { gone: false };
}

/** What a disconnect came to, for the line the person is told. */
export type AppDisconnect =
  | { readonly outcome: "none" }
  | {
      readonly outcome: "gone";
      readonly revoke: Revoke;
      readonly byKey: boolean;
    }
  | { readonly outcome: "pending" };

/**
 * They asked to disconnect one app on `/account` (no chat tool disconnects a single app): every row of theirs there goes,
 * held, in use or signed out, in the fixed order above.
 */
export async function disconnectApp(input: {
  readonly userId: string;
  readonly subjectHash: string | undefined;
  readonly app: string;
}): Promise<AppDisconnect> {
  const rows = await markAppsDeleting({
    userId: input.userId,
    app: input.app,
    now: new Date(),
  });
  if (rows.length === 0) return { outcome: "none" };
  // An Outlook the service holds is read through our own Outlook tools, whose calendar reads and
  // mail searches a turn may keep (SXS2-S1-1, OLK3): they go with it, as our own Microsoft grant's
  // do on a disconnect (SXR3I-6). Never throws.
  if (input.app === "outlook") {
    await dropHeldReadsOf({
      userId: input.userId,
      known: [input.subjectHash],
      why: "disconnect",
      only: ["calendar", "mail"],
    });
    // The work that read it ends, and what it read and found goes with it, open or finished, as
    // our own grant's disconnect takes them (OWN2; the step's cold check). Never throws.
    await endHeldWork(input.userId, input.subjectHash).catch(
      (cause: unknown) => {
        logFailure("held work", cause);
      }
    );
  }
  const results = await Promise.all(rows.map((row) => deleteAtService(row)));
  const pending = results.some((result) => !result.gone);
  const revokes = new Set(
    results.flatMap((result) => (result.gone ? [result.revoke] : []))
  );
  const revoke: Revoke = revokes.has("failed")
    ? "failed"
    : revokes.has("unsupported")
      ? "unsupported"
      : "revoked";
  const byKey = rows.every((row) => row.connectKind === "key");
  for (const row of rows) {
    auditLater({
      type: "apps.disconnected",
      actor: { kind: "user" },
      subject: input.subjectHash,
      market: row.market,
      target: { kind: "app", id: row.app },
      reasonCode: "asked",
      decision: pending ? "delete_pending" : revoke,
    });
  }
  return pending ? { outcome: "pending" } : { outcome: "gone", revoke, byKey };
}

/** The tools an Outlook held for them is read through: ours, and `tally` (OWN2). */
const heldOutlookTools = "^(?:outlook|teams)-|^tally$";

/**
 * An Outlook held for them is gone: their open work that held its tools stops, as our own
 * grant's disconnect stops it, and what work read and found through it goes, open or finished,
 * with the finished work's own sessions; a legal hold on any chat of theirs keeps it (RR12).
 */
async function endHeldWork(userId: string, subjectHash: string | undefined) {
  const pattern = new RegExp(heldOutlookTools, "u");
  const threads = await conversationsOfUser(db, userId);
  const open = (
    await Promise.all(threads.map(({ id }) => openTasksOfConversation(db, id)))
  ).flat();
  const holding = open
    .filter((task) => task.grantedTools.some((tool) => pattern.test(tool)))
    .map((task) => task.id);
  if (holding.length > 0) await cancelTasks(undefined, holding, "stopped");
  if ((await holdOn(db, { subjectHash, userId })) !== "free") return;
  const { workerSessions } = await deleteWorkThatHeld(db, {
    userId,
    toolPattern: heldOutlookTools,
  });
  const ended: string[] = [];
  for (const session of workerSessions) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A few finished jobs at most.
    if ((await runTreesStillOpen(db, [session]).catch(() => 1)) === 0) {
      ended.push(session);
    }
  }
  await deleteRunTrees(db, ended);
}

/**
 * The one line a disconnect is answered with, from the rights and connect words that already
 * exist, with the app's own name for `{{provider}}`.
 */
export function appDisconnectLine(result: AppDisconnect, name: string) {
  const rights = controlPlane.copy.rights;
  const connect = controlPlane.copy.connect;
  const words =
    result.outcome === "none"
      ? connect.notConnected
      : result.outcome === "pending"
        ? rights.disconnectRevokeFailed
        : // A key works at the app until they delete it there, whatever a revoke answered (CMX3).
          result.byKey
          ? rights.disconnectKeyOnly
          : result.revoke === "failed"
            ? rights.disconnectRevokeFailed
            : result.revoke === "unsupported"
              ? connect.disconnectedHere
              : connect.disconnected;
  return fillName(controlPlane, words).replaceAll("{{provider}}", name);
}

/**
 * Forgetting everything (erase, or "disconnect everything"): every account the service holds
 * under any owner id of theirs is deleted there, with its revoke, including any from a sign-in
 * they abandoned; then their rows. Only someone who ever had a row is asked about at the service,
 * so nobody who never connected an app is named to it at all. `failed` counts the owner ids the
 * service did not fully answer for: their rows stay `deleting`, user or not, for the sweep.
 */
export async function forgetApps(input: {
  readonly userId: string;
  readonly subjectHash: string | undefined;
  readonly reason: "asked" | "erased";
}) {
  const refs = await ownerRefsOf(input.userId);
  if (refs.length === 0) return { accounts: 0, failed: 0 };
  const owners = [...new Set([...refs, appOwnerRefOf(input.userId)])];
  const rows = await markAppsDeleting({
    userId: input.userId,
    now: new Date(),
  });
  // The service is one account for every market; the market only picks the port that reaches it.
  const market = rows[0]?.market;
  if (market === undefined) return { accounts: 0, failed: 0 };
  let failed = 0;
  let accounts = 0;
  for (const owner of owners) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One owner id at a time, a handful at most.
      const done = await deploymentPortOf(market).forgetOwner(
        { owner },
        ctlOf(market)
      );
      accounts += done.deleted;
      if (done.failed > 0) failed += 1;
    } catch (cause) {
      logFailure("app forget", cause);
      failed += 1;
    }
  }
  if (failed === 0) {
    await removeAllAppRowsOf(input.userId);
  }
  auditLater({
    type: "apps.disconnected",
    actor: { kind: input.reason === "asked" ? "user" : "system" },
    subject: input.subjectHash,
    market,
    target: { kind: "app", id: "all" },
    reasonCode: input.reason,
    decision: failed === 0 ? "deleted" : "delete_pending",
    itemCount: Math.max(accounts, rows.length),
  });
  return { accounts: Math.max(accounts, rows.length), failed };
}

/**
 * The sweep (every ten minutes, every replica, since a delete twice is the same delete): held
 * accounts whose code never came and every account asked to go are deleted at the service, a
 * failed one again on a doubling wait. A connect whose code never came within its hold is counted
 * for the operators by app and market, never said in a chat (OLK23, AL8). Returns what it did,
 * and how many are still here 48 hours after they were asked to go, which the schedule reports.
 */
export async function sweepAppConnections(now = new Date()) {
  const unfinished = await endUnfinishedConnects(now);
  for (const { app, market } of unfinished) {
    traceMetric("apps.connect_unfinished", 1, { app, market });
  }
  const due = await dueForDelete(now, rules.sweepBatch);
  let deleted = 0;
  let failed = 0;
  let unopenable = 0;
  for (const row of due) {
    if ("unopenable" in row) {
      // Sealed under a key no longer held: nothing here can name the account to the service.
      unopenable += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so a slow service is not hammered.
    const result = await deleteAtService(row);
    if (result.gone) deleted += 1;
    else failed += 1;
  }
  await purgeAppAttempts(now).catch((cause: unknown) => {
    logFailure("app links purge", cause);
  });
  const stale = await deletingSince(now, rules.reportDeletingAfterMs);
  return { deleted, failed, unopenable, stale: stale.length };
}
