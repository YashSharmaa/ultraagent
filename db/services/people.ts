/**
 * People messaging on any replica (PX1 to PX14). Names, requests, blocks and lists. Every move a
 * tap can race on (a request answered, a member joining, a name taken) is one conditional
 * statement, so of two taps or two replicas only one moves it. Nothing here decides who may do
 * what: the callers do, from the rows this returns. Caps and windows come in as arguments from the
 * agent layer, which reads them from `config/settings.ts`.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { uuidPrefixOf } from "@core/circles/keys";
import { circleLinks, circlePending } from "../schema/circles";
import { groupChats } from "../schema/groups";
import { teamMembers, teams } from "../schema/teams";
import {
  atNameTries,
  atNames,
  circleBlocks,
  circleListMembers,
  circleLists,
  circleRequests,
} from "../schema/people";
import type { circleBlockKinds, circleRequestStates } from "../schema/people";
import type { MessagingDatabase } from "./messaging";

type Db<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

const dayMs = 24 * 60 * 60_000;

/** A row by the twelve hex digits a button carries. */
const byShort = (column: AnyPgColumn, short: string) =>
  sql`${column}::text like ${`${uuidPrefixOf(short)}%`}`;

// Names ------------------------------------------------------------------------------------------

type AtNameRow = typeof atNames.$inferSelect;

/** Their live name, if they have one. */
export async function atNameOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select()
    .from(atNames)
    .where(and(eq(atNames.userId, userId), isNull(atNames.freedAt)))
    .limit(1);
  return row;
}

/** Whoever holds this name now, as compared; never a held one. */
export async function liveAtNameByKey<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, nameKey: string) {
  const [row] = await database
    .select()
    .from(atNames)
    .where(
      and(
        eq(atNames.nameKey, nameKey),
        isNull(atNames.freedAt),
        isNotNull(atNames.userId)
      )
    )
    .limit(1);
  return row;
}

/** The live names of these people, by user. */
export async function atNamesOfUsers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userIds: readonly string[]) {
  if (userIds.length === 0) return new Map<string, string>();
  const rows = await database
    .select({ userId: atNames.userId, name: atNames.name })
    .from(atNames)
    .where(and(inArray(atNames.userId, [...userIds]), isNull(atNames.freedAt)));
  return new Map(
    rows.flatMap((row) => (row.userId === null ? [] : [[row.userId, row.name]]))
  );
}

/** One more try at a name today, and how many that makes since the window began. */
export async function noteNameTry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: number }
) {
  const now = new Date(input.now);
  const windowStart = new Date(input.now - dayMs);
  const [row] = await database
    .insert(atNameTries)
    .values({ userId: input.userId, tries: 1, since: now })
    .onConflictDoUpdate({
      target: atNameTries.userId,
      set: {
        tries: sql`CASE WHEN ${atNameTries.since} < ${windowStart} THEN 1 ELSE ${atNameTries.tries} + 1 END`,
        since: sql`CASE WHEN ${atNameTries.since} < ${windowStart} THEN ${now} ELSE ${atNameTries.since} END`,
      },
    })
    .returning({ tries: atNameTries.tries });
  return row?.tries ?? 1;
}

export type ClaimOutcome =
  | { readonly outcome: "set"; readonly row: AtNameRow; readonly back: boolean }
  | { readonly outcome: "same"; readonly row: AtNameRow }
  | { readonly outcome: "taken" | "too_close" }
  | { readonly outcome: "too_soon"; readonly until: number };

/**
 * A name taken for someone, in one transaction. Their own name again is `same`. A name or a
 * look-alike someone holds, or holds in its hold, is `taken` or `too_close`, unless it was theirs
 * and is still held for them: that is taken back, at any time, since it only undoes their change.
 * Otherwise a change within `changeEveryMs` of the last is `too_soon`, and a new name frees the old
 * one into its hold, still theirs to take back.
 */
