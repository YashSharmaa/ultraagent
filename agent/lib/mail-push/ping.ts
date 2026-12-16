/**
 * A mailbox's push, after the route acked it (decision GPU8). The ping names a mailbox and its change
 * counter and nothing else, so: its address goes to a keyed hash at once and out of scope; the hash
 * finds the connections that watch it (none, and it is dropped, counted, with nothing written or
 * logged); each looks at most once a window, a few seconds after its first ping, with one trailing
 * look for pings inside the window, and never two at once (round 7, R7-5: a look holds the mailbox
 * until it ends, and a ping meanwhile owes a trailing look). A look reads nothing where nothing
 * waits on the mailbox.
 *
 * One history read feeds every mail consumer (round 7 of the ahead plan, R7-1 to R7-8): a look
 * reads what the mailbox added since its stored counter once (`readMailboxBatch`), and that one
 * batch goes in memory to every consumer: the due reply watches, chasers and errand watches on the
 * account they read (`checkMonitorNow`, under each monitor's own lease, each taking what came after
 * its own counter), inbox filing, help's bill finder, and the followed orders whose store's own
 * domain sent mail in it. Only then does the mailbox's counter move on, so a look that dies leaves
 * the next one to read the same mail again. The safety read (`safetyLooks`) is the same look every
 * few hours where no push came. Polling stays beneath it all for a mailbox not pushed.
 *
 * Coverage fails closed (round 7's cold check): a consumer's poll reads nothing only while pushes
 * are known to come (a ping came, and no safety read has since found mail no ping announced, which
 * also pages the founders) and nothing announced waits on a look (no ping owed one, past the cap
 * included, and the last push look claimed read the mailbox through). Every owed look is taken, by
 * its ping's chain or the hourly sweep. A look that reads no new mail (a read, a label or an
 * archive) moves the counter on and keeps every consumer covered, through the last hand-out.
 */
import { productionComposition } from "@compose/production";
import { errandMail, mailPush } from "@config/settings";
import { featureOnIn } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { storeById, storeOfSender } from "@core/commerce/after-sale/stores";
import { counterAtLeast, unannounced } from "@core/monitors/batch";
import type { MailBatch } from "@core/monitors/batch";
import { addressIn } from "@core/monitors/chase";
import { summaryOfSeen } from "@core/monitors/check";
import {
  billComesDueAt,
  findBills,
  helpCopySchema,
} from "@core/proactive/help";
import type { MailPushPing } from "@core/ports/mail";
import { db } from "@db";
import { bringOrdersForward, ordersAheadOf } from "@db/services/after-sale";
import { listConnectorAccounts } from "@db/services/connectors";
import {
  claimLook,
  claimOwedLook,
  claimSafetyLook,
  endLook,
  noteHelpOwed,
  noteHelpOwedBy,
  notePushesMissed,
  noteRead,
  watchCursor,
  watchesByAddress,
  watchesForSafety,
  watchesWithOwedLook,
} from "@db/services/mail-push";
import {
  activeReplyWatches,
  lowerMonitorNextCheck,
  monitorById,
} from "@db/services/monitors";
import { latestDirectChatOf } from "@db/services/proactive-help";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { mayRunFor } from "@agent/lib/rights/may-run";
import { connectionWordsOf, googleProvider } from "../google-workspace/client";
import { mayOfferHelp } from "../messaging/proactive";
import { fileFromInbox } from "../monitors/inbox";
import { checkMonitorNow } from "../monitors/sweep";
import { helpIsOn } from "../proactive/switch";
import { dropHeldReadsOf } from "../speculation/drop";
import { readMailboxBatch } from "./batch";
import type { LookBatch } from "./batch";
import { mailboxHashOf, renewMailPush } from "./watch";

const hourMs = 60 * 60_000;

