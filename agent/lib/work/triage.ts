/**
 * "What needs me today?" (GAP-85, W-12): the inbox read in pages, back to a time, until the budget
 * says stop; each thread asked about on the decision layer (Jev first, as every quick judgment is);
 * the answers read by the table in `core/work/triage.ts`; and one card sent that lists what needs
 * them, with the rest counted by kind. Nothing is archived, drafted or sent here: the card's
 * buttons and their words do that, each one asked or tapped.
 *
 * What it reads is their own mail, as a search hands it over: who, the subject, a snippet and the
 * mail app's labels. No message body is read for the card, and nothing read is kept beyond the
 * card's own short line about each row.
 */
import type { ToolContext } from "eve/tools";
import { asUntrustedData } from "@core/safety/untrusted";
import { connectorTextShown } from "@core/safety/connector-text";
import type { DecideAnswer } from "@core/ports/llm";
import { vendorCalls } from "@config/settings";
import type { MailMessageSummary } from "@core/ports/mail";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { sleep } from "@core/ports/pacing";
import { personZone } from "@core/turn/timezone/person";
import type { InboxCard } from "@core/living/inbox";
import { triageCacheKey, triageQuestions } from "@core/work/questions";
import {
  candidateSentences,
  readTriage,
  threadsFromMessages,
  threadState,
} from "@core/work/triage";
import type { TriageThread } from "@core/work/triage";
import { db } from "@db";
import { zoneFactsOf } from "@db/services/messaging";
import { createWorkCard } from "@db/services/work";
import {
  connectionOwner,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { turnPrompts } from "@agent/lib/registry/turn";
import { turnStack } from "@agent/lib/turn-stack";
import { showWorkCard } from "./cards";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

/** A page of mail at a time, so one search never asks for more than a mailbox answers at once. */
const pageSize = 50;
/** Threads per question set, and how many sets go at once. */
const batchSize = 12;
const batchesAtOnce = 4;
/** The most the judging may take before what is left is counted as not sorted. */
const judgingMs = 45_000;
const askMs = 12_000;

/** Seconds since the epoch, as Gmail's `after:` and `before:` take them. */
const seconds = (ms: number) => String(Math.floor(ms / 1000));

/** A limit or Google's own fault that its tries again did not get past: the read goes on without. */
function limitedAfterTries(cause: unknown) {
  return cause instanceof VendorStatusError && cause.retryable;
}

/**
 * A search Google turned away whole, tried once more after the wait it named when that wait is
 * short (`vendorCalls.tryAgainWithinMs`) and ends inside the read's deadline (GRL6). Anything else
 * is the failure it was.
 */
async function searchOnceMore<T>(ctl: Ctl, search: () => Promise<T>) {
  try {
    return await search();
  } catch (cause) {
    const wait =
      cause instanceof VendorStatusError && cause.retryable
        ? cause.retryAfterMs
        : undefined;
    if (
      wait === undefined ||
      wait > vendorCalls.tryAgainWithinMs ||
      (ctl.deadlineAt !== undefined && Date.now() + wait >= ctl.deadlineAt)
    ) {
      throw cause;
    }
    await sleep(wait, ctl.signal).catch(() => {
      throw cause;
    });
    return search();
  }
}

/** The mail app's own label on a message nobody has opened yet, as both mail adapters give it. */
const unreadLabel = "UNREAD";

/**
 * Their inbox back to `since`, newest first, a page at a time, as far as `most` messages. `more`
 * says the budget stopped it with mail still older than what was read. `unread` counts mail it
 * found and could not open, because Google limited it past its tries again (GRL6): the card shows
 * what was read, and the person is told how many were not. `unreadOnly` reads only the mail they
 * have not opened (SXS3-7): Gmail's own `is:unread`, and Outlook's listing kept to its unread.
 */
async function readInbox(
  ctx: Ctx,
  provider: "google" | "microsoft",
  since: number,
  most: number,
  /** "Keep going": only mail older than this, where the last card stopped. */
  olderThan?: number,
  unreadOnly = false
) {
  return withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.read",
    async (stack, access, turnCtl) => {
      // The read's own deadline, so its tries again end in time for the judging (GRL6).
      const ctl: Ctl = {
        ...turnCtl,
        deadlineAt: Math.min(
          turnCtl.deadlineAt ?? Number.POSITIVE_INFINITY,
          Date.now() + vendorCalls.inboxReadMs
        ),
      };
      if (provider === "microsoft") {
        const found = await searchOnceMore(ctl, () =>
          stack.mail.search(
            {
              access,
              text: "",
              maxResults: Math.min(most, 200),
              partial: true,
            },
            ctl
          )
        );
        const recent = found.filter(
          (message) => (Date.parse(message.date ?? "") || 0) >= since
        );
        const sent: readonly MailMessageSummary[] = [];
        return {
          inbox: unreadOnly
            ? recent.filter((message) => message.labels.includes(unreadLabel))
            : recent,
          sent,
          more:
            found.length >= Math.min(most, 200) &&
            recent.length === found.length,
          unread: found.unreadIds?.length ?? 0,
        };
      }
      const inbox: MailMessageSummary[] = [];
      const seen = new Set<string>();
      const unread = new Set<string>();
      let before: number | undefined =
        olderThan === undefined ? undefined : olderThan - 1000;
      let more = false;
      /* oxlint-disable eslint/no-await-in-loop -- Each page starts where the last one ended. */
      while (inbox.length < most) {
        const room = Math.min(pageSize, most - inbox.length);
        const search = () =>
          stack.mail.search(
            {
              access,
              text: `in:inbox${unreadOnly ? " is:unread" : ""} after:${seconds(since)}${before === undefined ? "" : ` before:${seconds(before + 1000)}`}`,
              maxResults: room,
              // The card shows what was read and the line says how many were not (GRV4).
              partial: true,
            },
            ctl
          );
        let page: Awaited<ReturnType<typeof search>>;
        try {
          // The first page is the whole answer when it fails: tried once more after a short wait.
          page = await (inbox.length === 0
            ? searchOnceMore(ctl, search)
            : search());
        } catch (cause) {
          // A later page Google limited past its tries: what was read stands, and the rest is
          // older mail not read, which "read further back" picks up.
          if (inbox.length > 0 && limitedAfterTries(cause)) {
            more = true;
            break;
          }
          throw cause;
        }
        const fresh = page.filter((message) => !seen.has(message.id));
        for (const message of fresh) {
          seen.add(message.id);
          unread.delete(message.id);
          inbox.push(message);
        }
        for (const id of page.unreadIds ?? []) {
          if (!seen.has(id)) unread.add(id);
        }
        // What the page found, opened or not: a page cut short by a limit is not the inbox's end.
        const listed = page.length + (page.unreadIds?.length ?? 0);
        if (listed < room || fresh.length === 0) break;
        const oldest = Math.min(
          ...fresh.map(
            (message) => Date.parse(message.date ?? "") || Date.now()
          )
        );
        if (!Number.isFinite(oldest) || oldest <= since) break;
        before = oldest - 1000;
        if (inbox.length >= most) more = true;
      }
      /* oxlint-enable eslint/no-await-in-loop */
      // What they sent since, so a thread they already answered is not read as waiting on them.
      // Google limiting it past its tries leaves the card without that, rather than without a card.
      const sent: readonly MailMessageSummary[] = await stack.mail
        .search(
          {
            access,
            text: `in:sent after:${seconds(since)}`,
            maxResults: pageSize,
          },
          ctl
        )
        .catch((cause: unknown) => {
          if (limitedAfterTries(cause)) return [];
          throw cause;
        });
      return { inbox, sent, more, unread: unread.size };
    }
  );
}

