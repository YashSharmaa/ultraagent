/**
 * Trips, bills and deliveries from their own Gmail (GAP-23 in part, GAP-40 meanwhile, GAP-43,
 * decision WT8). Mail forwarded to the agent's own address stays refused until its vendor's terms
 * are read (N16), so where they connected Gmail and agreed to the agent coming to them with things
 * of its own, a few of their newest confirmations, e-tickets, bills and delivery mails are filed
 * here every two hours, exactly as a forwarded one is (AM6: a model proposes facts and only those
 * found word for word in the mail are kept), and followed (AM14): a flight's check-in the day
 * before, a trip's change, a bill the day before it is due, and an order the morning it arrives.
 * Nothing is said when they are filed, since they did not send them: only what follows is.
 *
 * Where their mailbox is pushed (round 7, R7-2), each push look hands filing its one batch of new
 * mail in memory, and code reads which of it the search would have asked for (`fileable`, subject
 * and first words); the search itself then runs at most once a day, for a filing that failed.
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import { mailPush } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { MailSeen } from "@core/monitors/check";
import type { Ctl } from "@core/ports/common";
import {
  filingMessages,
  groundedFiling,
  parseProposal,
} from "@core/agent-mail/filing";
import { scanForCards } from "@core/safety/card-guard";
import { db } from "@db";
import { fileItem, markFiledNotified, wasFiled } from "@db/services/agent-mail";
import { takeRequestSlot } from "@db/services/request-windows";
import { onGoogleAccount } from "../google-workspace/client";
import {
  countConsumerRead,
  coveredBy,
  pushedMailboxOf,
} from "../mail-push/batch";
import { auditLater, logFailure } from "../messaging/trace";
import { incognitoAnywhere } from "../rights/keeping";
import { offerTripFromMail } from "../trips/mail";
import { followFiled } from "./filed";
import { monitorsOn } from "./switch";

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;
/** How often one person's inbox is looked through for these. */
const everyMs = 2 * hourMs;
/** Mails filed in one look, at most: each is one model call. */
const perLook = 5;
/** Mails one look reads the summaries of, at most. */
const maxResults = 10;
const readLimitMs = 10_000;
const filingLimitMs = 30_000;
const filingTokens = 600;

/** What their inbox is asked for: travel, bills and deliveries. One list for the search and code. */
const filingTerms = [
  "e-ticket",
  "itinerary",
  "booking confirmation",
  "booking confirmed",
  "flight confirmation",
  "your flight",
  "boarding pass",
  "pnr",
  "invoice",
  "bill is ready",
  "payment due",
  "amount due",
  "out for delivery",
  "arriving today",
  "arriving tomorrow",
  "has shipped",
  "order confirmed",
] as const;

/** What their inbox is asked: travel, bills and deliveries of the last two days, no promotions. */
const inboxQuery = [
  "newer_than:2d",
  "-category:promotions",
  "-category:social",
  "(",
  filingTerms
    .map((term) => (term.includes(" ") || term === "pnr" ? `"${term}"` : term))
    .join(" OR "),
  ")",
].join(" ");

/** How far back a batch's mail is filed: the search's own two days. */
const filingWindowMs = 2 * dayMs;

