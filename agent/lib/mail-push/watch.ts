/**
 * A watch on a connected Gmail inbox, for its push (decision GPU7): started when a connection is made
 * or made again (`releaseConfirmedGrant`, the one way an account comes in), renewed daily by the
 * sweep before Google's 7-day end, and stopped before a disconnect or an erasure deletes the row.
 * Everything here is under the `mailPush` switch of the connection's market and the push's door (its
 * wiring): off, nothing is watched, and a sweep ends the watches already made. The mailbox's address
 * goes to a keyed hash at once and is never kept, logged or counted.
 */
import { productionComposition } from "@compose/production";
import { mailPush } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAbility } from "@core/ports/connector";
import { featureOnIn } from "@core/control-plane/decide";
import { accountNameOf } from "@db/services/connectors";
import {
  connectionsWithoutWatch,
  marketsWithWatches,
  noteRenewFailure,
  othersOnAddress,
  removeWatch,
  upsertWatch,
  watchesIn,
  watchesOf,
  watchesToSweep,
} from "@db/services/mail-push";
import { subjectHash } from "@agent/lib/messaging/subject";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { googleProvider, onGoogleAccount } from "../google-workspace/client";

const hourMs = 60 * 60_000;
const callLimitMs = 10_000;
const stopLimitMs = 5000;

/** The keyed hash a mailbox's address is known by here (GPU6). The address itself is never kept. */
export function mailboxHashOf(address: string) {
  return subjectHash("mail-push", address.trim().toLowerCase());
}

/** Whether a connection row's key is a Google account: `google`, or `google#<name>` (WA3). */
function isGoogleRow(rowKey: string) {
  return rowKey === googleProvider || rowKey.startsWith(`${googleProvider}#`);
}

async function planeNow() {
  return (await productionComposition.source.effective()).plane;
}

/** On in this market, and the push wired in this deployment: both, or nothing is watched. */
async function pushOpenIn(market: string) {
  if (!featureOnIn(await planeNow(), market, "mailPush")) return false;
  return (await productionComposition.openMailPushDoor()) !== undefined;
}

function ctlFor(market: string, subject: string | undefined, limitMs: number) {
  return (): Ctl => ({
    market,
    signal: AbortSignal.timeout(limitMs),
    correlationHash: subject,
    consumer: "renew",
  });
}

/** `users.watch` on one of their accounts, and its row: the address is hashed here and dropped. */
async function watchOne(input: {
  readonly userId: string;
  readonly rowKey: string;
  readonly account: string;
  readonly market: string;
  readonly subjectHash: string | undefined;
  readonly now: number;
}) {
  const stack = productionComposition.stackFor(input.market);
  const watched = await onGoogleAccount({
    userId: input.userId,
    account: input.account,
    stack,
    ability: "mail.read",
    ctl: ctlFor(input.market, input.subjectHash, callLimitMs),
    execute: async (gated, access, ctl) => {
      if (!gated.mail.watchInbox) throw new Error("No mailbox push here.");
      return gated.mail.watchInbox({ access }, ctl);
    },
  });
  await upsertWatch({
    userId: input.userId,
    provider: input.rowKey,
    addressHash: mailboxHashOf(watched.address),
    market: input.market,
    historyId: watched.historyId,
    expiresAt: new Date(watched.expiresAt),
    at: new Date(input.now),
  });
}

/**
 * A connection just made or made again (GPU7): its inbox is watched, where it is Google, reads
 * mail, and push is on in its market. A reconnect renews the watch the same way. Never throws, and
 * never holds the connection up: the caller does not wait for it.
 */
export async function startMailPush(input: {
  readonly userId: string;
  readonly rowKey: string;
  readonly account: string;
  readonly market: string;
  readonly subjectHash: string | undefined;
  readonly abilities: readonly ConnectorAbility[];
  readonly now?: number | undefined;
}) {
  if (!isGoogleRow(input.rowKey)) return "not_google" as const;
  if (!input.abilities.includes("mail.read")) return "no_read" as const;
  try {
    if (!(await pushOpenIn(input.market))) return "off" as const;
    await watchOne({ ...input, now: input.now ?? Date.now() });
    traceMetric("mail_push.watch", 1, {
      outcome: "started",
      market: input.market,
    });
    return "started" as const;
  } catch (cause) {
    logFailure("mail push watch", cause);
    traceMetric("mail_push.watch", 1, {
      outcome: "renew_failed",
      market: input.market,
    });
    return "failed" as const;
  }
}

/** `users.stop` on one account, best effort and briefly; a failure is counted and not retried. */
async function stopOne(input: {
  readonly userId: string;
  readonly account: string;
  readonly market: string;
  readonly subjectHash: string | undefined;
}) {
  try {
    await onGoogleAccount({
      userId: input.userId,
      account: input.account,
      stack: productionComposition.stackFor(input.market),
      ability: "mail.read",
      ctl: ctlFor(input.market, input.subjectHash, stopLimitMs),
      execute: async (gated, access, ctl) => {
        await gated.mail.stopWatch?.({ access }, ctl);
      },
    });
    traceMetric("mail_push.watch", 1, {
      outcome: "stopped",
      market: input.market,
    });
  } catch (cause) {
    logFailure("mail push stop", cause);
    traceMetric("mail_push.watch", 1, {
      outcome: "stop_failed",
      market: input.market,
    });
  }
}

