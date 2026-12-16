/**
 * The welcome note of the landing site's list (WLM3), sent from the minute
 * sweep in the agent's process, since the web app's layer may not reach the composition root. Up to
 * `waitlistWelcome.perSweep` due rows a sweep, oldest first: one a day late is dropped unsent, one
 * past the day's room waits for the next sweep, one to an address sent a note within the day is
 * cleared unsent, and the rest go from the deployment's own address on its mail domain. Only the email is opened, once, to send it; the name never is. No
 * address, name or subject goes into a log line, a ledger row or a counter: failures by tag alone.
 * A lead at or under a blocked domain is cleared unsent, since the note promises a letter a block
 * withholds (WLA29); a lead blocked by its own mark is never read as due.
 */
import { productionComposition } from "@compose/production";
import { closedBeta, waitlistWelcome } from "@config/settings";
import { waitlistWelcomeEmail } from "@core/beta/waitlist-welcome";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import {
  giveBackAmount,
  takeAmount,
  takeRequestSlot,
} from "@db/services/request-windows";
import {
  claimWaitlistWelcome,
  countWaitlistWelcome,
  dueWaitlistWelcomes,
  emailUnderBlocked,
  listBlockedDomains,
  openLeadEmail,
  welcomeDropped,
  welcomeFailed,
  welcomeSent,
} from "@db/services/waitlist-leads";
import { publicWebOrigin } from "@shared/environment/origin";
import { logFailure } from "./trace";

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;
const sendMs = 15_000;

type Result = "sent" | "failed" | "late" | "held" | "repeat" | "blocked";

/**
 * How many of each a sweep did. Where the note is off, no sender serves, or the deployment has no
 * public address of its own for the note's leave link, nothing is sent, and a row a day late is
 * still cleared unsent.
 */
export async function sendWaitlistWelcomes(now: number) {
  const limits = waitlistWelcome;
  const done: Record<Result, number> = {
    sent: 0,
    failed: 0,
    late: 0,
    held: 0,
    repeat: 0,
    blocked: 0,
  };
  const sender = limits.onJoin
    ? await productionComposition.statusMail()
    : undefined;
  const domain = sender?.port.domain();
  // The note's leave link is on this deployment's own address, never a fixed one.
  const origin = publicWebOrigin();
  const due = await dueWaitlistWelcomes(db, limits.perSweep);
  if (due.length === 0) return done;
  const ready =
    sender === undefined || domain === undefined || origin === undefined
      ? undefined
      : await letterFrom(domain, origin);
  // Read once a sweep, and only when a note can go (WLA29).
  const blockedDomains =
    ready === undefined ? [] : await listBlockedDomains(db);
  /* oxlint-disable eslint/no-await-in-loop -- One mail at a time, each marked before the next. */
  for (const row of due) {
    const dueAt = row.welcomeDueAt ?? new Date(0);
    if (now - dueAt.getTime() > limits.withinHours * hourMs) {
      await welcomeDropped(db, row.leadHash);
      done.late += 1;
      continue;
    }
    if (sender === undefined || ready === undefined) continue;
    // Opened once, before any room is taken, for the block's domain and the send alike; a seal
    // that does not open counts as a failed send below.
    let email: string | undefined;
    try {
      email = openLeadEmail(row, ready.key);
    } catch {
      email = undefined;
    }
    if (emailUnderBlocked(email, blockedDomains)) {
      await welcomeDropped(db, row.leadHash);
      done.blocked += 1;
      continue;
    }
    // One window of a day for everyone, under the mail plan's own daily cap.
    const room = await takeRequestSlot(db, {
      door: "waitlist_welcome",
      source: "sweep",
      windowMs: dayMs,
      perSource: limits.perDay,
      perEveryone: limits.perDay,
      now,
    });
    if (!room) {
      done.held += 1;
      break;
    }
    // Held by this sweep alone, so no other sweep sends it too (WLM8).
    if (!(await claimWaitlistWelcome(db, row.leadHash))) continue;
    // One note an address a day, by the row's keyed hash, whoever joined it and however often:
    // a repeat is cleared unsent, and a failed send gives its place back (WLM8).
    const once = {
      door: "waitlist_welcome_address",
      source: row.leadHash,
      windowStart: new Date(Math.floor(now / dayMs) * dayMs),
      amount: 1,
    };
    if (!(await takeAmount(db, { ...once, ceiling: limits.perAddress }))) {
      done.repeat += 1;
      continue;
    }
    try {
      // A seal that did not open counts as a failed send.
      if (email === undefined)
        throw new Error("The lead's email did not open.");
      await sender.port.send(
        {
          from: ready.from,
          to: [email],
          subject: ready.letter.subject,
          text: ready.letter.text,
          html: ready.letter.html,
          // The same key on every try, so the mail service never sends it twice.
          idempotencyKey: `waitlist-welcome-${row.leadHash}`,
        },
        { market: "deployment", signal: AbortSignal.timeout(sendMs) }
      );
    } catch (cause) {
      logFailure("waitlist welcome send", cause);
      await giveBackAmount(db, once);
      await welcomeFailed(db, {
        leadHash: row.leadHash,
        dueAt,
        maxTries: limits.maxTries,
      });
      done.failed += 1;
      continue;
    }
    await welcomeSent(db, row.leadHash, now);
    done.sent += 1;
  }
  for (const result of [
    "sent",
    "failed",
    "late",
    "held",
    "repeat",
    "blocked",
  ] as const) {
    for (let count = 0; count < done[result]; count += 1) {
      await countWaitlistWelcome(db, { result, at: now }).catch(
        (cause: unknown) => {
          logFailure("sweep waitlist welcome", cause);
        }
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return done;
}

/** The letter, its sender and the key that opens an address, built once a sweep. */
async function letterFrom(domain: string, origin: string) {
  const { plane } = await productionComposition.source.effective();
  const { secretEncryptionKey: key } = await getInstallationSecrets();
  const letter = waitlistWelcomeEmail({
    copy: plane.copy,
    name: plane.product.name,
    leaveUrl: new URL("/waitlist", origin).href,
  });
  const from = {
    address: `${closedBeta.acceptanceSender}@${domain}`,
    name: fillName(plane, plane.copy.welcomeLetter.fromName),
  };
  return { letter, from, key };
}
