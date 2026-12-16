/**
 * The rows in `schema/mail-push.ts` (decisions GPU6 to GPU8): a watch on a connected mailbox, found by
 * a keyed hash of its address and never by the address, and the per-mailbox debounce claimed under
 * the row's own lock, so two replicas never look twice for one ping.
 */
import { and, asc, eq, gt, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@db";
import { connectorAccounts } from "@db/schema/connectors";
import { mailPushWatches } from "@db/schema/mail-push";

const hourMs = 60 * 60_000;

interface WatchKey {
  readonly userId: string;
  readonly provider: string;
}

const keyIs = (key: WatchKey) =>
  and(
    eq(mailPushWatches.userId, key.userId),
    eq(mailPushWatches.provider, key.provider)
  );

/**
 * A watch made or renewed: when it ends, and a clean slate for its failures. A new watch starts from
 * its counter, owing help one read of its own (R7-4: what came before the watch is in no batch). A
 * renewal keeps the counter the looks have read through (round 7, R7-8): every consumer takes its
 * mail from the looks' batches now, so a counter moved past mail no look read would skip it for
 * all of them. Only a renewal onto another mailbox (the address's hash changed) starts again, with
 * no hand-out behind it and no ping yet that proves its pushes come.
 */
export async function upsertWatch(input: {
  readonly userId: string;
  readonly provider: string;
  readonly addressHash: string;
  readonly market: string;
  readonly historyId: string;
  readonly expiresAt: Date;
  readonly at: Date;
}) {
  const sameMailbox = sql`${mailPushWatches.addressHash} = ${input.addressHash}`;
  await db
    .insert(mailPushWatches)
    .values({
      userId: input.userId,
      provider: input.provider,
      addressHash: input.addressHash,
      market: input.market,
      historyId: input.historyId,
      expiresAt: input.expiresAt,
      renewedAt: input.at,
      failures: 0,
      helpOwedAt: input.at,
    })
    .onConflictDoUpdate({
      target: [mailPushWatches.userId, mailPushWatches.provider],
      set: {
        addressHash: input.addressHash,
        market: input.market,
        historyId: sql`CASE WHEN ${sameMailbox} THEN ${mailPushWatches.historyId} ELSE ${input.historyId} END`,
        handedThrough: sql`CASE WHEN ${sameMailbox} THEN ${mailPushWatches.handedThrough} ELSE NULL END`,
        pingedAt: sql`CASE WHEN ${sameMailbox} THEN ${mailPushWatches.pingedAt} ELSE NULL END`,
        readAt: sql`CASE WHEN ${sameMailbox} THEN ${mailPushWatches.readAt} ELSE NULL END`,
        helpOwedAt: sql`CASE WHEN ${sameMailbox} THEN ${mailPushWatches.helpOwedAt} ELSE ${input.at.toISOString()}::timestamptz END`,
        expiresAt: input.expiresAt,
        renewedAt: input.at,
        failures: 0,
      },
    });
}

/** Every watch on one mailbox, by its address's hash: two of our people may share one. */
export async function watchesByAddress(addressHash: string) {
  return db
    .select({
      userId: mailPushWatches.userId,
      provider: mailPushWatches.provider,
      market: mailPushWatches.market,
      historyId: mailPushWatches.historyId,
      /** Their own name for the account there, never the address. */
      account: connectorAccounts.account,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(eq(mailPushWatches.addressHash, addressHash));
}

/**
 * One watch's counter now, for a look that starts after the debounce, and the last hand-out behind
 * it; when a look last read it through (or, before any did, when it was renewed), where a counter
 * too old to read from falls back to a search (round 7, R7-6); and the last ping, which the safety
 * read checks its mail against (round 7's cold check).
 */
export async function watchCursor(key: WatchKey) {
  const [row] = await db
    .select({
      historyId: mailPushWatches.historyId,
      handedThrough: mailPushWatches.handedThrough,
      readAt: mailPushWatches.readAt,
      renewedAt: mailPushWatches.renewedAt,
      pingedAt: mailPushWatches.pingedAt,
    })
    .from(mailPushWatches)
    .where(keyIs(key));
  return row;
}

/** Whether another look holds the mailbox now (round 7, R7-5). */
const heldAt = (lookingUntil: Date | null, now: number) =>
  lookingUntil !== null && lookingUntil.getTime() > now;

/**
 * A ping on this watch (GPU8), claimed under the row's lock: `lead` when no look ran inside the
 * window, none is in flight and the hour's cap has room (that look is now this caller's, and it
 * holds the mailbox for `leaseMs` or until `endLook`), `debounced` when one did or one is in flight,
 * `capped` past the hour's cap, or undefined for a watch gone. A look reads `settleMs` after it is
 * claimed, so a ping before then is already covered by it; one after it, or any while a look is in
 * flight (round 7, R7-5: one look in flight per mailbox), owes a trailing look. A ping past the cap
 * owes one too (round 7's cold check): it is never dropped, and until a look takes it no
 * consumer's poll is covered. Every ping, whatever it comes to, proves the mailbox's pushes come.
 */
export async function claimLook(
  key: WatchKey,
  input: {
    readonly now: number;
    readonly windowMs: number;
    readonly settleMs: number;
    readonly looksPerHourMax: number;
    readonly leaseMs: number;
  }
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mailPushWatches)
      .where(keyIs(key))
      .for("update");
    if (!row) return undefined;
    const now = new Date(input.now);
    const hourFresh =
      row.looksHourStart === null ||
      input.now - row.looksHourStart.getTime() >= hourMs;
    const hourStart = hourFresh ? now : row.looksHourStart;
    const inHour = hourFresh ? 0 : row.looksInHour;
    const inWindow =
      row.lookedAt !== null &&
      input.now - row.lookedAt.getTime() < input.windowMs;
    const inFlight = heldAt(row.lookingUntil, input.now);
    if (inWindow || inFlight) {
      // A ping before a push look's read began is in that read; one after it, or during the safety
      // read (which claims no window), owes a trailing look.
      const readAlready =
        row.lookedAt === null ||
        input.now >= row.lookedAt.getTime() + input.settleMs;
      await tx
        .update(mailPushWatches)
        .set(
          readAlready ? { pingedAt: now, lookOwed: true } : { pingedAt: now }
        )
        .where(keyIs(key));
      return "debounced" as const;
    }
    if (inHour >= input.looksPerHourMax) {
      await tx
        .update(mailPushWatches)
        .set({
          pingedAt: now,
          lookOwed: true,
          looksHourStart: hourStart,
          looksInHour: inHour,
        })
        .where(keyIs(key));
      return "capped" as const;
    }
    await tx
      .update(mailPushWatches)
      .set({
        pingedAt: now,
        lookedAt: now,
        lookOwed: false,
        looksHourStart: hourStart,
        looksInHour: inHour + 1,
        lookingUntil: new Date(input.now + input.leaseMs),
      })
      .where(keyIs(key));
    return "lead" as const;
  });
}