export async function claimAtName<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly name: string;
    readonly nameKey: string;
    readonly skeleton: string;
    readonly now: number;
    readonly changeEveryMs: number;
    readonly holdMs: number;
  }
): Promise<ClaimOutcome> {
  const at = new Date(input.now);
  try {
    return await database.transaction(async (transaction) => {
      const [current] = await transaction
        .select()
        .from(atNames)
        .where(and(eq(atNames.userId, input.userId), isNull(atNames.freedAt)))
        .limit(1);
      if (current?.nameKey === input.nameKey) {
        return { outcome: "same" as const, row: current };
      }
      const clashes = await transaction
        .select()
        .from(atNames)
        .where(
          or(
            eq(atNames.nameKey, input.nameKey),
            eq(atNames.skeleton, input.skeleton)
          )
        );
      const heldSince = input.now - input.holdMs;
      // A hold that ran out and the sweep has not reached yet is no hold.
      const live = clashes.filter(
        (row) => row.freedAt === null || row.freedAt.getTime() > heldSince
      );
      const stale = clashes.filter(
        (row) => row.freedAt !== null && row.freedAt.getTime() <= heldSince
      );
      const theirs = live.find(
        (row) =>
          row.userId === input.userId &&
          row.freedAt !== null &&
          row.nameKey === input.nameKey
      );
      const others = live.filter((row) => row !== theirs && row !== current);
      if (others.length > 0) {
        return {
          outcome: others.some((row) => row.nameKey === input.nameKey)
            ? ("taken" as const)
            : ("too_close" as const),
        };
      }
      if (theirs) {
        if (current) {
          await transaction
            .update(atNames)
            .set({ freedAt: at })
            .where(eq(atNames.id, current.id));
        }
        const [row] = await transaction
          .update(atNames)
          .set({ freedAt: null, setAt: current?.setAt ?? theirs.setAt })
          .where(eq(atNames.id, theirs.id))
          .returning();
        if (!row) throw new Error("The name was not saved.");
        return { outcome: "set" as const, row, back: true };
      }
      if (
        current &&
        current.setAt.getTime() > input.now - input.changeEveryMs
      ) {
        return {
          outcome: "too_soon" as const,
          until: current.setAt.getTime() + input.changeEveryMs,
        };
      }
      if (stale.length > 0) {
        await transaction.delete(atNames).where(
          inArray(
            atNames.id,
            stale.map((row) => row.id)
          )
        );
      }
      if (current) {
        await transaction
          .update(atNames)
          .set({ freedAt: at })
          .where(eq(atNames.id, current.id));
      }
      const [row] = await transaction
        .insert(atNames)
        .values({
          userId: input.userId,
          name: input.name,
          nameKey: input.nameKey,
          skeleton: input.skeleton,
          setAt: at,
        })
        .onConflictDoNothing()
        .returning();
      // Someone took it, or a look-alike, a moment ago: undo the freeing above.
      if (!row) throw new NameRace();
      return { outcome: "set" as const, row, back: false };
    });
  } catch (cause) {
    if (cause instanceof NameRace) return { outcome: "taken" };
    throw cause;
  }
}

/** Two people took the same name at once, and the unique index let one through. */
class NameRace extends Error {}

/**
 * Of these guesses (each already checked), which are free: no live or held name has its key or
 * skeleton. In the order given.
 */
export async function freeAtNames<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
  TGuess extends { readonly key: string; readonly skeleton: string },
>(
  database: Db<TQuery, TSchema>,
  guesses: readonly TGuess[]
): Promise<TGuess[]> {
  if (guesses.length === 0) return [];
  const rows = await database
    .select({ nameKey: atNames.nameKey, skeleton: atNames.skeleton })
    .from(atNames)
    .where(
      or(
        inArray(
          atNames.nameKey,
          guesses.map((guess) => guess.key)
        ),
        inArray(
          atNames.skeleton,
          guesses.map((guess) => guess.skeleton)
        )
      )
    );
  const keys = new Set(rows.map((row) => row.nameKey));
  const skeletons = new Set(rows.map((row) => row.skeleton));
  return guesses.filter(
    (guess) => !keys.has(guess.key) && !skeletons.has(guess.skeleton)
  );
}

