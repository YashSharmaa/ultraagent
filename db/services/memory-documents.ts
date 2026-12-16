import { and, asc, desc, eq, gt, isNotNull, or, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { takeInDocument, withNotes } from "@core/memory/edits";
import type { NewNote } from "@core/memory/edits";
import { personZone } from "@core/turn/timezone/person";
import { sweepMemoryVectors } from "./memory-vectors";
import {
  channelIdentities,
  conversations,
  memoryDocuments,
} from "../schema/messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

export async function readMemoryDocument<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, key: string) {
  const [row] = await database
    .select({
      content: memoryDocuments.content,
      version: memoryDocuments.version,
    })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, key))
    .limit(1);
  return row;
}

/** Everything remembered for a workspace, for a check that has to see it all at once. */
export async function memoryOfWorkspace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string) {
  const rows = await database
    .select({ content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.workspaceId, workspaceId));
  return rows.map((row) => row.content);
}

/**
 * Replace a document only if it is still the version the caller read. Undefined
 * means someone else wrote first, and null as the expected version means it must
 * not exist yet.
 */
export async function writeMemoryDocument<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly key: string;
    readonly content: string;
    /** Whose it is, so a deletion can find it. A write that knows says so on an older row too. */
    readonly workspaceId?: string | undefined;
    readonly expectedVersion: number | null;
  }
) {
  if (input.expectedVersion === null) {
    const [created] = await database
      .insert(memoryDocuments)
      .values({
        key: input.key,
        content: input.content,
        workspaceId: input.workspaceId,
      })
      .onConflictDoNothing({ target: memoryDocuments.key })
      .returning({ version: memoryDocuments.version });
    return created?.version;
  }
  const expectedVersion = input.expectedVersion;
  return database.transaction(async (transaction) => {
    const [updated] = await transaction
      .update(memoryDocuments)
      .set({
        content: input.content,
        workspaceId: input.workspaceId,
        version: sql`${memoryDocuments.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(memoryDocuments.key, input.key),
          eq(memoryDocuments.version, expectedVersion)
        )
      )
      .returning({ version: memoryDocuments.version });
    // A wording that left the document takes its search copies in the same write (R3BY2).
    if (updated) {
      await sweepMemoryVectors(transaction, {
        key: input.key,
        content: input.content,
      });
    }
    return updated?.version;
  });
}

/**
 * Where lines go for someone who has no document we can name yet. A document's key comes from the
 * framework, on a turn, and something said at the door can come first. It is theirs like any
 * other row, so a deletion, an export and the idle purge find it the same way, and the first
 * turn takes it in.
 */
export function waitingKey(workspaceId: string) {
  return `waiting:${workspaceId}`;
}

async function documentsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string) {
  return database
    .select({
      key: memoryDocuments.key,
      content: memoryDocuments.content,
    })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.workspaceId, workspaceId))
    .for("update");
}

/**
 * New lines for someone, from outside a turn: an answer at the door, or what a look back over
 * the conversation found. They go straight into their document where one exists.
 */
export async function addMemoryNotes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly notes: readonly NewNote[];
  }
) {
  if (input.notes.length === 0) return;
  const waiting = waitingKey(input.workspaceId);
  await database.transaction(async (transaction) => {
    const rows = await documentsOf(transaction, input.workspaceId);
    const target =
      rows.find(({ key }) => key !== waiting) ??
      rows.find(({ key }) => key === waiting);
    const content = withNotes(target?.content, input.notes);
    if (target) {
      await transaction
        .update(memoryDocuments)
        .set({
          content,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(memoryDocuments.key, target.key));
      return;
    }
    await transaction.insert(memoryDocuments).values({
      key: waiting,
      content,
      workspaceId: input.workspaceId,
    });
  });
}

/**
 * What was waiting for this person's document, now a turn has said which that is. Either it
 * becomes their document, or it is taken into the one they have. One indexed read when there
 * is nothing, which is nearly always.
 */
export async function takeInWaitingNotes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly workspaceId: string; readonly key: string }
) {
  const waiting = waitingKey(input.workspaceId);
  const [any] = await database
    .select({ key: memoryDocuments.key })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, waiting))
    .limit(1);
  if (!any) return;
  await database.transaction(async (transaction) => {
    const rows = await documentsOf(transaction, input.workspaceId);
    const notes = rows.find(({ key }) => key === waiting);
    if (!notes) return;
    const own = rows.find(({ key }) => key === input.key);
    if (!own) {
      await transaction
        .update(memoryDocuments)
        .set({ key: input.key, updatedAt: sql`now()` })
        .where(eq(memoryDocuments.key, waiting));
      return;
    }
    await transaction
      .update(memoryDocuments)
      .set({
        content: takeInDocument(own.content, notes.content),
        version: sql`${memoryDocuments.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(memoryDocuments.key, input.key));
    await transaction
      .delete(memoryDocuments)
      .where(eq(memoryDocuments.key, waiting));
  });
}

/** Documents that changed since the last tidy, or that have grown. One page of them at a time. */
export async function documentsToTidy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly changedSince: Date;
    readonly largerThan: number;
    readonly afterKey: string;
    readonly limit: number;
  }
) {
  return database
    .select({
      key: memoryDocuments.key,
      content: memoryDocuments.content,
      version: memoryDocuments.version,
      workspaceId: memoryDocuments.workspaceId,
    })
    .from(memoryDocuments)
    .where(
      and(
        gt(memoryDocuments.key, input.afterKey),
        isNotNull(memoryDocuments.workspaceId),
        or(
          gt(memoryDocuments.updatedAt, input.changedSince),
          sql`length(${memoryDocuments.content}) > ${input.largerThan}`
        )
      )
    )
    .orderBy(asc(memoryDocuments.key))
    .limit(input.limit);
}