/**
 * The trailing look a ping owed, taken once (GPU8): true when it was owed, no look holds the
 * mailbox and the hour's cap has room, and then it is no longer owed and this caller holds the
 * mailbox (R7-5). Past the cap, or while another look holds the mailbox, it stays owed (round 7's
 * cold check): never dropped, so no consumer's poll is covered until a look takes it, the next
 * ping's or the hourly sweep's (`watchesWithOwedLook`).
 */
export async function claimOwedLook(
  key: WatchKey,
  input: {
    readonly now: number;
    readonly looksPerHourMax: number;
    readonly leaseMs: number;
  }
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mailPushWatches)
      .where(keyIs(key))
      .for("update");
    if (!row?.lookOwed) return false;
    if (heldAt(row.lookingUntil, input.now)) return false;
    const now = new Date(input.now);
    const hourFresh =
      row.looksHourStart === null ||
      input.now - row.looksHourStart.getTime() >= hourMs;
    const inHour = hourFresh ? 0 : row.looksInHour;
    if (inHour >= input.looksPerHourMax) return false;
    await tx
      .update(mailPushWatches)
      .set({
        lookOwed: false,
        lookedAt: now,
        looksHourStart: hourFresh ? now : row.looksHourStart,
        looksInHour: inHour + 1,
        lookingUntil: new Date(input.now + input.leaseMs),
      })
      .where(keyIs(key));
    return true;
  });
}

/**
 * The safety read's claim (round 7, R7-6): the mailbox for this caller, held `leaseMs`, where no
 * look holds it and none read it through since `readBefore`. Counted against the hour's cap like
 * any look, and claiming no debounce window: a ping during it owes a trailing look, and one after
 * it leads its own. False where another look has it or read it meanwhile.
 */