/**
 * A person's names on erasure: freed into the hold with no user, so nobody can pose as someone who
 * just left and nobody can trace the name back to them.
 */
export async function freeAtNameOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string, now: number) {
  await database
    .update(atNames)
    .set({
      userId: null,
      freedAt: sql`coalesce(${atNames.freedAt}, ${new Date(now)})`,
    })
    .where(eq(atNames.userId, userId));
}

/**
 * Names whose owner went without `freeAtNameOf` (the key's set null) start their hold now; names
 * past their hold go. Returns how many went.
 */
export async function sweepAtNames<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number, holdMs: number) {
  await database
    .update(atNames)
    .set({ freedAt: new Date(now) })
    .where(and(isNull(atNames.userId), isNull(atNames.freedAt)));
  const gone = await database
    .delete(atNames)
    .where(lt(atNames.freedAt, new Date(now - holdMs)))
    .returning({ id: atNames.id });
  return gone.length;
}

// Requests ---------------------------------------------------------------------------------------

export type CircleRequestRow = typeof circleRequests.$inferSelect;
type RequestState = (typeof circleRequestStates)[number];
const unsettled: RequestState[] = ["open", "not_now", "blocked", "void"];

/** Requests they made since a day ago, cards to lists included (A7), and how many are open. */
export async function requestCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, fromUserId: string, now: number) {
  const [today] = await database
    .select({ n: count() })
    .from(circleRequests)
    .where(
      and(
        eq(circleRequests.fromUserId, fromUserId),
        gt(circleRequests.createdAt, new Date(now - dayMs))
      )
    );
  const [open] = await database
    .select({ n: count() })
    .from(circleRequests)
    .where(
      and(
        eq(circleRequests.fromUserId, fromUserId),
        eq(circleRequests.state, "open")
      )
    );
  return { today: today?.n ?? 0, open: open?.n ?? 0 };
}

export async function createRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly fromUserId: string;
    readonly toUserId: string | undefined;
    readonly nameKey: string | undefined;
    readonly shown: string;
    readonly listId?: string | undefined;
    /** "-" when no card is ever owed; left out, the sweep sends one. */
    readonly cardKey?: string | undefined;
    readonly now: number;
    readonly lapseMs: number;
  }
) {
  const [row] = await database
    .insert(circleRequests)
    .values({
      fromUserId: input.fromUserId,
      toUserId: input.toUserId ?? null,
      nameKey: input.nameKey ?? null,
      shown: input.shown,
      listId: input.listId ?? null,
      cardKey: input.cardKey ?? null,
      createdAt: new Date(input.now),
      expiresAt: new Date(input.now + input.lapseMs),
    })
    .returning();
  if (!row) throw new Error("The request was not saved.");
  return row;
}

export async function requestByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(circleRequests)
    .where(byShort(circleRequests.id, short))
    .limit(1);
  return row;
}

/**
 * Their newest request to this person or name that is not settled: open, answered Not now or
 * Block, or voided, and not yet told lapsed. From the sender's side all of these read "hasn't
 * accepted yet" (A9).
 */
export async function requestBetween<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly fromUserId: string;
    readonly toUserId?: string | undefined;
    readonly nameKey?: string | undefined;
    readonly listId?: string | undefined;
  }
) {
  const who = [
    input.toUserId === undefined
      ? undefined
      : eq(circleRequests.toUserId, input.toUserId),
    input.nameKey === undefined
      ? undefined
      : eq(circleRequests.nameKey, input.nameKey),
  ].filter((each) => each !== undefined);
  if (who.length === 0) return undefined;
  const [row] = await database
    .select()
    .from(circleRequests)
    .where(
      and(
        eq(circleRequests.fromUserId, input.fromUserId),
        or(...who),
        inArray(circleRequests.state, unsettled),
        isNull(circleRequests.toldAt),
        input.listId === undefined
          ? undefined
          : eq(circleRequests.listId, input.listId)
      )
    )
    .orderBy(desc(circleRequests.createdAt))
    .limit(1);
  return row;
}

