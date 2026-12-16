/**
 * Incognito's rows (TS-08, decision RR13): when a direct chat's window started, and the deletion
 * at its end of everything kept from it in the meantime. That deletion reads the schema rather
 * than a list, so a store added later ends with incognito by itself: every table holding this
 * conversation's rows by `conversation_id` with a `created_at` loses those made since the window
 * started, the cascades take what hangs off them, and the few kept on purpose are named here with
 * their reason. Messages a market's floor keeps are sealed under it first, as every deletion
 * seals them. Counts by store, never a word; it takes its handle, as the other rights services do.
 */
import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  sql,
} from "drizzle-orm";
import type { Column } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { errandKinds } from "@core/errands/model";
import type { RetentionFloor } from "@core/rights/retention";
import type { IncognitoCounts } from "@core/rights/incognito";
import { deliveredMessages, messageSources } from "../schema/audit";
import { madeFiles } from "../schema/files";
import { conversationMessages, conversationTurns } from "../schema/messaging";
import { monitors } from "../schema/monitors";
import {
  incognitoHolds,
  incognitoWindows,
  statutoryHolds,
} from "../schema/rights";
import { scheduledAgentJobs } from "../schema/schedules";
import { backgroundTasks } from "../schema/tasks";
import type { AuditDatabase } from "./audit/ledger";
import type { AuditKeyring } from "./audit/keys";
import { holdOnEverything } from "./audit/retention";
import { forgetChainsWrittenSince } from "./chains";
import type { ChainRow } from "./chains";
import { forgetErrandWordsWrittenSince } from "./errands";
import { heldUnderFloor } from "./erasure";
import { dropLinesOfWatchesWhere } from "./monitors";
import { forgetTaskWordsWrittenSince } from "./tasks";

/**
 * Conversation rows that do not end with incognito, each for its reason. Anything else this
 * conversation made since the window started goes.
 */
const keptThroughIncognito = new Map([
  // Taken first, explicitly: its words are sealed under a floor where one is in force.
  ["conversation_messages", "deleted first, sealed under a floor in force"],
  // Taken first too, with what was delivered and read on each turn.
  ["conversation_turns", "deleted first, with the turns' delivery records"],
  // Read first, so the agent layer can take each file's bytes from the store.
  ["made_files", "deleted first, with their bytes"],
  // A code project and its recipes hold machines and sealed copies in the store, which only the
  // workspace's own path ends; deleting the rows here would leave those behind. The caller runs
  // that path first when a code job ran in the window (`forgetTheirFiles`, F48).
  [
    "compute_projects",
    "the workspace's, whose machines and copies its own path ends",
  ],
  ["code_recipes", "the workspace's, as its project is"],
  ["code_recipe_runs", "the workspace's, as its project is"],
]);

/** Which group a table's rows are counted under in the line that ends it. */
const countedAs = new Map<string, keyof IncognitoCounts>([
  ["automations", "set_up"],
  ["care_reminders", "set_up"],
  ["errands", "work"],
  ["chains", "work"],
]);

const tableRow = z.object({ table_name: z.string() });
const countRow = z.object({ n: z.coerce.number() });

export async function openIncognito<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly subjectHash: string;
  }
) {
  const opened = await database
    .insert(incognitoWindows)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      subjectHash: input.subjectHash,
    })
    .onConflictDoNothing()
    .returning({ startedAt: incognitoWindows.startedAt });
  if (opened.length > 0) return "opened" as const;
  // One that ended by itself and has not been said yet starts again: it is the same chat.
  const restarted = await database
    .update(incognitoWindows)
    .set({ startedAt: sql`now()`, endedAt: null })
    .where(
      and(
        eq(incognitoWindows.conversationId, input.conversationId),
        isNotNull(incognitoWindows.endedAt)
      )
    )
    .returning({ startedAt: incognitoWindows.startedAt });
  return restarted.length > 0 ? ("opened" as const) : ("already" as const);
}

export async function incognitoWindowOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select()
    .from(incognitoWindows)
    .where(eq(incognitoWindows.conversationId, conversationId));
  return row;
}

/** Whether any chat of theirs is in incognito now: what has no conversation of its own reads. */
export async function incognitoOpenFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({ id: incognitoWindows.conversationId })
    .from(incognitoWindows)
    .where(
      and(eq(incognitoWindows.userId, userId), isNull(incognitoWindows.endedAt))
    )
    .limit(1);
  return row !== undefined;
}