export async function claimSafetyLook(
  key: WatchKey,
  input: {
    readonly now: number;
    readonly readBefore: number;
    readonly looksPerHourMax: number;
    readonly leaseMs: number;
  }
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mailPushWatches)
      .where(keyIs(key))
      .for("update");
    if (!row || heldAt(row.lookingUntil, input.now)) return false;
    if (row.readAt !== null && row.readAt.getTime() >= input.readBefore) {
      return false;
    }
    const now = new Date(input.now);
    const hourFresh =
      row.looksHourStart === null ||
      input.now - row.looksHourStart.getTime() >= hourMs;
    const inHour = hourFresh ? 0 : row.looksInHour;
    if (inHour >= input.looksPerHourMax) return false;
    await tx
      .update(mailPushWatches)
      .set({
        looksHourStart: hourFresh ? now : row.looksHourStart,
        looksInHour: inHour + 1,
        lookingUntil: new Date(input.now + input.leaseMs),
      })
      .where(keyIs(key));
    return true;
  });
}

/** A look is over: the mailbox is free for the next (R7-5). */
export async function endLook(key: WatchKey) {
  await db
    .update(mailPushWatches)
    .set({ lookingUntil: null })
    .where(keyIs(key));
}

/**
 * A look read the mailbox through to `historyId` (round 7, R7-3): the counter forward, never back
 * (pings come out of order), and when, which keeps the consumers' polls from reading and the safety
 * read away. `handed`: it handed new mail out to every consumer, so the counter is the hand-out
 * now. Otherwise it read none (a read, a label or an archive pings too), and the hand-out stays
 * where it was, since nothing came between the two (round 7's cold check): a consumer that had
 * everything up to it is still covered, and the next batch still serves it.
 */
export async function noteRead(
  key: WatchKey,
  input: {
    readonly historyId: string;
    readonly at: Date;
    readonly handed: boolean;
  }
) {
  const through = /^\d{1,20}$/u.test(input.historyId)
    ? input.historyId
    : undefined;
  const moves =
    through === undefined
      ? sql`false`
      : sql`${mailPushWatches.historyId}::numeric < ${through}::numeric`;
  await db
    .update(mailPushWatches)
    .set({
      historyId:
        through === undefined
          ? sql`${mailPushWatches.historyId}`
          : sql`CASE WHEN ${moves} THEN ${through} ELSE ${mailPushWatches.historyId} END`,
      // Every right-hand side reads the row as it was, so this is the counter before the move.
      handedThrough: input.handed
        ? null
        : sql`CASE WHEN ${moves} THEN COALESCE(${mailPushWatches.handedThrough}, ${mailPushWatches.historyId}) ELSE ${mailPushWatches.handedThrough} END`,
      readAt: input.at,
    })
    .where(keyIs(key));
}

/**
 * A safety read found mail no ping announced (round 7's cold check): the proof that the mailbox's
 * pushes come is gone, so no consumer's poll is covered until a ping comes again. A ping that came
 * after `before`, the newest such mail's arrival, stands: pushes came after it.
 */
export async function notePushesMissed(
  key: WatchKey,
  input: { readonly before: Date }
) {
  await db
    .update(mailPushWatches)
    .set({ pingedAt: null })
    .where(
      and(
        keyIs(key),
        or(
          isNull(mailPushWatches.pingedAt),
          lt(mailPushWatches.pingedAt, input.before)
        )
      )
    );
}

/**
 * Help's bill finder owes its own read from `at` (R7-4): a batch held a bill or a deadline, or help
 * could not take the batch. The newest mark wins, so a later bill is never left for the next day.
 */
export async function noteHelpOwed(key: WatchKey, at: Date) {
  await db.update(mailPushWatches).set({ helpOwedAt: at }).where(keyIs(key));
}

/**
 * Help's bill finder owes its own read once `at` comes (round 7's cold check): a batch held a bill
 * or a deadline due past help's horizon, which comes inside it then. Never later than a mark it
 * finds, so a read owed sooner, or now, is never put off; help's own read then marks the day again
 * from what it found (`settleHelpOwed`).
 */