/** The receiver's answer, only to an open request that is theirs: of two taps, one moves it. */
export async function answerRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly toUserId: string;
    readonly state: "accepted" | "not_now" | "blocked";
    readonly now: number;
  }
) {
  const [row] = await database
    .update(circleRequests)
    .set({ state: input.state, answeredAt: new Date(input.now) })
    .where(
      and(
        eq(circleRequests.id, input.id),
        eq(circleRequests.toUserId, input.toUserId),
        eq(circleRequests.state, "open")
      )
    )
    .returning();
  return row;
}

/**
 * A request asked by a name nobody held, set aside once the same sender asks for that name afresh
 * and someone holds it now (PX17): voided, and marked told, so it is never matched again, never
 * read as lapsed to them, and goes with the purge a day on. It is never delivered to the holder:
 * the fresh ask is what reaches them (D1, A9).
 */
export async function retireNamelessRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly fromUserId: string;
    readonly now: number;
  }
) {
  await database
    .update(circleRequests)
    .set({
      state: "void",
      answeredAt: new Date(input.now),
      toldAt: new Date(input.now),
      cardKey: sql`coalesce(${circleRequests.cardKey}, '-')`,
    })
    .where(
      and(
        eq(circleRequests.id, input.id),
        eq(circleRequests.fromUserId, input.fromUserId),
        isNull(circleRequests.toUserId)
      )
    );
}

/** Open requests between two people, either way, voided: a block, or a link made another way. */
export async function voidRequestsBetween<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, a: string, b: string, now: number) {
  await database
    .update(circleRequests)
    .set({
      state: "void",
      answeredAt: new Date(now),
      cardKey: sql`coalesce(${circleRequests.cardKey}, '-')`,
    })
    .where(
      and(
        eq(circleRequests.state, "open"),
        or(
          and(eq(circleRequests.fromUserId, a), eq(circleRequests.toUserId, b)),
          and(eq(circleRequests.fromUserId, b), eq(circleRequests.toUserId, a))
        )
      )
    );
}

/**
 * Open requests to them whose card reached them (`card_key` set, never "-"), still in time, newest
 * first: what the web's People page lists (WD5). One no card was owed for stays unseen, as in chat,
 * so the page tells them nothing the chat would not (D1).
 */
export async function requestsWaitingFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, toUserId: string, now: number, limit = 20) {
  return database
    .select()
    .from(circleRequests)
    .where(
      and(
        eq(circleRequests.toUserId, toUserId),
        eq(circleRequests.state, "open"),
        isNotNull(circleRequests.cardKey),
        ne(circleRequests.cardKey, "-"),
        gt(circleRequests.expiresAt, new Date(now))
      )
    )
    .orderBy(desc(circleRequests.createdAt))
    .limit(limit);
}

/** Open requests whose card the sweep still owes, oldest first. */
export async function requestsOwingCards<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, limit = 50) {
  return database
    .select()
    .from(circleRequests)
    .where(
      and(eq(circleRequests.state, "open"), isNull(circleRequests.cardKey))
    )
    .orderBy(asc(circleRequests.createdAt))
    .limit(limit);
}

/** The card's key, or "-" for none owed, set once: of two sweeps, one sends. */
export async function markRequestCard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, id: string, cardKey: string) {
  const [row] = await database
    .update(circleRequests)
    .set({ cardKey })
    .where(and(eq(circleRequests.id, id), isNull(circleRequests.cardKey)))
    .returning({ id: circleRequests.id });
  return row !== undefined;
}

/**
 * Requests past their time that the sender has not been told of: open ones lapse, and every one
 * not accepted is claimed for its one lapsed line (D1: Not now and Block read the same, later).
 */
export async function claimLapsedRequests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  const at = new Date(now);
  return database
    .update(circleRequests)
    .set({
      toldAt: at,
      state: sql`CASE WHEN ${circleRequests.state} = 'open' THEN 'lapsed' ELSE ${circleRequests.state} END`,
    })
    .where(
      and(
        lte(circleRequests.expiresAt, at),
        isNull(circleRequests.toldAt),
        ne(circleRequests.state, "accepted")
      )
    )
    .returning();
}