/** Windows that ended by themselves and are still to be said, for whoever is writing now. */
export async function lapsedUntold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHash: string) {
  return database
    .select({
      conversationId: incognitoWindows.conversationId,
      left: incognitoWindows.left,
    })
    .from(incognitoWindows)
    .where(
      and(
        eq(incognitoWindows.subjectHash, subjectHash),
        isNotNull(incognitoWindows.endedAt)
      )
    );
}

/** Open windows with no message from them for a day, with where to end each one. */
export async function quietWindows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly quietSince: Date; readonly limit: number }
) {
  const newest = sql<Date | null>`(SELECT max(${conversationMessages.createdAt}) FROM ${conversationMessages} WHERE ${conversationMessages.conversationId} = ${incognitoWindows.conversationId} AND ${conversationMessages.direction} = 'in')`;
  return database
    .select({
      conversationId: incognitoWindows.conversationId,
      userId: incognitoWindows.userId,
      subjectHash: incognitoWindows.subjectHash,
      startedAt: incognitoWindows.startedAt,
      newest: sql<Date | string | null>`${newest}`,
    })
    .from(incognitoWindows)
    .where(
      and(
        isNull(incognitoWindows.endedAt),
        lt(incognitoWindows.startedAt, input.quietSince),
        sql`coalesce(${newest}, ${incognitoWindows.startedAt}) < ${input.quietSince.toISOString()}::timestamptz`
      )
    )
    .limit(input.limit);
}

/** Their direct chat's own id at its channel, which a routine is kept under. */
async function providerIdOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  const { rows } = z
    .object({ rows: z.array(z.object({ id: z.string() })) })
    .parse(
      await database.execute(
        sql`SELECT provider_conversation_id AS id FROM conversations WHERE id = ${conversationId}`
      )
    );
  return rows[0]?.id;
}

/**
 * Everything kept from a window, gone in one transaction: its messages (sealed first under a
 * floor in force), its turns with what was delivered and read on them, what was made in it (whose
 * bytes the caller takes from the store by the keys returned), what was set up in it to run later,
 * the work it started, and every other row this conversation made since it began; and the words
 * written in it into a job, a chain or an errand made before it (the convergence cold check on
 * registry 7b, item 4), which lose their words whole, the chains among them ending, for the caller
 * to stop their watches and legs. What a turn still running writes after this is that turn's, and
 * goes with the session the caller ends.
 */