export async function noteHelpOwedBy(key: WatchKey, at: Date) {
  await db
    .update(mailPushWatches)
    .set({
      helpOwedAt: sql`CASE WHEN ${mailPushWatches.helpOwedAt} IS NULL OR ${mailPushWatches.helpOwedAt} > ${at.toISOString()}::timestamptz THEN ${at.toISOString()}::timestamptz ELSE ${mailPushWatches.helpOwedAt} END`,
    })
    .where(keyIs(key));
}

/**
 * Help read its own mail from `readAt` (R7-4): owed nothing more (`next` null), or another read at
 * `next`, when a bill it found and did not say may be asked about again, or one due past its
 * horizon comes inside it. A mark a look made after `readAt` stands, so a bill that landed
 * meanwhile is read at the next sweep, unless `next` is sooner.
 */
export async function settleHelpOwed(
  key: WatchKey,
  input: { readonly readAt: Date; readonly next: Date | null }
) {
  await db
    .update(mailPushWatches)
    .set({ helpOwedAt: input.next })
    .where(
      and(
        keyIs(key),
        or(
          isNull(mailPushWatches.helpOwedAt),
          lt(mailPushWatches.helpOwedAt, input.readAt)
        )
      )
    );
  if (input.next === null) return;
  // A later mark that stood is brought forward to `next` where that comes first.
  await db
    .update(mailPushWatches)
    .set({ helpOwedAt: input.next })
    .where(and(keyIs(key), gt(mailPushWatches.helpOwedAt, input.next)));
}

/**
 * One account's watch as its consumers ask after it (R7-3, R7-4), by their name for the account:
 * the counter the looks have read through and the last hand-out behind it, when they last did,
 * when Google's watch ends, the market its switch is read in, whether help owes its own read, and
 * the debounce's last ping, last look and owed look, which say whether its pushes come and
 * whether a ping waits on a look (round 7's cold check). Undefined where it has no watch.
 */
