/**
 * Chasers, end to end (GAP-56, decisions WT5 and WT6). When one fires, its draft is written from
 * their own last mail in the thread (and their style note, 7G's, where they have one), and the
 * message shows who it goes to and its exact words with [Send] [Edit] [Later]. [Send] is their yes
 * to exactly that: the same words, to that address, in that thread, on the ledger first, and only
 * after one last look that they have not replied meanwhile. [Later] brings it back when they say.
 * A model writes the draft and nothing else; it decides nothing and sends nothing.
 */
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import type { Ctl } from "@core/ports/common";
import {
  chaserMessages,
  cleanDraft,
  judgeChase,
  nameIn,
} from "@core/monitors/chase";
import type { ChaseHit } from "@core/monitors/chase";
import type { MonitorState } from "@core/monitors/model";
import { scanForCards } from "@core/safety/card-guard";
import type { Monitor } from "@db/services/monitors";
import { readUserProfile } from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { sendOnRecord } from "../audit/sends";
import { asThirdPartyMessage } from "../messaging/third-party";
import { keptOutOfDraft } from "../messaging/keep-out";
import { onConnectedAccount } from "../google-workspace/client";
import { logFailure } from "../messaging/trace";
import { styleNoteFor } from "../work/briefs";
import { accountOwnerOf, readWatchedMail } from "./read";

const draftLimitMs = 30_000;
const readLimitMs = 10_000;
const draftTokens = 400;
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

type GatedStack = ReturnType<(typeof productionComposition)["stackFor"]>;
type ReplyTarget = Extract<Monitor["target"], { kind: "reply" }>;

function ctlFor(market: string, subject: string, limitMs: number): () => Ctl {
  return () => ({
    market,
    signal: AbortSignal.timeout(limitMs),
    correlationHash: subject,
    // A chaser's draft reads their own last mail in the thread: the chaser's call (R7-7).
    consumer: "reply",
  });
}

/** Their own last mail in the thread, which the draft follows: its words, as they wrote them. */
async function theirLastIn(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly mailbox: "google" | "microsoft";
  readonly threadId: string;
  readonly to: string | undefined;
  readonly ctl: () => Ctl;
}) {
  const thread = await onConnectedAccount({
    userId: input.userId,
    provider: input.mailbox,
    stack: input.stack,
    ability: "mail.read",
    ctl: input.ctl,
    execute: (gated, access, callCtl) =>
      gated.mail.readThread({ access, threadId: input.threadId }, callCtl),
  });
  // The last message not from the person they are chasing is theirs.
  const theirs = thread.messages.findLast(
    (message) =>
      input.to === undefined ||
      !(message.from ?? "").toLowerCase().includes(input.to.toLowerCase())
  );
  return theirs ? scanForCards(theirs.body).scrubbed : undefined;
}

/**
 * The draft for a chaser that fired, or nothing when one could not be written: the message then
 * asks whether they want one, and nothing is lost.
 */
export async function draftChaser(input: {
  readonly monitor: Monitor;
  readonly target: ReplyTarget;
  readonly hit: ChaseHit;
  readonly subject: string;
  readonly now: number;
  /** Their zone, for the day their promise is said in (ae-r1); left out, the day is not said. */
  readonly zone?: string | undefined;
  /**
   * Their style note in its own words. Left out, the work desk's note for their Google mailbox is
   * read (7G's `styleNoteFor`, decision XA3): there only after their yes to learning it.
   */
  readonly voice?: string | undefined;
  /**
   * The party it goes to, as an errand watch's log makes them (ae-r1, AE6): the reference they
   * gave and the time they promised an answer by, worked out (`errandStanding`).
   */
  readonly party?:
    | {
        readonly ref?: string | undefined;
        readonly promisedBy?: number | undefined;
      }
    | undefined;
}) {
  const { monitor, target } = input;
  const stack = productionComposition.stackFor(monitor.market);
  const userId = accountOwnerOf(monitor.createdByUserId);
  const voice =
    input.voice ??
    (await styleNoteFor(userId, target.mailbox ?? "google").catch(
      (cause: unknown) => {
        logFailure("chaser style", cause);
        return undefined;
      }
    ));
  const theirLast =
    target.threadId === undefined
      ? undefined
      : await theirLastIn({
          stack,
          userId,
          mailbox: target.mailbox ?? "google",
          threadId: target.threadId,
          to: target.chase?.to,
          ctl: ctlFor(monitor.market, input.subject, readLimitMs),
        }).catch((cause: unknown) => {
          logFailure("chaser thread", cause);
          return undefined;
        });
  const sentAt = target.chase?.sentAt;
  const party = input.party;
  try {
    const { text } = await stack.llm.complete(
      {
        route: "coordinator",
        // Their own mail thread, never a group chat's words (BV1, MFV3).
        inGroup: false,
        messages: chaserMessages(await promptsFor({ market: monitor.market }), {
          toName: nameIn(target.chase?.to ?? target.from),
          about: target.chase?.about,
          subject: target.chase?.subject,
          theirLast,
          sentDaysAgo:
            sentAt === undefined
              ? undefined
              : Math.max(1, Math.round((input.now - sentAt) / dayMs)),
          voice,
          reference: party?.ref,
          promised:
            party?.promisedBy === undefined || input.zone === undefined
              ? undefined
              : new Intl.DateTimeFormat("en-GB", {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  timeZone: input.zone,
                }).format(party.promisedBy),
        }),
        maxOutputTokens: draftTokens,
      },
      ctlFor(monitor.market, input.subject, draftLimitMs)()
    );
    const draft = cleanDraft(scanForCards(text).scrubbed);
    // A draft holding a detail they asked to keep out is not offered: the message asks whether
    // they want one instead (AE47).
    if (
      draft !== undefined &&
      (await keptOutOfDraft({
        userId,
        market: monitor.market,
        text: draft,
        subject: target.chase?.subject,
      }))
    ) {
      return undefined;
    }
    return draft;
  } catch (cause) {
    logFailure("chaser draft", cause);
    return undefined;
  }
}