/** The account a look is of: a connection's watch, as the ping's address or the safety read found it. */
interface LookedWatch {
  readonly userId: string;
  readonly provider: string;
  readonly market: string;
  readonly historyId: string;
  readonly account: string;
  readonly subjectHash: string | undefined | null;
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

async function planeNow() {
  return (await productionComposition.source.effective()).plane;
}

/**
 * Help's share of a look (R7-4), where help is on in their market: their own chat, and whether help
 * may be offered there now. `owes` alone where it may not (a stop, no agreement): the batch is not
 * read for them, and help's next sweep that may reads its own mail once.
 */
async function helperOf(watch: LookedWatch, plane: ControlPlane) {
  if (!helpIsOn(plane, watch.market)) return undefined;
  const chat = await latestDirectChatOf(db, watch.userId).catch(
    () => undefined
  );
  if (!chat) return undefined;
  const may = await mayOfferHelp(chat.id).catch((cause: unknown) => {
    logFailure("mail push help", cause);
    return undefined;
  });
  if (!may || may.decision.action === "drop") return { owes: true } as const;
  return { owes: false, chat, may } as const;
}

type Helper = Awaited<ReturnType<typeof helperOf>>;

/**
 * What help's bill finder makes of the batch, by code over its headers alone: whether it holds a
 * bill or a deadline help would raise now, and when the soonest one due past help's horizon comes
 * inside it (round 7's cold check), since no read of help's own would find that one then.
 */
function billsIn(batch: MailBatch, plane: ControlPlane, zone: string) {
  const mail = batch.mail.map(summaryOfSeen);
  const now = Date.now();
  try {
    return {
      now:
        findBills({
          mail,
          now,
          zone,
          copy: helpCopySchema.parse(plane.copy.help),
        }).length > 0,
      by: billComesDueAt({ mail, now, zone }),
    };
  } catch (cause) {
    // A copy this cannot read: help reads its own mail once, as if it had seen one (fail closed).
    logFailure("mail push help", cause);
    return { now: true, by: undefined };
  }
}

/** The domains the batch's mail came from, for the followed orders it concerns. */
function senderDomainsOf(batch: MailBatch) {
  return new Set(
    batch.mail.flatMap(({ from }) => {
      const domain = addressIn(from)?.split("@")[1];
      return domain === undefined ? [] : [domain];
    })
  );
}

/**
 * The followed orders a batch concerns (R7-2): those whose store's own domain sent mail in it come
 * forward to now; an order whose store answers on no fixed domain (a Shopify shop) comes forward on
 * any mail, as every one did before round 7. The rest keep their own pace.
 */
async function ordersFor(watch: LookedWatch, batch: MailBatch) {
  const ahead = await ordersAheadOf(db, { userId: watch.userId });
  if (ahead.length === 0) return 0;
  const senders = [...senderDomainsOf(batch)];
  const stores = new Set(
    senders.flatMap((domain) => storeOfSender(domain)?.id ?? [])
  );
  const concerned = ahead.filter(({ store }) => {
    const known = storeById(store);
    if (known === undefined || known.senders.length === 0) return true;
    return stores.has(known.id);
  });
  if (concerned.length === 0) return 0;
  return bringOrdersForward(db, {
    userId: watch.userId,
    ids: concerned.map(({ id }) => id),
    at: new Date(),
  });
}

/** Help's and filing's share of the batch (R7-4): filed in memory, and help owed on a bill. */
async function helpWith(
  watch: LookedWatch,
  batch: LookBatch,
  helper: NonNullable<Helper>,
  plane: ControlPlane
) {
  const key = { userId: watch.userId, provider: watch.provider };
  if (helper.owes) {
    await noteHelpOwed(key, new Date());
    return;
  }
  const bills = billsIn(batch, plane, helper.may.zone);
  if (batch.fellBack || bills.now) {
    await noteHelpOwed(key, new Date());
  } else if (bills.by !== undefined) {
    // Due past the horizon: help reads its own mail the day it comes inside it, and raises it then.
    await noteHelpOwedBy(key, new Date(bills.by));
  }
  await fileFromInbox({
    userId: watch.userId,
    market: watch.market,
    conversation: {
      conversationId: helper.chat.id,
      channel: helper.chat.channel,
    },
    subject: helper.may.subject,
    plane,
    now: Date.now(),
    mail: batch.mail,
  }).catch((cause: unknown) => {
    logFailure("mail push filing", cause);
  });
}

/** What a look handed out, kept for the errand watches that held mail too young to judge (R7-9). */
interface Handed {
  readonly batch: MailBatch;
  readonly held: readonly string[];
}

/**
 * The errand watches a batch served that left mail in it too young to judge (AE135): their counter
 * at or past the batch's start, and short of its end. A watch that read on its own is its poll's.
 */
async function heldBackBy(ids: readonly string[], batch: MailBatch) {
  if (batch.from === undefined) return [];
  const { from } = batch;
  const rows = await Promise.all(
    ids.map((id) => monitorById(db, id).catch(() => undefined))
  );
  return rows.flatMap((row) => {
    if (row?.status !== "active" || row.target.kind !== "reply") return [];
    if (row.target.errand === undefined) return [];
    const at = row.state.reply?.errand?.historyId;
    return at !== undefined &&
      counterAtLeast(at, from) &&
      !counterAtLeast(at, batch.through)
      ? [row.id]
      : [];
  });
}

/**
 * The batch handed again to the watches that held some of it back, once that mail is no longer
 * young (R7-9): what a follow-up's update would place is placed then, with no read of the mailbox.
 * A process that stops meanwhile loses only this: each such watch reads on its own at its poll.
 */
async function handAgain(handed: Handed) {
  await pause(errandMail.youngMs);
  /* oxlint-disable eslint/no-await-in-loop -- Their handful, each under its own lease. */
  for (const id of handed.held) {
    await lowerMonitorNextCheck(db, { id, at: Date.now() }).catch(
      (cause: unknown) => {
        logFailure("mail push look", cause);
      }
    );
    await checkMonitorNow(id, Date.now(), "push", handed.batch).catch(
      (cause: unknown) => {
        logFailure("mail push look", cause);
      }
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * A safety read's check that the mailbox's pushes come (round 7's cold check): mail in their inbox
 * that arrived after the last read through, longer ago than a ping takes, with no ping since, means
 * pushes stopped reaching us for this mailbox, or Google dropped one. Its proof is cleared, so no
 * consumer's poll is covered until a ping comes again, and it is counted (`mail_push.missed`),
 * which pages the founders (AL8). Counts only; never throws.
 */
async function missedBy(
  watch: LookedWatch,
  batch: MailBatch,
  last: { readonly pingedAt: Date | null; readonly readAt: Date | null },
  started: number
) {
  const missed = unannounced({
    mail: batch.mail,
    pingedAt: last.pingedAt?.getTime(),
    readAt: last.readAt?.getTime(),
    startedAt: started,
    graceMs: mailPush.missedAfterMs,
  });
  if (missed.length === 0) return;
  const newest = Math.max(...missed.map(({ receivedAt }) => receivedAt ?? 0));
  await notePushesMissed(
    { userId: watch.userId, provider: watch.provider },
    { before: new Date(newest) }
  ).catch((cause: unknown) => {
    logFailure("mail push safety", cause);
  });
  traceMetric("mail_push.missed", 1, { market: watch.market });
}

/**
 * One look at one mailbox for one connection, and what it came to (counts only), with what it
 * handed out where an errand watch held some of it back as too young to judge.
 */
async function lookAt(
  watch: LookedWatch,
  input: { readonly publishedAt?: number; readonly via: "push" | "safety" }
): Promise<Handed | undefined> {
  const started = Date.now();
  // Their account paused (F51), or a pause nobody could read: their mailbox is not read and its
  // counter stays where it is, so the first look after they resume reads everything since, for
  // the watches, orders and help that wait on it (SAF42).
  const label = { market: watch.market, via: input.via };
  if (!(await mayRunFor([watch.userId], started)).runs) {
    traceMetric("mail_push.look", 1, { ...label, outcome: "paused" });
    return undefined;
  }
  const key = { userId: watch.userId, provider: watch.provider };
  const plane = await planeNow();
  // Every background read of theirs reads the account they prefer (`readWatchedMail` names none,
  // WA3), so only a look at that account serves its watches, its filing and its help.
  // Names and states only, the preferred first: nothing sealed is opened for it.
  const [preferred] = await listConnectorAccounts(
    watch.userId,
    googleProvider
  ).catch(() => []);
  const onPreferred = preferred?.account === watch.account;
  const replyIds = onPreferred
    ? await activeReplyWatches(db, {
        userId: watch.userId,
        limit: mailPush.monitorsPerLook,
      })
    : [];
  const orders = (await ordersAheadOf(db, { userId: watch.userId })).length;
  const helper = onPreferred ? await helperOf(watch, plane) : undefined;
  if (helper?.owes === true) {
    // Help may not read their mail now: owed, so its first sweep that may reads it whole.
    await noteHelpOwed(key, new Date(started)).catch((cause: unknown) => {
      logFailure("mail push help", cause);
    });
  }
  const helped = helper !== undefined && !helper.owes;
  if (replyIds.length === 0 && orders === 0 && !helped) {
    traceMetric("mail_push.look", 1, { ...label, outcome: "nothing_waiting" });
    return undefined;
  }
  const cursor = await watchCursor(key);
  if (!cursor) return undefined;
  let batch: LookBatch;
  try {
    batch = await readMailboxBatch({
      userId: watch.userId,
      account: watch.account,
      market: watch.market,
      subjectHash: watch.subjectHash ?? undefined,
      cursor,
      via: input.via,
      now: started,
    });
  } catch (cause) {
    // A lapsed account, or one that no longer reads mail: nothing can be read until they connect
    // again, and the reply that needs it says so (GPU14).
    if (connectionWordsOf(cause) !== undefined) {
      traceMetric("mail_push.look", 1, { ...label, outcome: "lapsed" });
      return undefined;
    }
    logFailure("mail push look", cause);
    traceMetric("mail_push.look", 1, { ...label, outcome: "failed" });
    return undefined;
  }
  if (batch.fellBack) {
    traceMetric("mail_push.look", 1, { ...label, outcome: "history_expired" });
  }
  if (input.via === "safety") await missedBy(watch, batch, cursor, started);
  if (batch.mail.length === 0 && !batch.fellBack) {
    // A read, a label or an archive changes nothing that waits on new mail: the counter moves on,
    // and every consumer that had everything up to the last hand-out still has (cold check).
    await noteRead(key, {
      historyId: batch.through,
      at: new Date(started),
      handed: false,
    });
    traceMetric("mail_push.look", 1, { ...label, outcome: "no_new_mail" });
    return undefined;
  }
  let woke = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Their handful, oldest first, each under its own lease. */
  for (const id of replyIds) {
    // Due now at the latest, so a push that lands while a look holds it is looked at next (AE129).
    await lowerMonitorNextCheck(db, { id, at: Date.now() }).catch(
      (cause: unknown) => {
        logFailure("mail push look", cause);
      }
    );
    const outcome = await checkMonitorNow(id, Date.now(), "push", batch).catch(
      (cause: unknown) => {
        logFailure("mail push look", cause);
        return undefined;
      }
    );
    if (outcome !== undefined) woke += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const held = await heldBackBy(replyIds, batch).catch((cause: unknown) => {
    logFailure("mail push look", cause);
    return [];
  });
  if (orders > 0 && batch.mail.length > 0) {
    await ordersFor(watch, batch).catch((cause: unknown) => {
      logFailure("mail push look", cause);
    });
  }
  if (helper !== undefined && !helper.owes) {
    await helpWith(watch, batch, helper, plane).catch((cause: unknown) => {
      logFailure("mail push look", cause);
    });
  }
  // Every consumer has had the batch: the mailbox's counter moves on, and its read is fresh.
  await noteRead(key, {
    historyId: batch.through,
    at: new Date(started),
    handed: true,
  });
  traceMetric("mail_push.look", 1, { ...label, outcome: "looked" });
  if (woke > 0) traceMetric("mail_push.woke", woke, { market: watch.market });
  if (input.publishedAt !== undefined) {
    traceMetric("mail_push.lag_ms", Math.max(0, started - input.publishedAt), {
      market: watch.market,
    });
  }
  return held.length > 0 ? { batch, held } : undefined;
}

/** A look held under the mailbox's claim, and the mailbox let go after it, whatever it came to. */
async function heldLook(
  watch: LookedWatch,
  input: { readonly publishedAt?: number; readonly via: "push" | "safety" }
) {
  try {
    return await lookAt(watch, input);
  } finally {
    await endLook({ userId: watch.userId, provider: watch.provider }).catch(
      (cause: unknown) => {
        logFailure("mail push look", cause);
      }
    );
  }
}

/** One connection's share of a ping: the debounce claim, the lead's look, and its trailing ones. */
async function takeFor(
  watch: LookedWatch,
  ping: Pick<MailPushPing, "historyId" | "publishedAt">
) {
  const plane = await planeNow();
  // The mailbox changed, so what a turn of theirs kept of its mail goes now, a debounced ping's
  // included: only where reads are kept at all (SXS2-S1-1), before round 7's one read (SXR3I-7).
  if (featureOnIn(plane, watch.market, "speculation")) {
    await dropHeldReadsOf({
      userId: watch.userId,
      known: [watch.subjectHash ?? undefined],
      why: "ping",
      only: ["mail"],
    });
  }
  if (!featureOnIn(plane, watch.market, "mailPush")) {
    traceMetric("mail_push.ping", 1, { outcome: "off", market: watch.market });
    return;
  }
  const key = { userId: watch.userId, provider: watch.provider };
  const claim = await claimLook(key, {
    now: Date.now(),
    windowMs: mailPush.windowMs,
    settleMs: mailPush.settleMs,
    looksPerHourMax: mailPush.looksPerHourMax,
    leaseMs: mailPush.lookLeaseMs,
  });
  if (claim === undefined) return;
  if (claim === "debounced") {
    traceMetric("mail_push.ping", 1, {
      outcome: "debounced",
      market: watch.market,
    });
    return;
  }
  if (claim === "capped") {
    traceMetric("mail_push.look", 1, {
      outcome: "capped",
      market: watch.market,
      via: "push",
    });
    return;
  }
  // Gmail's history catches up within a few seconds of its push.
  await pause(mailPush.settleMs);
  // What a look held back as too young is handed again beside the trailing looks, never after them.
  const again: Promise<void>[] = [];
  const handAgainLater = (handed: Handed | undefined) => {
    if (handed !== undefined) again.push(handAgain(handed));
  };
  handAgainLater(
    await heldLook(watch, { publishedAt: ping.publishedAt, via: "push" })
  );
  // Every ping is followed by a look that starts after it (round 7's cold check): owed looks are
  // taken a window apart while pings keep owing one, at most the hour's cap in one chain. One still
  // owed past the cap stays owed, so no consumer's poll is covered, and the next ping's chain or
  // the hourly sweep (`owedLooks`) takes it.
  /* oxlint-disable eslint/no-await-in-loop -- One trailing look at a time, a window apart. */
  for (let trailing = 0; trailing < mailPush.looksPerHourMax; trailing += 1) {
    // The rest of the window from the claim, which was `settleMs` before the look.
    await pause(mailPush.windowMs - mailPush.settleMs);
    const owed = await claimOwedLook(key, {
      now: Date.now(),
      looksPerHourMax: mailPush.looksPerHourMax,
      leaseMs: mailPush.lookLeaseMs,
    });
    if (!owed) break;
    await pause(mailPush.settleMs);
    handAgainLater(await heldLook(watch, { via: "push" }));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await Promise.all(again);
}

/**
 * A verified ping, taken after the route answered (never inline). The address leaves scope at the
 * first line: it is never logged, traced or passed to a failure.
 */
export async function takePing(ping: MailPushPing) {
  const watches = await watchesByAddress(mailboxHashOf(ping.address));
  // The address goes no further than its hash.
  const counter = { historyId: ping.historyId, publishedAt: ping.publishedAt };
  if (watches.length === 0) {
    // Acked already, so Pub/Sub never sends it again: counted, and nothing else.
    traceMetric("mail_push.ping", 1, { outcome: "unknown_mailbox" });
    return;
  }
  await Promise.all(
    watches.map((watch) =>
      takeFor(watch, counter).catch((cause: unknown) => {
        logFailure("mail push look", cause);
      })
    )
  );
}

/**
 * The hourly sweep's whole work (GPU7, R7-6): the watches renewed, started and ended, then the
 * safety read of every pushed mailbox no look has read through for `safetyHours`, then every look a
 * ping still owes that no chain took (round 7's cold check). Never throws.
 */
export async function sweepMailPush(now = Date.now()) {
  const renewal = await renewMailPush(now).catch((cause: unknown) => {
    logFailure("mail push renew", cause);
    return undefined;
  });
  const safety = await safetyLooks(now);
  const owed = await owedLooks(now);
  return { ...renewal, safety, owed };
}

/**
 * The looks pings still owe that no chain took (round 7's cold check): one past the hour's cap, or
 * one whose chain ended or died with its process. Each is taken as its chain would have taken it,
 * at most `sweepPerRun` a run, longest since looked at first; meanwhile no consumer of the mailbox
 * is covered, so nothing waits on it. Counts only; never throws.
 */
export async function owedLooks(now = Date.now()) {
  let looked = 0;
  try {
    const plane = await planeNow();
    if ((await productionComposition.openMailPushDoor()) === undefined) {
      return 0;
    }
    const owing = await watchesWithOwedLook({
      now: new Date(now),
      limit: mailPush.sweepPerRun,
    });
    /* oxlint-disable eslint/no-await-in-loop -- One mailbox at a time, a run's handful. */
    for (const watch of owing) {
      if (!featureOnIn(plane, watch.market, "mailPush")) continue;
      const claimed = await claimOwedLook(
        { userId: watch.userId, provider: watch.provider },
        {
          now: Date.now(),
          looksPerHourMax: mailPush.looksPerHourMax,
          leaseMs: mailPush.lookLeaseMs,
        }
      ).catch(() => false);
      if (!claimed) continue;
      await heldLook(watch, { via: "push" }).catch((cause: unknown) => {
        logFailure("mail push look", cause);
      });
      looked += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } catch (cause) {
    logFailure("mail push look", cause);
  }
  return looked;
}

/**
 * The safety read (round 7, R7-6): every pushed mailbox no look has read through for `safetyHours`
 * gets the same look a push would start, at most `sweepPerRun` a run, longest unread first, so a
 * push Google lost costs hours at most and never the mail. Mail it finds that no ping announced
 * ends the mailbox's cover until a ping comes, and pages (`missedBy`). Where push went off in its
 * market the hourly sweep ends the watch instead. Counts only; never throws.
 */
export async function safetyLooks(now = Date.now()) {
  let looked = 0;
  try {
    const plane = await planeNow();
    if ((await productionComposition.openMailPushDoor()) === undefined) {
      return 0;
    }
    const due = await watchesForSafety({
      readBefore: new Date(now - mailPush.safetyHours * hourMs),
      now: new Date(now),
      limit: mailPush.sweepPerRun,
    });
    /* oxlint-disable eslint/no-await-in-loop -- One mailbox at a time, a run's handful. */
    for (const watch of due) {
      if (!featureOnIn(plane, watch.market, "mailPush")) continue;
      const claimed = await claimSafetyLook(
        { userId: watch.userId, provider: watch.provider },
        {
          now: Date.now(),
          readBefore: now - mailPush.safetyHours * hourMs,
          looksPerHourMax: mailPush.looksPerHourMax,
          leaseMs: mailPush.lookLeaseMs,
        }
      ).catch(() => false);
      if (!claimed) continue;
      await heldLook(watch, { via: "safety" }).catch((cause: unknown) => {
        logFailure("mail push safety", cause);
      });
      looked += 1;
      // A ping while it read owes one look, taken now: the safety read claims no window to wait in.
      const owed = await claimOwedLook(
        { userId: watch.userId, provider: watch.provider },
        {
          now: Date.now(),
          looksPerHourMax: mailPush.looksPerHourMax,
          leaseMs: mailPush.lookLeaseMs,
        }
      ).catch(() => false);
      if (owed) {
        await pause(mailPush.settleMs);
        await heldLook(watch, { via: "push" }).catch((cause: unknown) => {
          logFailure("mail push look", cause);
        });
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } catch (cause) {
    logFailure("mail push safety", cause);
  }
  return looked;
}