export async function mailboxCoverOf(userId: string, account: string) {
  const [row] = await db
    .select({
      provider: mailPushWatches.provider,
      market: mailPushWatches.market,
      historyId: mailPushWatches.historyId,
      handedThrough: mailPushWatches.handedThrough,
      readAt: mailPushWatches.readAt,
      expiresAt: mailPushWatches.expiresAt,
      helpOwedAt: mailPushWatches.helpOwedAt,
      pingedAt: mailPushWatches.pingedAt,
      lookedAt: mailPushWatches.lookedAt,
      lookOwed: mailPushWatches.lookOwed,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(
      and(
        eq(mailPushWatches.userId, userId),
        eq(connectorAccounts.account, account),
        eq(connectorAccounts.status, "active")
      )
    );
  return row;
}

/**
 * Watches the safety read takes this run (round 7, R7-6), longest unread first: their connection
 * active, Google's watch still running, and no look has read them through since `readBefore`.
 */
export async function watchesForSafety(input: {
  readonly readBefore: Date;
  readonly now: Date;
  readonly limit: number;
}) {
  return db
    .select({
      userId: mailPushWatches.userId,
      provider: mailPushWatches.provider,
      market: mailPushWatches.market,
      historyId: mailPushWatches.historyId,
      account: connectorAccounts.account,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(
      and(
        eq(connectorAccounts.status, "active"),
        gt(mailPushWatches.expiresAt, input.now),
        or(
          isNull(mailPushWatches.readAt),
          lt(mailPushWatches.readAt, input.readBefore)
        )
      )
    )
    .orderBy(sql`${mailPushWatches.readAt} ASC NULLS FIRST`)
    .limit(input.limit);
}

/**
 * Watches a ping still owes a look no chain will take (round 7's cold check): one past the hour's
 * cap, one whose chain ended or died. Their connection active, Google's watch still running, and
 * no look holding them now; longest since looked at first. The hourly sweep takes each.
 */
export async function watchesWithOwedLook(input: {
  readonly now: Date;
  readonly limit: number;
}) {
  return db
    .select({
      userId: mailPushWatches.userId,
      provider: mailPushWatches.provider,
      market: mailPushWatches.market,
      historyId: mailPushWatches.historyId,
      account: connectorAccounts.account,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(
      and(
        eq(mailPushWatches.lookOwed, true),
        eq(connectorAccounts.status, "active"),
        gt(mailPushWatches.expiresAt, input.now),
        or(
          isNull(mailPushWatches.lookingUntil),
          lte(mailPushWatches.lookingUntil, input.now)
        )
      )
    )
    .orderBy(sql`${mailPushWatches.lookedAt} ASC NULLS FIRST`)
    .limit(input.limit);
}

/**
 * Watches the sweep takes this run (GPU7), longest since renewed first: due a renewal (renewed before
 * `renewedBefore`, or ending before `endsBefore`), and every watch whose connection lapsed, so it
 * can be dropped. A watch that failed `failuresMax` times in a row waits for a reconnect.
 */
export async function watchesToSweep(input: {
  readonly renewedBefore: Date;
  readonly endsBefore: Date;
  readonly failuresMax: number;
  readonly limit: number;
}) {
  return db
    .select({
      userId: mailPushWatches.userId,
      provider: mailPushWatches.provider,
      market: mailPushWatches.market,
      addressHash: mailPushWatches.addressHash,
      status: connectorAccounts.status,
      account: connectorAccounts.account,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(
      or(
        eq(connectorAccounts.status, "lapsed"),
        and(
          lt(mailPushWatches.failures, input.failuresMax),
          or(
            lt(mailPushWatches.renewedAt, input.renewedBefore),
            lt(mailPushWatches.expiresAt, input.endsBefore)
          )
        )
      )
    )
    .orderBy(asc(mailPushWatches.renewedAt))
    .limit(input.limit);
}

/** Every watch in a market, for the sweep to end where the switch went off. */
export async function watchesIn(market: string, limit: number) {
  return db
    .select({
      userId: mailPushWatches.userId,
      provider: mailPushWatches.provider,
      addressHash: mailPushWatches.addressHash,
      account: connectorAccounts.account,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(eq(mailPushWatches.market, market))
    .limit(limit);
}

/** Markets that hold any watch, for the sweep's switch check. */
export async function marketsWithWatches() {
  const rows = await db
    .selectDistinct({ market: mailPushWatches.market })
    .from(mailPushWatches);
  return rows.map(({ market }) => market);
}

/**
 * Active Google connections that read mail and hold no watch yet (GPU7): ones made before push
 * existed, or whose start failed. Their account name and market, at most `limit`.
 */
export async function connectionsWithoutWatch(input: {
  readonly provider: string;
  readonly limit: number;
}) {
  return db
    .select({
      userId: connectorAccounts.userId,
      provider: connectorAccounts.provider,
      account: connectorAccounts.account,
      market: connectorAccounts.market,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(connectorAccounts)
    .leftJoin(
      mailPushWatches,
      and(
        eq(mailPushWatches.userId, connectorAccounts.userId),
        eq(mailPushWatches.provider, connectorAccounts.provider)
      )
    )
    .where(
      and(
        isNull(mailPushWatches.userId),
        eq(connectorAccounts.status, "active"),
        sql`(${connectorAccounts.provider} = ${input.provider} OR ${connectorAccounts.provider} LIKE ${`${input.provider}#%`})`,
        sql`'mail.read' = ANY(${connectorAccounts.abilities})`
      )
    )
    .orderBy(asc(connectorAccounts.createdAt))
    .limit(input.limit);
}

/** A renewal that failed: one more in a row. */
export async function noteRenewFailure(key: WatchKey) {
  await db
    .update(mailPushWatches)
    .set({ failures: sql`${mailPushWatches.failures} + 1` })
    .where(keyIs(key));
}

/** Their watches, for a disconnect to stop first. */
export async function watchesOf(userId: string) {
  return db
    .select({
      provider: mailPushWatches.provider,
      addressHash: mailPushWatches.addressHash,
      market: mailPushWatches.market,
      account: connectorAccounts.account,
      subjectHash: connectorAccounts.subjectHash,
    })
    .from(mailPushWatches)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.userId, mailPushWatches.userId),
        eq(connectorAccounts.provider, mailPushWatches.provider)
      )
    )
    .where(eq(mailPushWatches.userId, userId));
}

/** Whether another connection of ours watches the same mailbox, so a stop would end theirs too. */
export async function othersOnAddress(key: WatchKey, addressHash: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mailPushWatches)
    .where(
      and(
        eq(mailPushWatches.addressHash, addressHash),
        or(
          ne(mailPushWatches.userId, key.userId),
          ne(mailPushWatches.provider, key.provider)
        )
      )
    );
  return (row?.count ?? 0) > 0;
}

export async function removeWatch(key: WatchKey) {
  await db.delete(mailPushWatches).where(keyIs(key));
}