/**
 * Before a disconnect or an erasure deletes their connection rows (GPU7): each watch of the accounts
 * going is stopped at Google while the grant still opens it, unless another connection of ours
 * watches the same mailbox, and its row goes. A stop that fails is not tried again: the row is gone,
 * so a later ping is an unknown mailbox, acked and dropped, and Google ends the watch within 7 days.
 * Never throws.
 */
export async function stopMailPushFor(input: {
  readonly userId: string;
  /** One of their Google accounts, by their name for it (WA3), or every one of theirs. */
  readonly account?: string | undefined;
}) {
  const named =
    input.account === undefined ? undefined : accountNameOf(input.account);
  const watches = (
    await watchesOf(input.userId).catch((cause: unknown) => {
      logFailure("mail push stop", cause);
      return [];
    })
  ).filter((watch) => named === undefined || watch.account === named);
  /* oxlint-disable eslint/no-await-in-loop -- A person's handful of accounts, one at a time. */
  for (const watch of watches) {
    const key = { userId: input.userId, provider: watch.provider };
    const shared = await othersOnAddress(key, watch.addressHash).catch(
      () => true
    );
    if (!shared) {
      await stopOne({
        userId: input.userId,
        account: watch.account,
        market: watch.market,
        subjectHash: watch.subjectHash,
      });
    }
    await removeWatch(key).catch((cause: unknown) => {
      logFailure("mail push stop", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return watches.length;
}

/**
 * The hourly sweep (GPU7), at most `sweepPerRun` of each kind a run: watches in a market whose switch
 * went off are stopped and dropped; watches whose connection lapsed are dropped (no token to stop
 * with, and Google ends them at their expiry); watches renewed a day ago, or ending within two days,
 * are renewed; and connections that read mail and hold no watch (made before this release, or
 * whose start failed) get one. Counts only.
 */
export async function renewMailPush(now = Date.now()) {
  const tally = {
    renewed: 0,
    started: 0,
    stopped: 0,
    dropped: 0,
    failed: 0,
  };
  const plane = await planeNow();
  const wired = (await productionComposition.openMailPushDoor()) !== undefined;
  const on = (market: string) =>
    wired && featureOnIn(plane, market, "mailPush");
  /* oxlint-disable eslint/no-await-in-loop -- One account at a time, a run's handful. */
  for (const market of await marketsWithWatches()) {
    if (on(market)) continue;
    for (const watch of await watchesIn(market, mailPush.sweepPerRun)) {
      const key = { userId: watch.userId, provider: watch.provider };
      // Off by the switch: stopped where the deployment can still reach Google, then dropped.
      if (wired && !(await othersOnAddress(key, watch.addressHash))) {
        await stopOne({
          userId: watch.userId,
          account: watch.account,
          market,
          subjectHash: watch.subjectHash,
        });
        tally.stopped += 1;
      }
      await removeWatch(key);
      tally.dropped += 1;
      traceMetric("mail_push.watch", 1, { outcome: "dropped_off", market });
    }
  }
  const due = await watchesToSweep({
    renewedBefore: new Date(now - mailPush.renewAfterHours * hourMs),
    endsBefore: new Date(now + mailPush.renewBeforeExpiryHours * hourMs),
    failuresMax: mailPush.renewFailuresMax,
    limit: mailPush.sweepPerRun,
  });
  for (const watch of due) {
    const key = { userId: watch.userId, provider: watch.provider };
    if (watch.status === "lapsed") {
      await removeWatch(key);
      tally.dropped += 1;
      traceMetric("mail_push.watch", 1, {
        outcome: "dropped_lapsed",
        market: watch.market,
      });
      continue;
    }
    if (!on(watch.market)) continue;
    try {
      await watchOne({
        userId: watch.userId,
        rowKey: watch.provider,
        account: watch.account,
        market: watch.market,
        subjectHash: watch.subjectHash,
        now,
      });
      tally.renewed += 1;
      traceMetric("mail_push.watch", 1, {
        outcome: "renewed",
        market: watch.market,
      });
    } catch (cause) {
      logFailure("mail push renew", cause);
      await noteRenewFailure(key).catch(() => undefined);
      tally.failed += 1;
      traceMetric("mail_push.watch", 1, {
        outcome: "renew_failed",
        market: watch.market,
      });
    }
  }
  if (wired) {
    const missing = await connectionsWithoutWatch({
      provider: googleProvider,
      limit: mailPush.sweepPerRun,
    });
    for (const connection of missing) {
      if (!on(connection.market)) continue;
      try {
        await watchOne({
          userId: connection.userId,
          rowKey: connection.provider,
          account: connection.account,
          market: connection.market,
          subjectHash: connection.subjectHash,
          now,
        });
        tally.started += 1;
        traceMetric("mail_push.watch", 1, {
          outcome: "started",
          market: connection.market,
        });
      } catch (cause) {
        logFailure("mail push renew", cause);
        tally.failed += 1;
        traceMetric("mail_push.watch", 1, {
          outcome: "renew_failed",
          market: connection.market,
        });
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return tally;
}