const zoneFacts = {
  timezone: channelIdentities.timezone,
  timezoneSource: channelIdentities.timezoneSource,
  timezoneUntil: channelIdentities.timezoneUntil,
  phoneE164: channelIdentities.phoneE164,
  country: channelIdentities.country,
};

/** A stated zone over an assumed one, across every channel they have. Undefined is unknown. */
function zoneOf(
  rows: readonly Parameters<typeof personZone>[0][],
  now: number
): string | undefined {
  const known = rows.map((row) => personZone(row, now));
  return (
    known.find((zone) => zone.basis === "stated")?.zone ??
    known.find((zone) => zone.basis === "assumed")?.zone
  );
}

/**
 * Where someone is, for the day their dated lines are read on (MEM-LOCAL-DAY): what they or their
 * channel said, then what their number suggests, as `personZone` reads it everywhere else. Undefined
 * where nothing says, which `memoryToday` reads as anywhere on Earth, and never as UTC.
 */
export async function zoneOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, now: number) {
  const rows = await database
    .select(zoneFacts)
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId));
  return zoneOf(rows, now);
}

/** The same, for whoever owns a workspace, which is all a memory document knows of its person. */
export async function zoneOfWorkspace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string, now: number) {
  const rows = await database
    .select(zoneFacts)
    .from(channelIdentities)
    .where(
      sql`'better-auth:' || ${channelIdentities.userId} IN (SELECT user_id FROM workspace_memberships WHERE workspace_id = ${workspaceId})`
    );
  return zoneOf(rows, now);
}

/** Whose a document is, for what a night's tidy has to know: where they are, and how to read them. */
export async function ownerOfMemory<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string) {
  const [row] = await database
    .select({
      userId: conversations.userId,
      market: conversations.market,
      channel: conversations.channel,
      externalId: channelIdentities.externalId,
    })
    .from(conversations)
    .innerJoin(
      channelIdentities,
      and(
        eq(channelIdentities.userId, conversations.userId),
        eq(channelIdentities.channel, conversations.channel)
      )
    )
    .where(
      sql`'better-auth:' || ${conversations.userId} IN (SELECT user_id FROM workspace_memberships WHERE workspace_id = ${workspaceId})`
    )
    .orderBy(desc(conversations.createdAt))
    .limit(1);
  return row;
}