/** The subject a chaser goes under: the thread's own, as a reply. */
function chaserSubject(subject: string | undefined) {
  const trimmed = subject?.trim();
  const base =
    trimmed === undefined || trimmed === "" ? "Following up" : trimmed;
  return /^re:/iu.test(base) ? base : `Re: ${base}`;
}

/**
 * Whether they replied since the chaser fired, read once more just before it goes, so [Send] never
 * chases someone who answered a minute ago. A read that fails is not a reply.
 */
export async function repliedMeanwhile(input: {
  readonly monitor: Monitor;
  readonly target: ReplyTarget & {
    readonly chase: NonNullable<ReplyTarget["chase"]>;
  };
  readonly subject: string;
  readonly now: number;
}) {
  const { monitor, target } = input;
  const since = monitor.state.reply?.since ?? monitor.createdAt.getTime();
  try {
    const mail = await readWatchedMail({
      stack: productionComposition.stackFor(monitor.market),
      userId: accountOwnerOf(monitor.createdByUserId),
      target,
      since,
      ctl: ctlFor(monitor.market, input.subject, readLimitMs),
      // Their [Send] waits on it: a read of theirs, never a watch's look (OLK18).
      asked: true,
    });
    const judged = judgeChase({
      target,
      state: monitor.state,
      mail,
      now: input.now,
    });
    return judged.outcome === "ended";
  } catch (cause) {
    logFailure("chaser last look", cause);
    return false;
  }
}

/**
 * Send the chaser exactly as it was shown: to the address it named, in its thread, with its words.
 * Its intent on the ledger first, under a key of its own, and the mail's own id, so a second tap
 * or a retry sends it once; "sent" on the ledger only once it went.
 */
export async function sendChaser(input: {
  readonly monitor: Monitor;
  readonly target: ReplyTarget & {
    readonly chase: NonNullable<ReplyTarget["chase"]>;
  };
  readonly words: string;
  readonly to: string;
  readonly subject: string;
  readonly channel: string;
  readonly traceId: string | undefined;
  /**
   * The chase time an errand's chaser goes for (core-build, AE137): its ledger key and its mail's
   * own id are that time's, so a watch's later chaser is its own mail, and a retry of one is one.
   */
  readonly chaseAt?: number | undefined;
}) {
  const { monitor, target } = input;
  const own =
    input.chaseAt === undefined
      ? monitor.id
      : `${monitor.id}:${String(input.chaseAt)}`;
  const stack = productionComposition.stackFor(monitor.market);
  const owner = accountOwnerOf(monitor.createdByUserId);
  // As every mail to someone who is not the person: who it is from, the first time (finding 58).
  const profile = await readUserProfile(
    accessScopeForUser(`better-auth:${owner}`)
  ).catch(() => undefined);
  const framed = await asThirdPartyMessage({
    market: monitor.market,
    userId: owner,
    recipients: [input.to],
    body: input.words,
    userName: profile?.firstName,
  });
  // Its intent first, and "sent" only once it went (wave 7 leftover 24).
  const sent = await sendOnRecord({
    where: {
      subject: input.subject,
      market: monitor.market,
      channel: input.channel,
      target: { kind: "monitor", id: monitor.id },
      traceId: input.traceId,
      reasonCode: "chaser",
    },
    key: `chaser:${own}`,
    send: () =>
      onConnectedAccount({
        userId: accountOwnerOf(monitor.createdByUserId),
        // Sent from the mailbox the thread is in (WA13).
        provider: target.mailbox ?? "google",
        stack,
        ability: "mail.send",
        ctl: ctlFor(monitor.market, input.subject, readLimitMs * 2),
        // Only ever their own [Send]: a person waiting on it, never background work (OLK18).
        asked: () => Promise.resolve(true),
        execute: (gated, access, callCtl) =>
          gated.mail.send(
            {
              access,
              mail: {
                to: [input.to],
                cc: [],
                bcc: [],
                subject: chaserSubject(target.chase.subject),
                body: framed.body,
                threadId: target.threadId,
                inReplyTo: target.chase.inReplyTo,
                idempotencyId: `chaser-${own.replace(":", "-")}`,
              },
            },
            callCtl
          ),
      }),
  });
  await framed.delivered();
  return sent;
}

/** A chaser's state once it is settled, keeping its record of how and dropping its words. */
export function settledChase(
  state: MonitorState,
  closedBy: "sent" | "replied" | "stopped",
  now: number
): MonitorState {
  const reply = state.reply ?? { since: now, seen: [] };
  return {
    ...state,
    reply: {
      ...reply,
      chase: {
        firedAt: reply.chase?.firedAt,
        closedBy,
        closedAt: now,
      },
    },
  };
}
