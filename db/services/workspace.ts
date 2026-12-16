/**
 * The rows a person's workspace is read from (decisions HX160 to HX169). There is no table of its
 * own: a workspace is the files and copies we already hold for one person, across every channel of
 * theirs, read from the rows that already say whose each one is.
 *
 * - their direct conversations in a market, never a group's: a room's files are not theirs alone;
 * - the project their code jobs share, the oldest of those conversations' projects;
 * - the files made for them, and keeping one longer when it is used again;
 * - the code jobs that worked in their project, for its folders;
 * - the machines of jobs still open, for the watch on long jobs, and each job's latest own copy.
 *
 * Read only for one person the caller already holds, except the watch, which reads ids and times.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import { plainWordsOf } from "@core/control-plane/registry/pieces";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { openTaskStatuses } from "@core/orchestration/task";
import {
  computeJobs,
  computeMachines,
  computeProjects,
  computeSnapshots,
} from "../schema/compute-projects";
import { madeFiles } from "../schema/files";
import { groupChats } from "../schema/groups";
import { conversations } from "../schema/messaging";
import { backgroundTasks } from "../schema/tasks";
import type { MessagingDatabase } from "./messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

const codeKind = "code";

/** A conversation's group, if it is one: the same join `groupOfConversation` reads. */
const groupJoin = and(
  eq(groupChats.channel, conversations.channel),
  eq(groupChats.providerConversationId, conversations.providerConversationId)
);

/** Every direct conversation of a person in a market, oldest first. A group's is never one. */
export async function directConversationsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly market: string }
) {
  return database
    .select({
      id: conversations.id,
      channel: conversations.channel,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .leftJoin(groupChats, groupJoin)
    .where(
      and(
        eq(conversations.userId, input.userId),
        eq(conversations.market, input.market),
        isNull(groupChats.id)
      )
    )
    .orderBy(asc(conversations.createdAt), asc(conversations.id));
}

/** Whose a conversation is, and whether it is a group's. Undefined when there is no such row. */
export async function personOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      userId: conversations.userId,
      market: conversations.market,
      group: groupChats.id,
    })
    .from(conversations)
    .leftJoin(groupChats, groupJoin)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row === undefined
    ? undefined
    : { userId: row.userId, market: row.market, inGroup: row.group !== null };
}

/**
 * The project a person's code jobs share in a market (HX162): the oldest project of their direct
 * conversations, so every channel of theirs works in the same one. Undefined before their first.
 */
export async function homeProjectOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly market: string }
) {
  const [row] = await database
    .select({
      projectId: computeProjects.id,
      conversationId: computeProjects.conversationId,
      createdAt: computeProjects.createdAt,
      lastUsedAt: computeProjects.lastUsedAt,
    })
    .from(computeProjects)
    .innerJoin(
      conversations,
      eq(conversations.id, computeProjects.conversationId)
    )
    .leftJoin(groupChats, groupJoin)
    .where(
      and(
        eq(conversations.userId, input.userId),
        eq(computeProjects.market, input.market),
        isNull(groupChats.id),
        isNull(computeProjects.quarantinedAt),
        isNotNull(computeProjects.sealedIdentity)
      )
    )
    .orderBy(asc(computeProjects.createdAt), asc(computeProjects.id))
    .limit(1);
  return row;
}

/** Every project of these conversations, with its newest copy's size, for a listing. */
export async function projectsOfConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  return database
    .select({
      id: computeProjects.id,
      conversationId: computeProjects.conversationId,
      createdAt: computeProjects.createdAt,
      lastUsedAt: computeProjects.lastUsedAt,
      headBytes: computeSnapshots.bytes,
      quarantined: sql<boolean>`${computeProjects.quarantinedAt} IS NOT NULL`,
    })
    .from(computeProjects)
    .leftJoin(
      computeSnapshots,
      eq(computeSnapshots.id, computeProjects.headSnapshotId)
    )
    .where(
      and(
        inArray(computeProjects.conversationId, [...conversationIds]),
        isNotNull(computeProjects.sealedIdentity)
      )
    );
}

/** The code jobs that worked in these projects, newest first: each one's folder in `projects/`. */
export async function codeJobsOfProjects<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly projectIds: readonly string[]; readonly limit: number }
) {
  if (input.projectIds.length === 0) return [];
  return database
    .select({
      taskId: computeJobs.taskId,
      projectId: computeJobs.projectId,
      conversationId: computeJobs.conversationId,
      label: backgroundTasks.label,
      status: backgroundTasks.status,
      startedAt: computeJobs.startedAt,
      endedAt: computeJobs.endedAt,
    })
    .from(computeJobs)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, computeJobs.taskId))
    .where(inArray(computeJobs.projectId, [...input.projectIds]))
    .orderBy(desc(computeJobs.startedAt))
    .limit(input.limit);
}

/** Files made for these conversations that are still kept and still theirs, newest first. */
export async function madeFilesOfConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly conversationIds: readonly string[];
    readonly now: Date;
  }
) {
  if (input.conversationIds.length === 0) return [];
  return database
    .select({
      id: madeFiles.id,
      conversationId: madeFiles.conversationId,
      taskId: madeFiles.taskId,
      kind: madeFiles.kind,
      format: madeFiles.format,
      title: madeFiles.title,
      name: madeFiles.name,
      mediaType: madeFiles.mediaType,
      bytes: madeFiles.bytes,
      blobKey: madeFiles.blobKey,
      createdAt: madeFiles.createdAt,
      expiresAt: madeFiles.expiresAt,
      // Someone else sent it (A3): never one of theirs, so never mounted or restored as theirs.
      receivedFromUserId: madeFiles.receivedFromUserId,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.userId, input.userId),
        inArray(madeFiles.conversationId, [...input.conversationIds]),
        gt(madeFiles.expiresAt, input.now),
        // What they asked to forget is never handed back again, even under a hold (XA9).
        isNull(madeFiles.forgottenAt),
        // A hosted page is read where it lives, never brought into a machine.
        ne(madeFiles.kind, "page"),
        // A copy of what another person sent them is theirs to read, never to work on (A3).
        isNull(madeFiles.receivedFromUserId)
      )
    )
    .orderBy(asc(madeFiles.createdAt), asc(madeFiles.id));
}

