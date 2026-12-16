/**
 * Mail for the tools, through the mail port: Gmail, and Outlook on a Microsoft account, which
 * are the same calls on another provider's grant. A search and a thread come back with secrets
 * and sign-in codes taken out (`core/safety/connector-text.ts`), and the tool hands them on
 * through `read.ts`, so what a model reads is framed as data and the session counts as having
 * read it.
 */
import { createHash } from "node:crypto";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { connectorTextShown, loginCodesIn } from "@core/safety/connector-text";
import { mailOrganizeActions } from "@core/ports/mail";
import type { MailOrganizeAction } from "@core/ports/mail";
import type { ConnectorProvider } from "@core/ports/connector";
import type { MailSearchResult } from "@core/ports/mail";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { noteMailListed } from "@agent/lib/messaging/mail-listed";
import { withConnectedAccount } from "./client";

/** Whose mail: Google's unless a tool says otherwise. */
type MailProvider = Extract<ConnectorProvider, "google" | "microsoft">;

export const GMAIL_UPDATE_ACTIONS = mailOrganizeActions;
export type GmailUpdateAction = MailOrganizeAction;

/** What someone would say, more or less, to want each of these. */
export const mailUpdateWords: Readonly<
  Record<
    GmailUpdateAction,
    { readonly said: RegExp; readonly asked: (mail: string) => string }
  >
> = {
  // "Remove", "rm", "delete" and "bin" are Trash's, not this (OQ4): archive is said as archive.
  archive: {
    said: /\b(?:archive|clear|tidy|clean up|hide)\b/iu,
    asked: (mail) => `archive ${mail}`,
  },
  move_to_inbox: {
    said: /\b(?:inbox|unarchive|bring (?:it |them |that |those )?back|move (?:it |them |that |those )?back)\b/iu,
    asked: (mail) => `move ${mail} to your inbox`,
  },
  mark_read: {
    said: /\b(?:read|seen|padh)\b/iu,
    asked: (mail) => `mark ${mail} as read`,
  },
  mark_unread: {
    said: /\bunread\b/iu,
    asked: (mail) => `mark ${mail} as unread`,
  },
  star: { said: /\bstar\b/iu, asked: (mail) => `star ${mail}` },
  unstar: { said: /\bunstar\b/iu, asked: (mail) => `unstar ${mail}` },
  // Into Trash, kept there 30 days (FJ2). A pre-filter only: words that are not these ask.
  trash: {
    said: /\b(?:delete|trash|bin|remove|rm|get rid|clean up|clear out|hatao|hata do|mita do)\b|हटा|मिटा/iu,
    asked: (mail) => `move ${mail} to Trash`,
  },
};

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

export const gmailSendSchema = z.object({
  bcc: z.array(formats.email()).max(20).default([]),
  body: z.string().min(1).max(100_000),
  cc: z.array(formats.email()).max(20).default([]),
  inReplyTo: z.string().max(998).optional(),
  subject: z.string().min(1).max(998),
  threadId: z.string().max(200).optional(),
  to: z.array(formats.email()).min(1).max(20),
});

type Outgoing = z.infer<typeof gmailSendSchema>;

/**
 * What a draft waiting for its permission does, in our words after "I'll", as its question says it
 * (PW5): who it is to, where it is kept, and that it sends nothing. The caller parses the call;
 * one that cannot be read throws there, so the link names nothing and the call asks once connected.
 */
export function draftWords(
  { to, cc, bcc }: Pick<Outgoing, "to" | "cc" | "bcc">,
  app: "Gmail" | "Outlook"
) {
  return `save a draft to ${[...to, ...cc, ...bcc].join(", ")} in your ${app} (it won't send)`;
}

/**
 * The exact thing a yes was a yes to: every recipient, the subject, the words and the thread.
 * It is the id the message goes out under, so a retry of the same approved call sends it once.
 */
function sorted(values: readonly string[]) {
  return values.map((value) => value.toLowerCase()).toSorted();
}

export function mailActionHash(callId: string, mail: Outgoing) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        callId,
        to: sorted(mail.to),
        cc: sorted(mail.cc),
        bcc: sorted(mail.bcc),
        subject: mail.subject,
        body: mail.body,
        threadId: mail.threadId ?? null,
      })
    )
    .digest("hex");
}

function shownSummary<
  T extends {
    readonly snippet: string;
    readonly subject: string | undefined;
  },
>(message: T) {
  return {
    ...message,
    subject: message.subject ? connectorTextShown(message.subject, 500) : null,
    snippet: connectorTextShown(message.snippet, 500),
  };
}

/**
 * Whether a search handed over everything that matched, on the mailbox's own word: no next page,
 * and every message it found read. Unsaid is not whole (SF5).
 */
function handedOverAll(found: MailSearchResult) {
  return found.more === false && (found.unreadIds ?? []).length === 0;
}

export async function searchGmail(
  ctx: Ctx,
  query: string,
  maxResults: number,
  provider: MailProvider = "google"
) {
  const found = await withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.read",
    (stack, access, ctl) =>
      stack.mail.search({ access, text: query, maxResults }, ctl)
  );
  const whole = handedOverAll(found);
  const turn = turnAttributes(ctx.session.auth);
  if (turn) await noteMailListed(turn.turnKey, whole);
  const messages = found.map((message) =>
    Object.assign(shownSummary(message), {
      holdsSignInCode:
        loginCodesIn(`${message.subject ?? ""}\n${message.snippet}`).length > 0,
    })
  );
  // The mailbox's own word that more matched than this page (SF5), so the read can go on (SXS3-12).
  return Object.assign(messages, { whole, more: found.more === true });
}

