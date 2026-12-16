/**
 * Whose mailbox the work desk's background reads go to (wave 9, 9E, decision WA13; wave 8
 * leftover 14): Gmail where they connected Google, else Outlook where they connected Microsoft,
 * else an Outlook connected through the app-connection service, which is read through the same
 * Outlook tools (OLK2). A reply watch or a chaser keeps the mailbox it was made on (`mailbox` on
 * its target); a brief reads the one they have now.
 *
 * And the one read that differs: Gmail is asked in its own query words, and Outlook in KQL through
 * Graph's `$search`, which takes no date, so a date window is held here, in code, on what each
 * message says it was.
 */
import { records as recordsCaps } from "@config/settings";
import type { MailMessageSummary } from "@core/ports/mail";
import { mailCountIn, recordsSource } from "@core/records/evidence";
import { db } from "@db";
import { activeAppAccount } from "@db/services/app-connections";
import { listConnectorAccounts } from "@db/services/connectors";
import { evidenceOfTask, takeRowThreadRead } from "@db/services/tasks";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { logFailure } from "@agent/lib/messaging/trace";

/** The providers whose mailbox the work desk reads. */
const mailboxes = ["google", "microsoft"] as const;

export type Mailbox = (typeof mailboxes)[number];

/**
 * Whose rows offer the mail tools of the work desk's mailbox (`tool-scope.ts`): our own Google and
 * Microsoft grants, and an Outlook the app-connection service holds (OLK2), which the Outlook tools
 * serve through the relay. Teams and Microsoft's files keep `["microsoft"]` alone.
 */
export const mailboxOffers = ["google", "microsoft", "app:outlook"] as const;

/**
 * Their Gmail if Google is connected and working, else their Outlook if Microsoft is, else an
 * Outlook the app-connection service holds, active, else Gmail.
 */
export async function workMailboxOf(userId: string): Promise<Mailbox> {
  const accounts = await listConnectorAccounts(userId).catch(() => []);
  const working = (provider: Mailbox) =>
    accounts.some(
      (account) => account.provider === provider && account.status === "active"
    );
  if (working("google")) return "google";
  if (working("microsoft")) return "microsoft";
  const held = await activeAppAccount(userId, "outlook").catch(() => undefined);
  if (held !== undefined) return "microsoft";
  return "google";
}

/** A name or an address as a search term: letters, digits and an address's own marks only. */
export function searchTerm(said: string) {
  const term = said.replaceAll(/[^\p{L}\p{M}\p{N}@._+' -]/gu, "").trim();
  return term.includes(" ") ? `"${term.replaceAll('"', "")}"` : term;
}

/** Messages that say they were sent or received inside the window, and none that cannot say. */
export function within(
  messages: readonly MailMessageSummary[],
  window: { readonly from: number; readonly until?: number | undefined }
) {
  return messages.filter((message) => {
    const at = Date.parse(message.date ?? "");
    return (
      !Number.isNaN(at) &&
      at >= window.from &&
      (window.until === undefined || at <= window.until)
    );
  });
}

/**
 * A job's read of a mailbox once a count of that mailbox has answered it (QCN35): the worker answers
 * from the count's rows, so a fresh search of it is not made, and a thread is read only where a
 * listed row turns on it, to give that row a reason, at most `records.threadReads` a job, counted
 * under the job's lock. Undefined: read on (no job, no such count, or its record unread). Otherwise
 * the note the worker is handed in place of the read, worded as what to do next. On the live ask of
 * 2026-12-03 the worker read on for a minute after the count, and its findings replaced the answer.
 */
export async function heldAfterCount(
  auth: Parameters<typeof taskWorkerIdentity>[0],
  provider: Mailbox,
  call: { readonly thread?: string | undefined }
): Promise<string | undefined> {
  const worker = taskWorkerIdentity(auth);
  if (worker === undefined) return undefined;
  const reader =
    provider === "google" ? "gmail-read-thread" : "outlook-read-thread";
  const most = String(recordsCaps.threadReads);
  try {
    const kept = await evidenceOfTask(db, worker.taskId);
    const count = mailCountIn(
      kept.flatMap((item) =>
        item.kind === "connector" && item.source === recordsSource
          ? [item.text]
          : []
      ),
      provider
    );
    if (count === undefined) return undefined;
    if (call.thread === undefined) {
      return `Not searched: a count of this mailbox has answered this job. Answer from its rows. To give a listed row a reason, read that row's own thread with ${reader} by the row's thread, at most ${most}.`;
    }
    if (!count.threads.has(call.thread)) {
      return `Not read: after a count of this mailbox, only a listed row's own thread is read, by the row's thread. Answer from the rows.`;
    }
    const taken = await takeRowThreadRead(db, worker.taskId, {
      thread: call.thread,
      most: recordsCaps.threadReads,
    });
    return taken === false
      ? `Not read: this job has read the ${most} threads a count allows. Answer from the rows and what you read.`
      : undefined;
  } catch (cause) {
    logFailure("records reads after a count", cause);
    return undefined;
  }
}