/** Requests a day past settling go: told lapsed, or accepted. */
export async function purgeRequests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  const before = new Date(now - dayMs);
  await database
    .delete(circleRequests)
    .where(
      or(
        lt(circleRequests.toldAt, before),
        and(
          eq(circleRequests.state, "accepted"),
          lt(circleRequests.answeredAt, before)
        )
      )
    );
}

// Blocks, mutes and Not nows ---------------------------------------------------------------------

type BlockKind = (typeof circleBlockKinds)[number];

/** A block, a mute, or one more Not now (its count goes up, and its cool-off starts again). */
export async function setBlock<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly otherUserId: string;
    readonly kind: BlockKind;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .insert(circleBlocks)
    .values({
      userId: input.userId,
      otherUserId: input.otherUserId,
      kind: input.kind,
      count: 1,
      createdAt: at,
    })
    .onConflictDoUpdate({
      target: [
        circleBlocks.userId,
        circleBlocks.otherUserId,
        circleBlocks.kind,
      ],
      set:
        input.kind === "not_now"
          ? { count: sql`${circleBlocks.count} + 1`, createdAt: at }
          : { createdAt: sql`${circleBlocks.createdAt}` },
    })
    .returning();
  return row;
}

export async function removeBlock<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly otherUserId: string;
    readonly kind: BlockKind;
  }
) {
  const [row] = await database
    .delete(circleBlocks)
    .where(
      and(
        eq(circleBlocks.userId, input.userId),
        eq(circleBlocks.otherUserId, input.otherUserId),
        eq(circleBlocks.kind, input.kind)
      )
    )
    .returning();
  return row;
}

/** Whether either of the two blocked the other. */
export async function blockedEitherWay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, a: string, b: string) {
  const [row] = await database
    .select({ userId: circleBlocks.userId })
    .from(circleBlocks)
    .where(
      and(
        eq(circleBlocks.kind, "block"),
        or(
          and(eq(circleBlocks.userId, a), eq(circleBlocks.otherUserId, b)),
          and(eq(circleBlocks.userId, b), eq(circleBlocks.otherUserId, a))
        )
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether `toUserId` said Not now to `fromUserId` within the cool-off, or has said it `silentAfter`
 * times (A8): either way, nothing more of `fromUserId`'s reaches them unasked.
 */
export async function coolingOff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly fromUserId: string;
    readonly toUserId: string;
    readonly now: number;
    readonly notNowMs: number;
    readonly silentAfter: number;
  }
) {
  const [row] = await database
    .select({ count: circleBlocks.count, createdAt: circleBlocks.createdAt })
    .from(circleBlocks)
    .where(
      and(
        eq(circleBlocks.kind, "not_now"),
        eq(circleBlocks.userId, input.toUserId),
        eq(circleBlocks.otherUserId, input.fromUserId)
      )
    )
    .limit(1);
  if (!row) return false;
  return (
    row.count >= input.silentAfter ||
    row.createdAt.getTime() > input.now - input.notNowMs
  );
}

/** Whether the viewer muted the sender, or the list the line comes through. */
export async function muteOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  viewerUserId: string,
  senderUserId: string,
  listId?: string
) {
  const [person] = await database
    .select({ userId: circleBlocks.userId })
    .from(circleBlocks)
    .where(
      and(
        eq(circleBlocks.kind, "mute"),
        eq(circleBlocks.userId, viewerUserId),
        eq(circleBlocks.otherUserId, senderUserId)
      )
    )
    .limit(1);
  if (person) return true;
  if (listId === undefined) return false;
  const [member] = await database
    .select({ mutedAt: circleListMembers.mutedAt })
    .from(circleListMembers)
    .where(
      and(
        eq(circleListMembers.listId, listId),
        eq(circleListMembers.memberUserId, viewerUserId),
        isNotNull(circleListMembers.mutedAt)
      )
    )
    .limit(1);
  return member !== undefined;
}