/** A screened read as the tools hand it back: a record of its fields. */
const readRecordSchema = z.record(z.string(), z.json());

/**
 * A search's screened read, with our own line beside it where the mailbox handed over all that
 * matched (SF5), so a count of them is said as all of them and never as the newest so many.
 */
export function withEveryMatch<Read>(
  read: Read,
  messages: { readonly whole: boolean }
) {
  const record = readRecordSchema.safeParse(read);
  if (!messages.whole || !record.success) return read;
  return {
    ...record.data,
    every_match:
      "These are all the emails that matched, with none left over: give their count as all of them, never as your most recent so many, and offer no more of them.",
  };
}

/** The most one search hands over: the search tools' own `maxResults` bound. */
const searchMost = 25;

/**
 * Gmail's next page of the same search (SXS3-12): its own `before:` at the oldest mail handed over,
 * in epoch seconds as Gmail reads them, in place of any `before:` the search already had. The time
 * Gmail received it where the mailbox said, else its Date line. Undefined where nothing handed over
 * has a time code can read, so no page is named that could skip mail.
 */
export function nextPageQuery(
  query: string,
  messages: readonly {
    readonly date?: string | undefined;
    readonly receivedAt?: number | undefined;
  }[]
) {
  const times = messages.flatMap(({ date, receivedAt }) => {
    const at = receivedAt ?? Date.parse(date ?? "");
    return Number.isFinite(at) ? [at] : [];
  });
  if (times.length === 0) return undefined;
  const oldest = Math.floor(Math.min(...times) / 1000);
  const rest = query
    .replaceAll(/(?:^|\s)before:\S+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return `${rest} before:${String(oldest)}`.trim();
}

/**
 * A search's screened read, with our own line beside it where the mailbox said more matched than
 * it handed over (SF5, SXS3-12): for Gmail the exact query that reads the next ones, and for a
 * mailbox whose search here takes no next page, how to see more. The words are code's own, a tool
 * result's note, kept in code as every tool's result notes still are (as SXS1-3's were), and no
 * tool takes a new word for it, so every turn's room under the compaction line stays as it was.
 */
export function withMoreMatched<Read>(
  read: Read,
  messages: readonly {
    readonly date?: string | undefined;
    readonly receivedAt?: number | undefined;
  }[] & { readonly more: boolean },
  query: string,
  provider: MailProvider
) {
  const record = readRecordSchema.safeParse(read);
  if (!messages.more || !record.success) return read;
  const count = String(messages.length);
  const next =
    provider === "google" ? nextPageQuery(query, messages) : undefined;
  const line =
    next !== undefined
      ? `More matched than these ${count}. For the next ones, search again with this query: ${JSON.stringify(next)}`
      : messages.length < searchMost
        ? `More matched than these ${count}: ask for up to ${String(searchMost)} at once, or narrow the words for the rest.`
        : `More matched than these ${count}: narrow the words for the rest.`;
  return { ...record.data, more_matched: line };
}

export async function readGmailThread(
  ctx: Ctx,
  threadId: string,
  provider: MailProvider = "google"
) {
  const thread = await withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.read",
    (stack, access, ctl) => stack.mail.readThread({ access, threadId }, ctl)
  );
  return {
    id: thread.id,
    messages: thread.messages.map(({ body, ...message }) =>
      Object.assign(shownSummary(message), {
        body: connectorTextShown(body),
        holdsSignInCode: loginCodesIn(body).length > 0,
      })
    ),
  };
}

/** The codes in one message of a thread, and nothing else from it. Only after their yes. */
export async function readSignInCodes(
  ctx: Ctx,
  threadId: string,
  messageId: string,
  provider: MailProvider = "google"
) {
  const thread = await withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.read",
    (stack, access, ctl) => stack.mail.readThread({ access, threadId }, ctl)
  );
  const message = thread.messages.find(({ id }) => id === messageId);
  return message
    ? loginCodesIn(`${message.subject ?? ""}\n${message.body}`)
    : [];
}

export async function updateGmail(
  ctx: Ctx,
  messageIds: string[],
  action: GmailUpdateAction,
  provider: MailProvider = "google"
) {
  const done = await withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.organize",
    (stack, access, ctl) =>
      stack.mail.organize({ access, messageIds, action }, ctl)
  );
  return { action, updatedCount: done.updated };
}

function outgoing(ctx: Ctx, payload: Outgoing) {
  return {
    ...payload,
    idempotencyId: mailActionHash(ctx.callId, payload).slice(0, 48),
  };
}

export async function draftGmail(
  ctx: Ctx,
  payload: Outgoing,
  provider: MailProvider = "google"
) {
  return withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.draft",
    (stack, access, ctl) =>
      stack.mail.draft({ access, mail: outgoing(ctx, payload) }, ctl)
  );
}

export async function sendGmail(
  ctx: Ctx,
  payload: Outgoing,
  provider: MailProvider = "google"
) {
  return withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.send",
    (stack, access, ctl) =>
      stack.mail.send({ access, mail: outgoing(ctx, payload) }, ctl)
  );
}
