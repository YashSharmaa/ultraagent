/**
 * One history read of a pushed mailbox, handed in memory to every consumer of it (round 7 of the
 * ahead plan, "one history read feeds every mail consumer"; decisions R7-1 to R7-4). A look reads
 * what the mailbox added from its stored change counter on, once, and each consumer (a reply
 * watch, a chaser, an errand watch, inbox filing, help's bill finder, a followed order) takes from
 * that batch exactly what its own history read from its own counter would have given it. Where the
 * batch cannot say (the consumer missed a look, the batch came from a search, the consumer has no
 * counter yet), the consumer reads on its own as it always did, so nothing is ever skipped.
 *
 * Between looks, a consumer that has had everything up to the mailbox's counter reads nothing: the
 * next push's batch, or the safety read every few hours, brings anything newer. Only while pushes
 * are known to come and nothing announced waits on a look: otherwise every consumer reads on its
 * own, as before (round 7's cold check). A batch is never kept: it lives for the look that read
 * it, and only counters and ids are written.
 */
import type { MailSeen } from "./check";

/** What one look read: every message added after `from` through `through`, oldest first. */
export interface MailBatch {
  /** Their own sent mail and drafts are never in it. Spam is. */
  readonly mail: readonly MailSeen[];
  /**
   * The counter it serves from: the one it was read from, or the looks' last hand-out where every
   * look since found no new mail, since nothing came between the two (`coveredFrom`). Undefined
   * for the search a look falls back to where the counter was too old to read from: no consumer's
   * counter can be checked against a search.
   */
  readonly from: string | undefined;
  /** The counter it read through: the last change wholly read, never newer. */
  readonly through: string;
}

/** A pushed mailbox as a consumer's poll asks after it (R7-3). */
export interface MailboxCover {
  /** The mailbox's counter: every look so far has read it through to here. */
  readonly historyId: string;
  /**
   * Where the looks last handed new mail out, where every look since found none (a read, a label
   * or an archive changes the mailbox and adds nothing): a consumer at or past it has had
   * everything up to `historyId`. Undefined where the last look that read it handed mail out.
   */
  readonly handedThrough?: string | undefined;
  /** When a look last read it through, epoch ms. Undefined: none has since it was watched. */
  readonly readAt: number | undefined;
  /** When Google's watch on it ends, epoch ms: no push comes after. */
  readonly expiresAt: number;
  /**
   * Whether its pushes are known to come: a ping came since its watch began, and since a safety
   * read last found mail no ping had announced. Until one does, nothing tells a quiet mailbox from
   * one whose pushes stopped.
   */
  readonly pushesCome: boolean;
  /**
   * Whether something announced has not been read through yet: a ping a look still owes (one it
   * could not take in, one past the hour's cap), or a push look that has not read the mailbox
   * through since it was claimed (in flight, failed, or died with its process).
   */
  readonly lookOwed: boolean;
}

const counter = /^\d{1,20}$/u;

/** Whether change counter `a` is at or past `b`, as the numbers they are. Anything else is not. */
export function counterAtLeast(a: string, b: string) {
  if (!counter.test(a) || !counter.test(b)) return false;
  return BigInt(a) >= BigInt(b);
}

/** The later of two counters, or the one there is. Never goes back. */
export function laterCounter(a: string | undefined, b: string | undefined) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return counterAtLeast(a, b) ? a : b;
}

/**
 * What a batch holds for a consumer whose own counter is `at`: every message added after it, and
 * every one whose change had no counter (its own seen ids decide those). Undefined where the batch
 * cannot serve it, and then it reads on its own: it has no counter, the batch is a search's, or
 * the batch starts after its counter (it missed a look, so what came between is in no batch here).
 */
export function batchFor(batch: MailBatch | undefined, at: string | undefined) {
  if (batch?.from === undefined || at === undefined) return undefined;
  if (!counterAtLeast(at, batch.from)) return undefined;
  return batch.mail.filter(
    ({ addedIn }) => addedIn === undefined || !counterAtLeast(at, addedIn)
  );
}

/**
 * The counter a consumer must have reached to have had everything a look read (round 7's cold
 * check): where the looks since the last hand-out found no new mail, the hand-out's, since nothing
 * came between it and the mailbox's counter.
 */
export function coveredFrom(cover: MailboxCover) {
  return cover.handedThrough ?? cover.historyId;
}

/**
 * Whether a consumer may skip its own read now (R7-3): its mailbox is pushed and its pushes are
 * known to come, nothing announced waits on a look, a look read it through within `safetyMs` (the
 * safety read runs at that age), Google's watch still runs, and the consumer has had everything up
 * to the mailbox's counter. Anything newer comes in a later batch. Anything it cannot tell reads:
 * a mailbox whose pushes stopped would otherwise look like a quiet one (fail closed).
 */
export function pushCovers(input: {
  readonly cover: MailboxCover | undefined;
  readonly counter: string | undefined;
  readonly now: number;
  readonly safetyMs: number;
}) {
  const { cover, now } = input;
  if (cover === undefined || input.counter === undefined) return false;
  if (!cover.pushesCome || cover.lookOwed) return false;
  if (cover.expiresAt <= now) return false;
  if (cover.readAt === undefined || now - cover.readAt > input.safetyMs) {
    return false;
  }
  return counterAtLeast(input.counter, coveredFrom(cover));
}

/**
 * The mail of a safety read that no ping announced (round 7's cold check): in their inbox, so its
 * arrival would have pinged, received after the last read through and more than `graceMs` before
 * the read began (a ping comes within seconds), and with no ping since it came. Any such mail means
 * pushes stopped reaching us for this mailbox, or Google dropped one.
 */
export function unannounced(input: {
  readonly mail: readonly MailSeen[];
  /** The last ping since its watch began, epoch ms; undefined, none. */
  readonly pingedAt: number | undefined;
  /** When a look last read it through, epoch ms. */
  readonly readAt: number | undefined;
  readonly startedAt: number;
  readonly graceMs: number;
}) {
  return input.mail.filter(({ labels, receivedAt }) => {
    if (!(labels ?? []).includes("INBOX")) return false;
    if (receivedAt === undefined || !Number.isFinite(receivedAt)) return false;
    if (receivedAt >= input.startedAt - input.graceMs) return false;
    if (input.readAt !== undefined && receivedAt <= input.readAt) return false;
    return input.pingedAt === undefined || receivedAt > input.pingedAt;
  });
}