/** The owner answered last where their own newest message is newer than the inbox's newest. */
function withOwnerReplies(
  threads: readonly TriageThread[],
  sent: readonly MailMessageSummary[]
): readonly TriageThread[] {
  const lastSent = new Map<string, number>();
  for (const message of sent) {
    const at = Date.parse(message.date ?? "");
    if (Number.isNaN(at)) continue;
    lastSent.set(
      message.threadId,
      Math.max(at, lastSent.get(message.threadId) ?? 0)
    );
  }
  return threads.map((thread) => {
    const theirs = lastSent.get(thread.threadId);
    return theirs !== undefined &&
      (thread.at === undefined || theirs > thread.at)
      ? { ...thread, ownerLast: true }
      : thread;
  });
}

/** What a model may read of a thread: a sign-in code and a card number taken out. */
function shownThread(thread: TriageThread): TriageThread {
  return {
    ...thread,
    subject: connectorTextShown(thread.subject, 300),
    snippet: connectorTextShown(thread.snippet, 600),
  };
}

/** Every thread asked about, a batch at a time, within the time the judging may take. */
async function judge(
  ctx: Ctx,
  threads: readonly TriageThread[]
): Promise<readonly (ReadonlyMap<string, DecideAnswer> | undefined)[]> {
  const turn = turnAttributes(ctx.session.auth);
  const { stack, ctl, routing } = await turnStack(ctx);
  const answers: (ReadonlyMap<string, DecideAnswer> | undefined)[] =
    threads.map(() => undefined);
  const batches: number[][] = [];
  for (let start = 0; start < threads.length; start += batchSize) {
    batches.push(
      Array.from(
        { length: Math.min(batchSize, threads.length - start) },
        (_, offset) => start + offset
      )
    );
  }
  const deadline = Date.now() + judgingMs;
  let stopped = false;
  const ask = async (batch: readonly number[]) => {
    if (stopped || Date.now() > deadline) return;
    try {
      // The words are the turn's view of the registry: one this process cannot read fails as the
      // call does, and the batch is not sorted (decision PRG80).
      const prompts = await turnPrompts({
        turnKey: routing.turnKey,
        market: routing.market,
      });
      const questions = batch.flatMap((index, at) => {
        const thread = threads[index];
        return thread
          ? triageQuestions(
              prompts,
              at,
              threadState(thread),
              candidateSentences(thread.snippet)
            )
          : [];
      });
      const result = await stack.llm.decide(
        {
          route: "triage",
          family: "message",
          channel: turn?.channel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify({
                      mailbox:
                        "Email threads from the inbox of the person this assistant works for, the mailbox owner. Each question holds one thread.",
                    })
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: triageCacheKey,
        },
        {
          ...ctl(
            AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(askMs)])
          ),
        }
      );
      const byId = new Map(result.answers.map((answer) => [answer.id, answer]));
      for (const index of batch) answers[index] = byId;
    } catch (cause) {
      // A ceiling reached stops the rest, which are counted as not sorted and said.
      if (cause instanceof PortError && cause.code === "spend.ceiling")
        stopped = true;
      logFailure("inbox triage", cause);
    }
  };
  /* oxlint-disable eslint/no-await-in-loop -- A few sets at a time, so a burst stays inside limits. */
  for (let start = 0; start < batches.length; start += batchesAtOnce) {
    await Promise.all(batches.slice(start, start + batchesAtOnce).map(ask));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return answers;
}

