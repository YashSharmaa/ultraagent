/**
 * Moments in a person's memory document (decision EQ4): kept, marked done, taken out and read,
 * each change made the way the framework makes its own, so a turn writing the same document at
 * the same moment loses nothing. Their own document takes a new one, or the one waiting for a
 * turn to say which that is, as the look back's other notes do. What a moment is, and what may be
 * kept, is `core/memory/moments.ts`. Every function takes its database handle.
 */
import { eq, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  ageAllowsMoment,
  momentsIn,
  withMoment,
  withMomentsDone,
} from "@core/memory/moments";
import type { Moment, MomentCandidate, MomentKept } from "@core/memory/moments";
import { documentWithout, memoryEntries } from "@core/rights/memory";
import { channelIdentities, memoryDocuments } from "../schema/messaging";
import { waitingKey } from "./memory-documents";
import { sweepMemoryVectors } from "./memory-vectors";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

/** A moment, and the document it is in, since a number is only a number within one. */
export interface KeptMoment extends Moment {
  readonly documentKey: string;
}

async function lockedDocuments<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string) {
  return database
    .select({ key: memoryDocuments.key, content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.workspaceId, workspaceId))
    .for("update");
}

/**
 * One moment kept for someone. Their own document takes it, or with none yet, the one that waits
 * for their next turn. The same moment twice is kept once, and a moved one moves its line.
 */
export async function keepMoment<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly candidate: MomentCandidate;
    /** Their own today, for whether one of the same kind is still to come. */
    readonly today: string;
  }
): Promise<MomentKept> {
  const waiting = waitingKey(input.workspaceId);
  return database.transaction(async (transaction) => {
    const rows = await lockedDocuments(transaction, input.workspaceId);
    const target =
      rows.find(({ key }) => key !== waiting) ??
      rows.find(({ key }) => key === waiting);
    const result = withMoment(target?.content, input.candidate, input.today);
    if (result.outcome !== "kept" && result.outcome !== "moved") {
      return result.outcome;
    }
    if (target) {
      await transaction
        .update(memoryDocuments)
        .set({
          content: result.document,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(memoryDocuments.key, target.key));
      // A moment moved off its old wording takes that wording's search copies (R3BY2).
      await sweepMemoryVectors(transaction, {
        key: target.key,
        content: result.document,
      });
    } else {
      await transaction.insert(memoryDocuments).values({
        key: waiting,
        content: result.document,
        workspaceId: input.workspaceId,
      });
    }
    return result.outcome;
  });
}

/** Every moment someone has, in every document of theirs, past its last day or not. */
export async function momentsOfWorkspace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  workspaceId: string
): Promise<readonly KeptMoment[]> {
  const rows = await database
    .select({ key: memoryDocuments.key, content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.workspaceId, workspaceId));
  return rows.flatMap((row) =>
    momentsIn(memoryEntries(row.content)).map((moment): KeptMoment =>
      Object.assign({}, moment, { documentKey: row.key })
    )
  );
}

/**
 * Some of their moments marked done, in place, so nothing more goes for them. What was marked,
 * which is none where nothing open matched.
 */
export async function markMomentsDone<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly pick: (moment: KeptMoment) => boolean;
  }
): Promise<readonly KeptMoment[]> {
  return database.transaction(async (transaction) => {
    const rows = await lockedDocuments(transaction, input.workspaceId);
    const marked: KeptMoment[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One document at a time, inside one lock. */
    for (const row of rows) {
      const result = withMomentsDone(row.content, (moment) =>
        input.pick({ ...moment, documentKey: row.key })
      );
      if (result.marked.length === 0) continue;
      await transaction
        .update(memoryDocuments)
        .set({
          content: result.document,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(memoryDocuments.key, row.key));
      await sweepMemoryVectors(transaction, {
        key: row.key,
        content: result.document,
      });
      marked.push(
        ...result.marked.map((moment): KeptMoment =>
          Object.assign({}, moment, { documentKey: row.key })
        )
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return marked;
  });
}

/** Some of their moments taken out of their documents whole. How many went. */
export async function dropMoments<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly pick: (moment: KeptMoment) => boolean;
  }
): Promise<number> {
  return database.transaction(async (transaction) => {
    const rows = await lockedDocuments(transaction, input.workspaceId);
    let dropped = 0;
    /* oxlint-disable eslint/no-await-in-loop -- One document at a time, inside one lock. */
    for (const row of rows) {
      const result = documentWithout(row.content, (entry) => {
        const [moment] = momentsIn([entry]);
        return (
          moment !== undefined &&
          input.pick({ ...moment, documentKey: row.key })
        );
      });
      if (result.removed === 0) continue;
      await transaction
        .update(memoryDocuments)
        .set({
          content: result.document,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(memoryDocuments.key, row.key));
      // A moment they had taken out takes its search copies with it (R3BY2).
      await sweepMemoryVectors(transaction, {
        key: row.key,
        content: result.document,
      });
      dropped += result.removed;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return dropped;
  });
}

/**
 * What a moment needs to know about the person behind a turn: their market, where they are, and
 * whether what is known about their age lets one be kept at all. Every way of reaching them has to
 * allow it, so a minor on one channel is a minor here. Undefined for nobody on record.
 */
export async function momentPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly channel?: string | undefined }
) {
  const rows = await database
    .select({
      channel: channelIdentities.channel,
      market: channelIdentities.market,
      ageStatus: channelIdentities.ageStatus,
      ageAskedAgainAt: channelIdentities.ageAskedAgainAt,
      timezone: channelIdentities.timezone,
      timezoneSource: channelIdentities.timezoneSource,
      timezoneUntil: channelIdentities.timezoneUntil,
      phoneE164: channelIdentities.phoneE164,
      country: channelIdentities.country,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, input.userId));
  const own = rows.find(({ channel }) => channel === input.channel) ?? rows[0];
  if (!own) return undefined;
  return {
    market: own.market,
    place: own,
    ageAllows: rows.every((row) =>
      ageAllowsMoment({
        ageStatus: row.ageStatus,
        askedAgain: row.ageAskedAgainAt !== null,
      })
    ),
  };
}