// The terms hold letters, a hyphen and spaces only, so each is its own pattern, spaces widened.
const termPattern = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(?:${filingTerms
    .map((term) => term.replaceAll(" ", "\\s+"))
    .join("|")})(?:$|[^\\p{L}\\p{N}])`,
  "iu"
);

/**
 * Whether a message a push look handed over is one the search would have asked for (round 7,
 * R7-2), read by code over its subject and first words alone: a filing word, not a promotion, a
 * social mail, spam or trash, and from the last two days. Its body is read only once it is filed.
 */
function fileable(message: MailSeen, now: number) {
  const labels = message.labels ?? [];
  if (
    labels.some((label) =>
      /^(?:CATEGORY_PROMOTIONS|CATEGORY_SOCIAL|SPAM|TRASH)$/u.test(label)
    )
  ) {
    return false;
  }
  const at = message.receivedAt ?? Date.parse(message.date ?? "");
  if (Number.isFinite(at) && at < now - filingWindowMs) return false;
  return termPattern.test(`${message.subject ?? ""}\n${message.snippet ?? ""}`);
}

/** The key a mail of theirs is filed under, so it is filed once and its id is not kept. */
function sourceIdOf(messageId: string) {
  return `gmail:${createHash("sha256").update(messageId).digest("hex").slice(0, 32)}`;
}

/**
 * Whether filing's own search may run now. On a pushed mailbox every look hands filing its batch
 * (round 7, R7-2), so its own search runs at most once every `filingSafetyHours`, for a filing that
 * failed; elsewhere at most once every two hours per person, across every replica, as before.
 */
async function ownSearchAllowed(input: {
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly plane: ControlPlane;
  readonly now: number;
}) {
  const pushed = await pushedMailboxOf(input.userId, input.plane);
  const covered =
    pushed !== undefined && coveredBy(pushed, pushed.historyId, input.now);
  const allowed = await takeRequestSlot(db, {
    door: covered ? "inbox-filing-safety" : "inbox-filing",
    source: input.subject,
    windowMs: covered ? mailPush.filingSafetyHours * hourMs : everyMs,
    perSource: 1,
    perEveryone: 10_000,
    now: input.now,
  });
  if (allowed) countConsumerRead("filing", "own_read", input.market);
  else if (covered) countConsumerRead("filing", "covered", input.market);
  return allowed;
}

/**
 * One person's newest travel, bill and delivery mail, filed and followed. A person nothing may be
 * said to, or who has not agreed to the agent's own help, is never read (`mayOfferHelp`'s answer,
 * passed in, by help's sweep or a push look). Its own search at most once every two hours per
 * person across every replica, or a day where a push look hands it each batch (`mail`, R7-2).
 */
export async function fileFromInbox(input: {
  readonly userId: string;
  readonly market: string;
  readonly conversation: {
    readonly conversationId: string;
    readonly channel: string;
  };
  readonly subject: string;
  readonly plane: ControlPlane;
  readonly now: number;
  /** A push look's one batch of their new mail (R7-2): filed from it, with no search. */
  readonly mail?: readonly MailSeen[] | undefined;
}) {
  if (!monitorsOn(input.plane, input.market)) return 0;
  // Nothing is filed for someone with a chat in incognito (decision RR13). The next look after it
  // ends reads the last two days again, so nothing is lost for a window shorter than that.
  if (await incognitoAnywhere(input.userId)) return 0;
  const { mail } = input;
  if (mail === undefined && !(await ownSearchAllowed(input))) return 0;
  const stack = productionComposition.stackFor(input.market);
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(readLimitMs),
    correlationHash: input.subject,
    consumer: "filing",
  });
  if (!(await stack.available("mail", ctl()).catch(() => false))) return 0;
  if (mail !== undefined) countConsumerRead("filing", "batch", input.market);
  // A push look's batch, read by code for what the search would have asked for; or the search.
  const found =
    mail === undefined
      ? await onGoogleAccount({
          userId: input.userId,
          stack,
          ability: "mail.read",
          ctl,
          execute: (gated, access, callCtl) =>
            gated.mail.search(
              { access, text: inboxQuery, maxResults },
              callCtl
            ),
        })
      : mail
          .filter((message) => fileable(message, input.now))
          .slice(0, maxResults);
  const retentionDays =
    ownEntry(input.plane.markets, input.market)?.retention.messagesDays ?? 90;
  let filed = 0;
  for (const message of found) {
    if (filed >= perLook) break;
    const sourceId = sourceIdOf(message.id);
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful, in a line.
    if (await wasFiled(db, input.userId, sourceId)) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const thread = await onGoogleAccount({
      userId: input.userId,
      stack,
      ability: "mail.read",
      ctl,
      execute: (gated, access, callCtl) =>
        gated.mail.readThread({ access, threadId: message.threadId }, callCtl),
    }).catch(() => undefined);
    const full = thread?.messages.find((each) => each.id === message.id);
    if (!full) continue;
    // The card guard reads the mail's own words before any model does.
    const text = scanForCards(full.body).scrubbed;
    const subjectLine = full.subject ?? "";
    // oxlint-disable-next-line eslint/no-await-in-loop -- One model call a mail, in a line.
    const proposal = await promptsFor({ market: input.market })
      .then((prompts) =>
        stack.llm.complete(
          {
            route: "memory",
            messages: filingMessages(prompts, { subject: subjectLine, text }),
            // A mail in their own inbox, never a group chat's words (BV1, MFV3).
            inGroup: false,
            maxOutputTokens: filingTokens,
          },
          {
            market: input.market,
            signal: AbortSignal.timeout(filingLimitMs),
            correlationHash: input.subject,
          }
        )
      )
      .then(({ text: answer }) => parseProposal(answer))
      .catch((cause: unknown) => {
        logFailure("inbox filing", cause);
        return undefined;
      });
    const grounded = groundedFiling({ proposal, subject: subjectLine, text });
    // Only what can be followed is kept: a trip, a bill or an order. Anything else stays in their mail.
    if (
      grounded.kind !== "trip" &&
      grounded.kind !== "bill" &&
      grounded.kind !== "order"
    ) {
      continue;
    }
    const receivedAt = Date.parse(full.date ?? "");
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const row = await fileItem(db, {
      userId: input.userId,
      kind: grounded.kind,
      sourceId,
      facts: grounded.facts,
      receivedAt: new Date(Number.isNaN(receivedAt) ? input.now : receivedAt),
      expiresAt: new Date(input.now + retentionDays * dayMs),
    });
    if (!row) continue;
    // They did not send it: filing it says nothing. What follows it does.
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await markFiledNotified(db, row.id);
    filed += 1;
    auditLater({
      type: "agent_mail.filed",
      actor: { kind: "agent" },
      subject: input.subject,
      market: input.market,
      reasonCode: `${grounded.kind}_inbox`,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await followFiled({
      userId: input.userId,
      market: input.market,
      conversation: input.conversation,
      item: { id: row.id, kind: grounded.kind, facts: grounded.facts },
      now: input.now,
    }).catch((cause: unknown) => {
      logFailure("inbox follow", cause);
    });
    // A flight ticket is offered as a trip to look after, once (9C, TR2).
    if (grounded.kind === "trip") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await offerTripFromMail({
        userId: input.userId,
        market: input.market,
        conversationId: input.conversation.conversationId,
        text,
        subject: subjectLine,
        filedItemId: row.id,
        now: input.now,
      }).catch((cause: unknown) => {
        logFailure("inbox trip", cause);
      });
    }
  }
  return filed;
}