export async function deleteIncognitoRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly subjectHash: string;
    readonly market: string;
    readonly since: Date;
    /**
     * Where a window that a hold kept ended (finding 120): only what came before it goes, never
     * what was said after the window, and the chat's window row, which may be a new one, stays.
     * The end is on the database's clock and counts as in the window, so a word written in the
     * same millisecond as the end goes with it (AMH23).
     */
    readonly until?: Date | undefined;
    readonly now: Date;
    /** A market's floor on messages in force now, and the keys to seal under it. */
    readonly floor: RetentionFloor | undefined;
    readonly keyring: AuditKeyring | undefined;
  }
): Promise<{
  readonly counts: IncognitoCounts;
  readonly blobKeys: readonly string[];
  /** Each made file's row, kept past its time until its bytes go. */
  readonly made: readonly { readonly id: string; readonly blobKey: string }[];
  /** Chains made before it, worded in it, that it ended: their watches and legs are the caller's. */
  readonly endedChains: readonly ChainRow[];
}> {
  const { conversationId, since, until } = input;
  const before = (column: Column) =>
    until === undefined ? undefined : lte(column, until);
  const owner = `better-auth:${input.userId}`;
  const providerId = await providerIdOf(database, conversationId);
  return database.transaction(async (transaction) => {
    const inWindow = and(
      eq(conversationMessages.conversationId, conversationId),
      gte(conversationMessages.createdAt, since),
      before(conversationMessages.createdAt)
    );
    // Words are read only for what a floor keeps (DAR13), so a message sealed under a key we no
    // longer hold goes with the window like the rest.
    const said = await transaction
      .select({
        id: conversationMessages.id,
        direction: conversationMessages.direction,
        channel: conversationMessages.channel,
        createdAt: conversationMessages.createdAt,
      })
      .from(conversationMessages)
      .where(inWindow);
    const holds = await heldUnderFloor(transaction, {
      messages: said,
      floor: input.floor,
      keyring: input.keyring,
      market: input.market,
      subjectHash: input.subjectHash,
      now: input.now,
    });
    if (holds.length > 0) {
      await transaction.insert(statutoryHolds).values([...holds]);
    }
    const messages = await transaction
      .delete(conversationMessages)
      .where(inWindow)
      .returning({ id: conversationMessages.id });
    const turns = await transaction
      .delete(conversationTurns)
      .where(
        and(
          eq(conversationTurns.conversationId, conversationId),
          gte(conversationTurns.createdAt, since),
          before(conversationTurns.createdAt)
        )
      )
      .returning({ turnKey: conversationTurns.turnKey });
    const turnKeys = turns.map((turn) => turn.turnKey);
    if (turnKeys.length > 0) {
      const delivered = await transaction
        .delete(deliveredMessages)
        .where(inArray(deliveredMessages.turnKey, turnKeys))
        .returning({ traceId: deliveredMessages.traceId });
      const traces = [
        ...new Set(
          delivered.flatMap((row) => (row.traceId ? [row.traceId] : []))
        ),
      ];
      if (traces.length > 0) {
        await transaction
          .delete(messageSources)
          .where(inArray(messageSources.traceId, traces));
      }
    }
    // What was made in it stops opening now, and its row goes only once its bytes have (finding
    // 66): a row whose bytes could not go yet is past its time, so the nightly purge takes both.
    const made = await transaction
      .update(madeFiles)
      .set({ expiresAt: input.now, forgottenAt: input.now })
      .where(
        and(
          eq(madeFiles.conversationId, conversationId),
          gte(madeFiles.createdAt, since),
          before(madeFiles.createdAt)
        )
      )
      .returning({ id: madeFiles.id, blobKey: madeFiles.blobKey });
    // Set up to run later: a routine is kept under the chat's own id at its channel, a watch under ours.
    const routines = providerId
      ? await transaction
          .delete(scheduledAgentJobs)
          .where(
            and(
              eq(scheduledAgentJobs.createdByUserId, owner),
              eq(scheduledAgentJobs.conversationId, providerId),
              gte(scheduledAgentJobs.createdAt, since),
              before(scheduledAgentJobs.createdAt)
            )
          )
          .returning({ id: scheduledAgentJobs.id })
      : [];
    const madeHere = and(
      eq(monitors.createdByUserId, owner),
      eq(monitors.conversationId, conversationId),
      gte(monitors.createdAt, since),
      before(monitors.createdAt)
    );
    // Their lines not yet gone go first, as a stop drops them (core-build, AE140, I5).
    await dropLinesOfWatchesWhere(transaction, madeHere);
    const watches = await transaction
      .delete(monitors)
      .where(madeHere)
      .returning({ id: monitors.id });
    // Work it started that is still running was stopped a moment ago by the caller; it goes whole.
    const work = await transaction
      .delete(backgroundTasks)
      .where(
        and(
          eq(backgroundTasks.conversationId, conversationId),
          gte(backgroundTasks.createdAt, since),
          before(backgroundTasks.createdAt)
        )
      )
      .returning({ id: backgroundTasks.id });
    const counts: Partial<Record<keyof IncognitoCounts, number>> = {
      messages: messages.length,
      made: made.length,
      set_up: routines.length + watches.length,
      work: work.length,
    };
    // Every other row this conversation made in the meantime, table by table, from the schema.
    const tables = z
      .object({ rows: z.array(tableRow) })
      .parse(
        await transaction.execute(sql`
            SELECT c.table_name FROM information_schema.columns c
            JOIN information_schema.columns t
              ON t.table_schema = c.table_schema AND t.table_name = c.table_name
             AND t.column_name = 'created_at'
            JOIN information_schema.tables b
              ON b.table_schema = c.table_schema AND b.table_name = c.table_name
             AND b.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND c.column_name = 'conversation_id'
              AND c.data_type = 'uuid'
            ORDER BY c.table_name
          `)
      )
      .rows.map((row) => row.table_name)
      .filter(
        (table) =>
          !keptThroughIncognito.has(table) &&
          table !== "background_tasks" &&
          // Taken above, row by row once its bytes go.
          table !== "made_files" &&
          table !== "incognito_windows" &&
          // A held window's bounds go once its deletion has run (finding 120).
          table !== "incognito_holds"
      );
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (const table of tables) {
      const result = await transaction.execute(
        until === undefined
          ? sql`WITH gone AS (DELETE FROM ${sql.identifier(table)} WHERE conversation_id = ${conversationId} AND created_at >= ${since.toISOString()}::timestamptz RETURNING 1) SELECT count(*)::int AS n FROM gone`
          : sql`WITH gone AS (DELETE FROM ${sql.identifier(table)} WHERE conversation_id = ${conversationId} AND created_at >= ${since.toISOString()}::timestamptz AND created_at <= ${until.toISOString()}::timestamptz RETURNING 1) SELECT count(*)::int AS n FROM gone`
      );
      const n =
        z.object({ rows: z.array(countRow) }).parse(result).rows[0]?.n ?? 0;
      const group = countedAs.get(table);
      if (group !== undefined && n > 0)
        counts[group] = (counts[group] ?? 0) + n;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // Words written in the window into rows made before it: a job changed or started again in it, a
    // chain planned again or a step's findings, an errand's plan or closing line. Each loses its words
    // whole, as the rows made in it went whole (item 4).
    const written = {
      userId: input.userId,
      conversationId,
      from: since,
      until,
      madeBefore: since,
      terms: [],
    };
    const nowMs = input.now.getTime();
    const jobs = await forgetTaskWordsWrittenSince(transaction, {
      ...written,
      held: false,
      now: nowMs,
    });
    const chainsWritten = await forgetChainsWrittenSince(transaction, {
      ...written,
      now: nowMs,
    });
    // Every kind: what was set up in the window went with its rows above, and words written in it
    // into a standing thing made before it go too, as a job's and a chain's do.
    const errandsWritten = await forgetErrandWordsWrittenSince(transaction, {
      ...written,
      kinds: errandKinds,
    });
    const reworded =
      jobs.roots.length +
      chainsWritten.cleared +
      errandsWritten.cleared.filter(
        ({ kind }) => kind !== "job" && kind !== "chain"
      ).length;
    if (reworded > 0) counts.work = (counts.work ?? 0) + reworded;
    if (until === undefined) {
      await transaction
        .delete(incognitoWindows)
        .where(eq(incognitoWindows.conversationId, conversationId));
    }
    return {
      counts,
      blobKeys: made.map((row) => row.blobKey),
      made: made.map((row) => ({ id: row.id, blobKey: row.blobKey })),
      endedChains: chainsWritten.ended,
    };
  });
}

/**
 * A window that ended by itself keeps only its row, with `ended_at`, until their next message says
 * so: the words went with `deleteIncognitoRows`, which the caller ran first.
 */
export async function markIncognitoLapsed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly subjectHash: string;
    readonly at: Date;
    /** What could not all go, for the line they are told (finding 66's sibling). */
    readonly left?: "files" | "project" | undefined;
  }
) {
  const left = input.left ?? null;
  await database
    .insert(incognitoWindows)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      subjectHash: input.subjectHash,
      startedAt: input.at,
      endedAt: input.at,
      left,
    })
    .onConflictDoUpdate({
      target: incognitoWindows.conversationId,
      set: { endedAt: input.at, left },
    });
}