/** Their own blocks and mutes, for their view and their export; never anyone's of them. */
export async function blocksOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  return database
    .select()
    .from(circleBlocks)
    .where(eq(circleBlocks.userId, userId))
    .orderBy(asc(circleBlocks.createdAt));
}

/**
 * A held line between two people, either way, goes (A11): after a block or a removal, nothing
 * waiting goes later.
 */
export async function dropHeldPairLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, a: string, b: string) {
  await database
    .delete(circlePending)
    .where(
      or(
        and(eq(circlePending.userId, a), eq(circlePending.aboutUserId, b)),
        and(eq(circlePending.userId, b), eq(circlePending.aboutUserId, a))
      )
    );
}

/** A circle link by the twelve hex digits a button carries. */
export async function linkByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(circleLinks)
    .where(byShort(circleLinks.id, short))
    .limit(1);
  return row;
}

/**
 * The names of their work teams and the channel groups they own: a list called the same is one
 * question, never a guess (1.5).
 */
export async function teamAndGroupNamesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const teamRows = await database
    .select({ name: teams.name })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(eq(teamMembers.userId, userId));
  const groupRows = await database
    .select({ name: groupChats.title })
    .from(groupChats)
    .where(eq(groupChats.ownerUserId, userId));
  return [
    ...teamRows.map((row) => ({ name: row.name, kind: "team" as const })),
    ...groupRows.flatMap((row) =>
      row.name === null ? [] : [{ name: row.name, kind: "group chat" as const }]
    ),
  ];
}

// Lists ------------------------------------------------------------------------------------------

export async function createList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly ownerUserId: string;
    readonly name: string;
    readonly nameKey: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .insert(circleLists)
    .values({ ...input, createdAt: new Date(input.now) })
    .onConflictDoNothing()
    .returning();
  return row;
}

export async function listsOwnedCount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, ownerUserId: string) {
  const [row] = await database
    .select({ n: count() })
    .from(circleLists)
    .where(eq(circleLists.ownerUserId, ownerUserId));
  return row?.n ?? 0;
}

export async function listById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(circleLists)
    .where(eq(circleLists.id, id))
    .limit(1);
  return row;
}

export async function listByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(circleLists)
    .where(byShort(circleLists.id, short))
    .limit(1);
  return row;
}

/** Every list they own or are in, with how many are in it besides the owner. */
export async function listsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const memberOf = database
    .select({ listId: circleListMembers.listId })
    .from(circleListMembers)
    .where(
      and(
        eq(circleListMembers.memberUserId, userId),
        eq(circleListMembers.state, "in")
      )
    );
  const lists = await database
    .select()
    .from(circleLists)
    .where(
      or(eq(circleLists.ownerUserId, userId), inArray(circleLists.id, memberOf))
    )
    .orderBy(asc(circleLists.createdAt));
  if (lists.length === 0) return [];
  const counts = await database
    .select({ listId: circleListMembers.listId, n: count() })
    .from(circleListMembers)
    .where(
      and(
        inArray(
          circleListMembers.listId,
          lists.map((list) => list.id)
        ),
        eq(circleListMembers.state, "in")
      )
    )
    .groupBy(circleListMembers.listId);
  const muted = await database
    .select({ listId: circleListMembers.listId })
    .from(circleListMembers)
    .where(
      and(
        eq(circleListMembers.memberUserId, userId),
        isNotNull(circleListMembers.mutedAt)
      )
    );
  const mutedIds = new Set(muted.map((row) => row.listId));
  return lists.map((list) => ({
    list,
    role:
      list.ownerUserId === userId ? ("owner" as const) : ("member" as const),
    members: counts.find((row) => row.listId === list.id)?.n ?? 0,
    muted: mutedIds.has(list.id),
  }));
}

/** Their list by its name, as compared: one they own first, else one they are in. */
export async function listNamed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string, nameKey: string) {
  const all = await listsOf(database, userId);
  const named = all.filter((each) => each.list.nameKey === nameKey);
  return named.find((each) => each.role === "owner") ?? named[0];
}