export interface TriageRun {
  readonly card: InboxCard;
  /** Mail it found and could not open, because Google limited it past its tries (GRL6). */
  readonly unread: number;
  readonly cardId: string | undefined;
  readonly shown: string;
  readonly threads: readonly TriageThread[];
}

/** The whole run, from reading the inbox to the card in their chat. */
export async function runTriage(
  ctx: Ctx,
  input: {
    readonly provider: "google" | "microsoft";
    readonly since: number;
    readonly most: number;
    readonly olderThan?: number | undefined;
    /** Only the mail they have not opened, as they asked (SXS3-7). */
    readonly unreadOnly?: boolean | undefined;
  }
): Promise<TriageRun> {
  const turn = turnAttributes(ctx.session.auth);
  const userId = connectionOwner(ctx.session.auth);
  const principal = ctx.session.auth.current;
  if (!turn || !userId || principal?.principalType !== "user") {
    throw new Error(
      "The inbox card only works in a chat with the person themselves."
    );
  }
  const scope = scopeFromPrincipal(principal);
  const unreadOnly = input.unreadOnly === true;
  const read = await readInbox(
    ctx,
    input.provider,
    input.since,
    input.most,
    input.olderThan,
    unreadOnly
  );
  const threads = withOwnerReplies(
    threadsFromMessages(read.inbox),
    read.sent
  ).map(shownThread);
  const answers = await judge(ctx, threads);
  // Each batch's questions are numbered from 0 within it.
  const reading = readTriage(
    threads,
    (index) => answers[index],
    (index) => index % batchSize
  );
  const facts = await zoneFactsOf(db, turn.conversationId).catch(
    () => undefined
  );
  const zone = facts ? personZone(facts, Date.now()).zone : undefined;
  const base = {
    provider: input.provider,
    since: input.since,
    zone,
    // The card says it read their unread mail, so "3 of 40" is never read as all their mail.
    unreadOnly,
    read: reading.read,
    notRead: read.more ? 1 : 0,
    counts: reading.counts,
    rows: reading.rows.map((row) =>
      Object.assign({}, row, { state: "open" as const })
    ),
  };
  let cardId: string | undefined;
  let card: InboxCard = { ...base, tag: "" };
  let shown = "refused";
  try {
    const row = await createWorkCard({
      kind: "inbox",
      userId,
      scopeUserId: scope.userId,
      workspaceId: scope.workspaceId,
      conversationId: turn.conversationId,
      market: turn.market,
      subjectHash: turn.subjectHash,
      provider: input.provider,
      card: (tag) => ({ ...base, tag }),
    });
    cardId = row.id;
    card = { ...base, tag: row.tag };
    shown = await showWorkCard(row.id, row.conversationId, row.tag, {
      threadTo: turn.threadTo,
      answers: { turnKey: turn.turnKey, tool: "inbox-triage" },
    });
  } catch (cause) {
    logFailure("inbox card", cause);
  }
  return { card, cardId, shown, threads, unread: read.unread };
}
