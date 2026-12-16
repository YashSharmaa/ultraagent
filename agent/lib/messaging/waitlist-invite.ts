/**
 * The invite an operator sent a lead on the landing site's list from the console (WLM31), mailed from
 * the minute sweep beside the welcome note, in the agent's process, since the web app's layer may
 * not reach the composition root. Up to `waitlistWelcome.perSweep` due rows a sweep, oldest first,
 * in the same day's room as the welcome notes (one door), from the same sender and from-name. An
 * invite an operator asked for is never dropped for being late, but a link that ran out while it
 * waited is mailed nothing and shows as lapsed (WLM37), read from the lead's own row (WLA3); and a
 * lead blocked since, by its mark or its email's domain, is mailed nothing, its link taken back,
 * with no room used (WLA10). Each row is held before its send, so it goes once (WLM36). Only the
 * email and the sealed code are opened, once each, to send it; the name never is. No address,
 * code, link, domain or name goes into a log line, a ledger row or a counter: failures by tag alone.
 */
import { productionComposition } from "@compose/production";
import { closedBeta, waitlistWelcome } from "@config/settings";
import { waitlistReadyEmail } from "@core/beta/waitlist-welcome";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { takeRequestSlot } from "@db/services/request-windows";
import {
  claimWaitlistInvite,
  countWaitlistInvite,
  dueWaitlistInvites,
  emailUnderBlocked,
  inviteBlockedAtSend,
  inviteFailed,
  inviteSent,
  listBlockedDomains,
  openLeadEmail,
  openLeadInvite,
} from "@db/services/waitlist-leads";
import { publicWebOrigin } from "@shared/environment/origin";
import { logFailure } from "./trace";

const hourMs = 60 * 60 * 1000;
const sendMs = 15_000;

type Result = "sent" | "failed" | "held" | "blocked";

/**
 * How many of each a sweep did. Nothing at all where no sender serves the deployment, or where it
 * has no public address of its own for the invite's link: the link is never on a fixed address.
 */
export async function sendWaitlistInvites(now: number) {
  const limits = waitlistWelcome;
  const done: Record<Result, number> = {
    sent: 0,
    failed: 0,
    held: 0,
    blocked: 0,
  };
  const sender = await productionComposition.statusMail();
  const domain = sender?.port.domain();
  const origin = publicWebOrigin();
  if (sender === undefined || domain === undefined || origin === undefined)
    return done;
  const due = await dueWaitlistInvites(db, limits.perSweep, now);
  if (due.length === 0) return done;
  const { plane } = await productionComposition.source.effective();
  const { secretEncryptionKey: key } = await getInstallationSecrets();
  // Read once a sweep, and only when something is due (WLA10).
  const blockedDomains = await listBlockedDomains(db);
  const from = {
    address: `${closedBeta.acceptanceSender}@${domain}`,
    name: fillName(plane, plane.copy.welcomeLetter.fromName),
  };
  const leaveUrl = new URL("/waitlist", origin).href;
  /* oxlint-disable eslint/no-await-in-loop -- One mail at a time, each marked before the next. */
  for (const row of due) {
    if (!row.open) {
      // Its link no longer opens: nothing mailed, and the row shows as lapsed, so a founder's
      // invite again makes a new one (WLM37, WLA5).
      if (await claimWaitlistInvite(db, row, now)) done.failed += 1;
      continue;
    }
    // Opened once, here, for the block's domain and the send alike; a seal that does not open
    // counts as a failed send below.
    let email: string | undefined;
    try {
      email = openLeadEmail(row, key);
    } catch {
      email = undefined;
    }
    if (row.blocked || emailUnderBlocked(email, blockedDomains)) {
      // Blocked since it was made: mailed nothing, its link taken back, no room used (WLA10).
      if (await inviteBlockedAtSend(db, row)) done.blocked += 1;
      continue;
    }
    // The welcome notes' own window of a day, under the mail plan's daily cap: one room for both.
    const room = await takeRequestSlot(db, {
      door: "waitlist_welcome",
      source: "sweep",
      windowMs: 24 * hourMs,
      perSource: limits.perDay,
      perEveryone: limits.perDay,
      now,
    });
    if (!room) {
      done.held += 1;
      break;
    }
    // Held by this sweep alone, so no other sweep sends it too (WLM36).
    if (!(await claimWaitlistInvite(db, row, now))) continue;
    try {
      // Throws where a seal does not open, which counts as a failed send.
      if (email === undefined)
        throw new Error("The lead's email did not open.");
      const code = openLeadInvite(row, key);
      const letter = waitlistReadyEmail({
        copy: plane.copy,
        name: plane.product.name,
        link: new URL(`/i/${code}`, origin).href,
        leaveUrl,
        until: row.expiresAt.getTime(),
        sentAt: now,
      });
      await sender.port.send(
        {
          from,
          to: [email],
          subject: letter.subject,
          text: letter.text,
          html: letter.html,
          // The same key on every try of this link, so the mail service never sends it twice.
          idempotencyKey: `waitlist-invite-${row.leadHash}-${row.linkHash.slice(0, 32)}`,
        },
        { market: "deployment", signal: AbortSignal.timeout(sendMs) }
      );
    } catch (cause) {
      logFailure("waitlist invite send", cause);
      await inviteFailed(db, {
        leadHash: row.leadHash,
        linkHash: row.linkHash,
        dueAt: row.inviteDueAt,
        maxTries: limits.maxTries,
      });
      done.failed += 1;
      continue;
    }
    // It went: a mark that fails now leaves the row held, reading sent since its claim (WLA18), so
    // neither a sweep nor a founder's 'send it again' mails it twice, and the send counted.
    await inviteSent(db, row, now).catch((cause: unknown) => {
      logFailure("waitlist invite mark", cause);
    });
    done.sent += 1;
  }
  for (const result of ["sent", "failed", "held", "blocked"] as const) {
    for (let count = 0; count < done[result]; count += 1) {
      await countWaitlistInvite(db, { result, at: now }).catch(
        (cause: unknown) => {
          logFailure("sweep waitlist invite", cause);
        }
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return done;
}