/** Everyone asked into a list, in it or not yet, besides the owner. */
export async function listMembers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, listId: string) {
  return database
    .select()
    .from(circleListMembers)
    .where(eq(circleListMembers.listId, listId))
    .orderBy(asc(circleListMembers.invitedAt));
}

/** The members who joined, besides the owner: who a list line goes to. */
export async function listMembersIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, listId: string) {
  return database
    .select({
      memberUserId: circleListMembers.memberUserId,
      mutedAt: circleListMembers.mutedAt,
    })
    .from(circleListMembers)
    .where(
      and(
        eq(circleListMembers.listId, listId),
        eq(circleListMembers.state, "in")
      )
    )
    .orderBy(asc(circleListMembers.joinedAt));
}

/**
 * Someone asked into a list, if there is room: the count and the insert in one statement, so two
 * adds at once can't make it 26. False when it is full or they were already asked.
 */
export async function inviteMember<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly listId: string;
    readonly memberUserId: string;
    readonly cap: number;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    // The list's row held while counting, so two adds at once can't make it one too many.
    const [list] = await transaction
      .select({ id: circleLists.id })
      .from(circleLists)
      .where(eq(circleLists.id, input.listId))
      .for("update");
    if (!list) return false;
    const [held] = await transaction
      .select({ n: count() })
      .from(circleListMembers)
      .where(eq(circleListMembers.listId, input.listId));
    if ((held?.n ?? 0) >= input.cap) return false;
    const [row] = await transaction
      .insert(circleListMembers)
      .values({
        listId: input.listId,
        memberUserId: input.memberUserId,
        state: "invited",
        invitedAt: new Date(input.now),
      })
      .onConflictDoNothing()
      .returning({ listId: circleListMembers.listId });
    return row !== undefined;
  });
}

/** How many are asked into a list, in or not yet. */
export async function memberCount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, listId: string) {
  const [row] = await database
    .select({ n: count() })
    .from(circleListMembers)
    .where(eq(circleListMembers.listId, listId));
  return row?.n ?? 0;
}

/** A member's own [Join]: only from asked to in, so a repeated tap moves nothing. */
export async function joinList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly listId: string;
    readonly memberUserId: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(circleListMembers)
    .set({ state: "in", joinedAt: new Date(input.now) })
    .where(
      and(
        eq(circleListMembers.listId, input.listId),
        eq(circleListMembers.memberUserId, input.memberUserId),
        eq(circleListMembers.state, "invited")
      )
    )
    .returning();
  return row;
}

/** Leaving, a Not now, or the owner taking someone out: the row goes. */
export async function removeMember<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, listId: string, memberUserId: string) {
  const [row] = await database
    .delete(circleListMembers)
    .where(
      and(
        eq(circleListMembers.listId, listId),
        eq(circleListMembers.memberUserId, memberUserId)
      )
    )
    .returning();
  return row;
}

/** The blocked person out of every list the blocker owns, and the blocker out of theirs. */
export async function removeFromListsBetween<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, ownerUserId: string, otherUserId: string) {
  const owned = (who: string) =>
    database
      .select({ id: circleLists.id })
      .from(circleLists)
      .where(eq(circleLists.ownerUserId, who));
  await database
    .delete(circleListMembers)
    .where(
      or(
        and(
          eq(circleListMembers.memberUserId, otherUserId),
          inArray(circleListMembers.listId, owned(ownerUserId))
        ),
        and(
          eq(circleListMembers.memberUserId, ownerUserId),
          inArray(circleListMembers.listId, owned(otherUserId))
        )
      )
    );
}

export async function renameList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly ownerUserId: string;
    readonly name: string;
    readonly nameKey: string;
  }
) {
  const [clash] = await database
    .select({ id: circleLists.id })
    .from(circleLists)
    .where(
      and(
        eq(circleLists.ownerUserId, input.ownerUserId),
        eq(circleLists.nameKey, input.nameKey),
        ne(circleLists.id, input.id)
      )
    )
    .limit(1);
  if (clash) return undefined;
  const [row] = await database
    .update(circleLists)
    .set({ name: input.name, nameKey: input.nameKey })
    .where(
      and(
        eq(circleLists.id, input.id),
        eq(circleLists.ownerUserId, input.ownerUserId)
      )
    )
    .returning();
  return row;
}

