/**
 * One history read feeds every mail consumer (round 7 of the ahead plan; decisions R7-1 to R7-8).
 * A look at a pushed mailbox reads what it added since its stored counter, once, with each
 * message's reply headers, and that one batch goes in memory to every consumer of the mailbox:
 * reply watches and chasers, errand watches, inbox filing, help's bill finder and followed orders
 * (`agent/lib/mail-push/ping.ts`). A counter too old to read from (Gmail's 404) falls back to one
 * search from the last read through and a fresh counter read before it. Between looks, a
 * consumer's own poll asks here whether its mailbox is pushed and read through recently enough to
 * read nothing (`pushedMailboxOf`): where it is not, the consumer reads on its own as before.
 * Nothing read here is kept; only the counter and when it was read are written.
 */
import { productionComposition } from "@compose/production";
import { mailPush } from "@config/settings";
import { featureOnIn } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { pushCovers } from "@core/monitors/batch";
import type { MailBatch, MailboxCover } from "@core/monitors/batch";
import { mailSeenOf } from "@core/monitors/check";
import type { Ctl, MailConsumer } from "@core/ports/common";
import { listConnectorAccounts } from "@db/services/connectors";
import { mailboxCoverOf } from "@db/services/mail-push";
import { traceMetric } from "@agent/lib/messaging/trace";
import { onGoogleAccount } from "../google-workspace/client";

const readLimitMs = 15_000;
const hourMs = 60 * 60_000;
/** Google's row key, the provider a pushed mailbox is at (GPU6). */
const google = "google";

/** What one look read, and whether it came by the search a too-old counter falls back to. */
export type LookBatch = MailBatch & { readonly fellBack: boolean };

/**
 * The look's one read (R7-1): `users.history.list` from the mailbox's counter, then one metadata
 * read per new message, at most `batchMax`. Where Gmail says the counter is too old to read from,
 * a fresh counter first and then one search for new mail since the last read through (never more
 * than `fallbackMaxHours` back), so nothing landing between the two is skipped (R7-6). Throws what
 * the mailbox's read threw, a lapsed grant included.
 */
export async function readMailboxBatch(input: {
  readonly userId: string;
  readonly account: string;
  readonly market: string;
  readonly subjectHash: string | undefined;
  readonly cursor: {
    readonly historyId: string;
    readonly handedThrough: string | null;
    readonly readAt: Date | null;
    readonly renewedAt: Date;
  };
  readonly via: "push" | "safety";
  readonly now: number;
}): Promise<LookBatch> {
  const { cursor } = input;
  return onGoogleAccount({
    userId: input.userId,
    account: input.account,
    stack: productionComposition.stackFor(input.market),
    ability: "mail.read",
    ctl: (): Ctl => ({
      market: input.market,
      signal: AbortSignal.timeout(readLimitMs),
      correlationHash: input.subjectHash,
      consumer: input.via,
    }),
    execute: async (gated, access, ctl) => {
      if (!gated.mail.messagesAddedSince || !gated.mail.mailboxCounter) {
        throw new Error("No history read here.");
      }
      const added = await gated.mail.messagesAddedSince(
        {
          access,
          historyId: cursor.historyId,
          skipIds: [],
          max: mailPush.batchMax,
        },
        ctl
      );
      if (!("expired" in added)) {
        return {
          mail: added.messages.map(mailSeenOf),
          // Read from the counter, it serves from the last hand-out: the looks since found nothing.
          from: cursor.handedThrough ?? cursor.historyId,
          through: added.historyId,
          fellBack: false,
        };
      }
      const fresh = await gated.mail.mailboxCounter({ access }, ctl);
      const lastRead = (cursor.readAt ?? cursor.renewedAt).getTime();
      const from = Math.max(
        lastRead - mailPush.fallbackSlackMs,
        input.now - mailPush.fallbackMaxHours * hourMs
      );
      const found = await gated.mail.search(
        {
          access,
          text: `in:anywhere -in:sent -in:drafts after:${String(Math.floor(from / 1000))}`,
          maxResults: mailPush.batchMax,
          replyHeaders: true,
          oldestFirst: true,
        },
        ctl
      );
      return {
        mail: found.map(mailSeenOf),
        // A search's batch: no consumer's counter can be checked against it.
        from: undefined,
        through: fresh,
        fellBack: true,
      };
    },
  });
}

/** Their preferred Google account's pushed mailbox, as its consumers ask after it. */
export type PushedMailbox = MailboxCover & {
  readonly key: { readonly userId: string; readonly provider: string };
  readonly helpOwedAt: number | undefined;
};

/**
 * Their preferred Google account's watch (the account every background read of theirs reads), where
 * push is on in its market and wired here and the connection is live; undefined otherwise, and then
 * every consumer reads on its own, as before round 7. Anything that fails here is undefined too: a
 * consumer that cannot tell reads on its own. Names and states only: nothing sealed is opened, and
 * no Google call is made. Its pushes come once a ping came and no safety read found mail one did
 * not announce since; a look is owed while a ping waits on one, or while the last push look claimed
 * has not read the mailbox through (round 7's cold check).
 */
export async function pushedMailboxOf(
  userId: string,
  plane: ControlPlane
): Promise<PushedMailbox | undefined> {
  try {
    const [preferred] = await listConnectorAccounts(userId, google);
    if (preferred?.status !== "active") return undefined;
    const row = await mailboxCoverOf(userId, preferred.account);
    if (!row || !featureOnIn(plane, row.market, "mailPush")) return undefined;
    if ((await productionComposition.openMailPushDoor()) === undefined) {
      return undefined;
    }
    const readAt = row.readAt?.getTime();
    const lookedAt = row.lookedAt?.getTime();
    return {
      key: { userId, provider: row.provider },
      historyId: row.historyId,
      handedThrough: row.handedThrough ?? undefined,
      readAt,
      expiresAt: row.expiresAt.getTime(),
      pushesCome: row.pingedAt !== null,
      lookOwed:
        row.lookOwed ||
        (lookedAt !== undefined && (readAt === undefined || readAt < lookedAt)),
      helpOwedAt: row.helpOwedAt?.getTime(),
    };
  } catch {
    return undefined;
  }
}

/**
 * Whether a new mail on their pushed mailbox wakes what waits on it within seconds, as a watch's
 * first look tells the model (R7-14): Google's watch runs, and its pushes are known to come.
 */
export function wakesWithinSeconds(
  pushed: PushedMailbox | undefined,
  now: number
) {
  return pushed !== undefined && pushed.expiresAt > now && pushed.pushesCome;
}

/**
 * Whether a consumer whose own counter is `counter` may skip its read now (R7-3): see
 * `pushCovers`. False where their mailbox is not pushed.
 */
export function coveredBy(
  pushed: PushedMailbox | undefined,
  counter: string | undefined,
  now: number
) {
  return pushCovers({
    cover: pushed,
    counter,
    now,
    safetyMs: mailPush.safetyHours * hourMs,
  });
}

/** How a consumer came by its mail this time, counted (R7-7). */
export function countConsumerRead(
  consumer: MailConsumer,
  outcome: "batch" | "own_read" | "covered",
  market: string
) {
  traceMetric("mail.consumer_read", 1, { market, kind: consumer, outcome });
}