/**
 * A window that ended while a hold kept its words, or could not be read (finding 120): its bounds
 * are kept, so what was said in it goes once no hold covers it, and the window row itself goes.
 */
export async function keepHeldIncognito<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly subjectHash: string;
    readonly market: string;
    readonly channel: string;
    readonly startedAt: Date;
  }
) {
  await database.transaction(async (transaction) => {
    // The window ends now on the database's clock, the one its words' times were written by, so
    // nothing said in it falls after its end (AMH23). Never this process's clock.
    await transaction
      .insert(incognitoHolds)
      .values({ ...input, endedAt: sql`now()` });
    await transaction
      .delete(incognitoWindows)
      .where(eq(incognitoWindows.conversationId, input.conversationId));
  });
}

/** Held windows, oldest first, a few a sweep, for the sweep to read the hold on again. */
export async function heldIncognito<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit: number) {
  // While a hold on everything stands none could go, so none is read (S2's sibling).
  if (await holdOnEverything(database)) return [];
  return database
    .select()
    .from(incognitoHolds)
    .orderBy(
      sql`${incognitoHolds.heldReadAt} ASC NULLS FIRST`,
      incognitoHolds.createdAt
    )
    .limit(limit);
}

/** A held window the sweep read and could not run yet: it goes to the back of the next ones. */
export async function noteHeldIncognitoRead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, at: Date) {
  await database
    .update(incognitoHolds)
    .set({ heldReadAt: at })
    .where(eq(incognitoHolds.id, id));
}

/** A held window whose deletion ran: its bounds go too. */
export async function forgetHeldIncognito<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  await database.delete(incognitoHolds).where(eq(incognitoHolds.id, id));
}

/** Said, or past saying: the row goes. */
export async function forgetIncognitoWindow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  await database
    .delete(incognitoWindows)
    .where(eq(incognitoWindows.conversationId, conversationId));
}

/** Lapsed windows nobody came back to within their days, which are no longer worth saying. */
export async function dropUntoldWindows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, before: Date) {
  const gone = await database
    .delete(incognitoWindows)
    .where(
      and(
        isNotNull(incognitoWindows.endedAt),
        lt(incognitoWindows.endedAt, before)
      )
    )
    .returning({ id: incognitoWindows.conversationId });
  return gone.length;
}