/** The owner ends it: the list and every member row go, and the members who were in come back. */
export async function endList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, id: string, ownerUserId: string) {
  const members = await listMembersIn(database, id);
  const [row] = await database
    .delete(circleLists)
    .where(
      and(eq(circleLists.id, id), eq(circleLists.ownerUserId, ownerUserId))
    )
    .returning();
  return row && { list: row, members };
}

/** A member mutes or unmutes a list they're in. */
export async function muteList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly listId: string;
    readonly memberUserId: string;
    readonly muted: boolean;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(circleListMembers)
    .set({ mutedAt: input.muted ? new Date(input.now) : null })
    .where(
      and(
        eq(circleListMembers.listId, input.listId),
        eq(circleListMembers.memberUserId, input.memberUserId)
      )
    )
    .returning();
  return row;
}

// Rights -----------------------------------------------------------------------------------------

/**
 * What a person can take with them: their names (live and held for them), the requests they made
 * and those made of them that reached them, their own blocks, mutes and Not nows, the lists they own
 * with who is in them, and the lists they're in. Never anyone else's block of them.
 */
export async function peopleForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const names = await database
    .select({
      name: atNames.name,
      setAt: atNames.setAt,
      freedAt: atNames.freedAt,
    })
    .from(atNames)
    .where(eq(atNames.userId, userId));
  const requests = await database
    .select({
      id: circleRequests.id,
      fromUserId: circleRequests.fromUserId,
      toUserId: circleRequests.toUserId,
      shown: circleRequests.shown,
      state: circleRequests.state,
      listId: circleRequests.listId,
      createdAt: circleRequests.createdAt,
      answeredAt: circleRequests.answeredAt,
    })
    .from(circleRequests)
    .where(
      or(
        eq(circleRequests.fromUserId, userId),
        and(
          eq(circleRequests.toUserId, userId),
          isNotNull(circleRequests.cardKey),
          notInArray(circleRequests.cardKey, ["-"])
        )
      )
    );
  const blocks = await blocksOf(database, userId);
  const lists = await listsOf(database, userId);
  const owned = await Promise.all(
    lists
      .filter((each) => each.role === "owner")
      .map(async (each) => ({
        name: each.list.name,
        createdAt: each.list.createdAt,
        members: (await listMembers(database, each.list.id)).map((member) => ({
          state: member.state,
          invitedAt: member.invitedAt,
          joinedAt: member.joinedAt,
        })),
      }))
  );
  return {
    names: names.map((row) => ({
      name: row.name,
      setAt: row.setAt.toISOString(),
      freedAt: row.freedAt?.toISOString(),
    })),
    requests: requests.map((row) => ({
      direction: row.fromUserId === userId ? "made" : "received",
      // Only what they typed themselves: what someone else called them stays theirs, and a request
      // their link to connect made, for which they typed nothing, names nobody (WD20).
      asked:
        row.fromUserId === userId && row.shown !== "" ? row.shown : undefined,
      state: row.state,
      toAList: row.listId !== null,
      createdAt: row.createdAt.toISOString(),
      answeredAt: row.answeredAt?.toISOString(),
    })),
    blocks: blocks.map((row) => ({
      kind: row.kind,
      count: row.count,
      createdAt: row.createdAt.toISOString(),
    })),
    lists: owned.map((list) => ({
      name: list.name,
      createdAt: list.createdAt.toISOString(),
      members: list.members.map((member) => ({
        state: member.state,
        invitedAt: member.invitedAt.toISOString(),
        joinedAt: member.joinedAt?.toISOString(),
      })),
    })),
    listsIn: lists
      .filter((each) => each.role === "member")
      .map((each) => ({ name: each.list.name, muted: each.muted })),
  };
}