/**
 * A made file used again is kept 7 days from now (HX161): never shortened, never one they asked to
 * forget, and only theirs. Says whether it moved.
 */
export async function keepMadeFileUntil<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly userId: string;
    readonly until: Date;
    readonly now: Date;
  }
) {
  const moved = await database
    .update(madeFiles)
    .set({
      expiresAt: sql`GREATEST(${madeFiles.expiresAt}, ${input.until.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.userId, input.userId),
        isNull(madeFiles.forgottenAt),
        gt(madeFiles.expiresAt, input.now)
      )
    )
    .returning({ id: madeFiles.id });
  return moved.length > 0;
}

/**
 * Made files used in the last days whose bytes were written long enough ago that the bucket's own
 * rule, which counts from creation, would take them first: each is written onto itself (SR8).
 */
export async function madeFilesToRefresh<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly writtenBefore: Date;
    readonly keptPast: Date;
    readonly limit: number;
  }
) {
  return database
    .select({
      id: madeFiles.id,
      market: madeFiles.market,
      blobKey: madeFiles.blobKey,
      bytes: madeFiles.bytes,
      mediaType: madeFiles.mediaType,
    })
    .from(madeFiles)
    .where(
      and(
        isNull(madeFiles.forgottenAt),
        gt(madeFiles.expiresAt, input.keptPast),
        sql`${madeFiles.createdAt} < ${input.writtenBefore.toISOString()}::timestamptz`
      )
    )
    .orderBy(asc(madeFiles.expiresAt))
    .limit(input.limit);
}

/**
 * Machines the app holds for code jobs still open, for the watch on long jobs: names, ids and
 * times only, with each job's project and its latest own copy.
 */
export async function machinesOfOpenCodeJobs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly limit: number }) {
  const rows = await database
    .select({
      name: computeMachines.name,
      market: computeMachines.market,
      taskId: backgroundTasks.id,
      rootId: backgroundTasks.rootId,
      userId: backgroundTasks.userId,
      conversationId: backgroundTasks.conversationId,
      status: backgroundTasks.status,
      changes: backgroundTasks.changes,
      projectId: computeJobs.projectId,
      baseSnapshotId: computeJobs.baseSnapshotId,
      resultSnapshotId: computeJobs.resultSnapshotId,
      claimedAt: computeMachines.claimedAt,
    })
    .from(computeMachines)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, computeMachines.taskId))
    .leftJoin(computeJobs, eq(computeJobs.taskId, backgroundTasks.id))
    .where(
      and(
        eq(computeMachines.state, "claimed"),
        eq(backgroundTasks.kind, codeKind),
        inArray(backgroundTasks.status, [...openTaskStatuses])
      )
    )
    .orderBy(asc(computeMachines.claimedAt))
    .limit(input.limit);
  // Each change as its words, which the watch hands the job's own machine as plain text: the row
  // keeps them by their pieces since registry batch 7b (PRG238).
  return rows.map(({ changes, ...row }) =>
    Object.assign(row, { changes: plainWordsOf(changes) })
  );
}

/** A project's keyed name and public key, for a save offered on a job's behalf. */
export async function projectFacts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, projectId: string) {
  const [row] = await database
    .select({
      id: computeProjects.id,
      ref: computeProjects.ref,
      recipient: computeProjects.recipient,
      quarantined: sql<boolean>`${computeProjects.quarantinedAt} IS NOT NULL`,
    })
    .from(computeProjects)
    .where(
      and(
        eq(computeProjects.id, projectId),
        isNotNull(computeProjects.sealedIdentity)
      )
    )
    .limit(1);
  return row;
}

/** A sealed copy's generation and when it was made, for a job's latest own copy. */
export async function snapshotFacts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, snapshotId: string) {
  const [row] = await database
    .select({
      id: computeSnapshots.id,
      generation: computeSnapshots.generation,
      createdAt: computeSnapshots.createdAt,
      branch: computeSnapshots.branch,
    })
    .from(computeSnapshots)
    .where(eq(computeSnapshots.id, snapshotId))
    .limit(1);
  return row;
}

/** A job's own latest copy, as its row says: what it saved last, else what it started from. */
export async function latestOwnCopyOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskId: string) {
  const [row] = await database
    .select({
      projectId: computeJobs.projectId,
      resultSnapshotId: computeJobs.resultSnapshotId,
      baseSnapshotId: computeJobs.baseSnapshotId,
    })
    .from(computeJobs)
    .where(eq(computeJobs.taskId, taskId))
    .limit(1);
  return row;
}

/**
 * A copy saved while the job still runs (HX165): it is what a machine of this job starts from if
 * this one is lost (`startJob`), and the job is not ended by it.
 */
export async function noteJobCheckpoint<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly taskId: string; readonly snapshotId: string }
) {
  await database
    .update(computeJobs)
    .set({ resultSnapshotId: input.snapshotId })
    .where(eq(computeJobs.taskId, input.taskId));
}
