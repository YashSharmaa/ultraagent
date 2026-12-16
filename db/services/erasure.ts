/**
 * Deletion that deletes. Two halves. One is the framework's own store, which has no idea whose
 * anything is: its runs, their steps and events, and the queue, whose jobs retry for a very
 * long time if the run they name has gone. The other is ours, where a person's rows mostly
 * hang off their account and workspace, and go with them. What a law says must stay moves
 * out first, sealed.
 *
 * Nothing here decides whether someone may be deleted, or says so to them. Both are the
 * caller's: this only reports what went, in counts.
 */
import { usageIdentityRef, usagePersonRef } from "@shared/identity/usage-ref";
import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { heldUntil } from "@core/rights/retention";
import type { RetentionFloor } from "@core/rights/retention";
import {
  deliveredMessages,
  messageSources,
  telemetrySpans,
} from "../schema/audit";
import { user, verification } from "../schema/auth";
import {
  browserImageArtifacts,
  browserSessions,
  browserTraces,
} from "../schema/browser";
import { chats } from "../schema/chats";
import { controlPlaneDecisions } from "../schema/control-plane";
import {
  channelBusinessConnections,
  channelDeclines,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "../schema/messaging";
import { complianceCases } from "../schema/cases";
import { waitlistEntries } from "../schema/waitlist";
import { inviteNames, portalSessions } from "../schema/portal";
import { betaInvites } from "../schema/beta";
import { testerIssuer } from "@core/beta/invite";
import { forgetBetaTester } from "./beta";
import { forgetWaitlistLeads } from "./waitlist-leads";
import { eraseAgentPeersOf } from "./agent-peers";
import { erasePersonalLinksOf } from "./personal-links";
import { lateRowsHeartbeat, noteScheduleRun } from "./schedule-runs";
import { rightsRequests, statutoryHolds } from "../schema/rights";
import { scheduledAgentJobs } from "../schema/schedules";
import { agentSessions } from "../schema/sessions";
import { encryptedSecrets, vaultItems } from "../schema/vault";
import { onBehalfChats } from "../schema/connectors";
import { userProfiles, workspaces } from "../schema/workspaces";
import { workstreams } from "../schema/workstreams";
import { openedOrNot } from "../sealing/columns";
import type { OpenedOrNot } from "../sealing/columns";
import { sealDetail, newSubjectKeys, wrapSubjectKeys } from "./audit/keys";
import type { AuditKeyring } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";
import { eraseSubjectCost } from "./cost";
import { eraseUsage } from "./usage";

function rowsOf<TRow>(row: z.ZodType<TRow>) {
  return z.object({ rows: z.array(row) });
}

const textRow = z.object({ value: z.string() });

function inList(values: readonly string[]) {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  );
}

/** A database with no world in it, as a test's may be, has nothing of the world's to delete. */
async function hasWorld<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const [row] = rowsOf(z.object({ value: z.string().nullable() })).parse(
    await database.execute(
      sql`SELECT to_regclass('workflow.workflow_runs')::text AS value`
    )
  ).rows;
  return row?.value !== null && row?.value !== undefined;
}

async function hasQueue<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const [row] = rowsOf(z.object({ value: z.string().nullable() })).parse(
    await database.execute(
      sql`SELECT to_regclass('graphile_worker._private_jobs')::text AS value`
    )
  ).rows;
  return row?.value !== null && row?.value !== undefined;
}

// The framework's store -----------------------------------------------------------------

/** A run's own id, or the first run of the tree it belongs to. */
const rootOfRun = sql`coalesce(r.attributes->>'$rootRunId', r.id)`;
const doneStatuses = sql`('completed', 'failed', 'cancelled')`;

/** The address a session answers to, in the framework's own format. */
function inboxToken(channel: string, conversationId: string) {
  return `eve:inbox:v1:${channel}:${conversationId}`;
}

/** Which run trees belong to this person: by who started them, and by where they answer. */
export async function runTreesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly conversations: readonly {
      readonly id: string;
      readonly channel: string;
    }[];
  }
) {
  if (!(await hasWorld(database))) return [];
  const owned = await database
    .select({ sessionId: agentSessions.sessionId })
    .from(agentSessions)
    .where(eq(agentSessions.workspaceId, input.workspaceId));
  const tokens = input.conversations.map(({ id, channel }) =>
    inboxToken(channel, id)
  );
  const answering =
    tokens.length === 0
      ? []
      : rowsOf(textRow)
          .parse(
            await database.execute(
              sql`SELECT run_id AS value FROM workflow.workflow_hooks WHERE token IN (${inList(tokens)})`
            )
          )
          .rows.map((row) => row.value);
  const ids = [...owned.map((row) => row.sessionId), ...answering];
  if (ids.length === 0) return [];
  return rowsOf(textRow)
    .parse(
      await database.execute(
        sql`SELECT DISTINCT ${rootOfRun} AS value FROM workflow.workflow_runs r WHERE r.id IN (${inList(ids)})`
      )
    )
    .rows.map((row) => row.value);
}

/**
 * The run trees that answered at these conversations, and no others: a group's, without the
 * person's own direct chat beside it (decision GR5).
 */
export async function runTreesAnswering<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  at: readonly { readonly id: string; readonly channel: string }[]
) {
  if (at.length === 0 || !(await hasWorld(database))) return [];
  const tokens = at.map(({ id, channel }) => inboxToken(channel, id));
  const runs = rowsOf(textRow)
    .parse(
      await database.execute(
        sql`SELECT run_id AS value FROM workflow.workflow_hooks WHERE token IN (${inList(tokens)})`
      )
    )
    .rows.map((row) => row.value);
  if (runs.length === 0) return [];
  return rowsOf(textRow)
    .parse(
      await database.execute(
        sql`SELECT DISTINCT ${rootOfRun} AS value FROM workflow.workflow_runs r WHERE r.id IN (${inList(runs)})`
      )
    )
    .rows.map((row) => row.value);
}

/** The sessions this workspace has ever had, for the files stored under each one's name. */
export async function sessionsOfWorkspace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, workspaceId: string) {
  const rows = await database
    .select({ sessionId: agentSessions.sessionId })
    .from(agentSessions)
    .where(eq(agentSessions.workspaceId, workspaceId));
  return rows.map((row) => row.sessionId);
}

/**
 * Of these run trees, the ones whose first run began at or before `at`: a session that was there
 * then, when a deletion was asked (S2). A root with no run row left began at no time anyone can
 * say, and is kept in, so a deletion is never cut short by a row already gone.
 */
export async function runTreesBegunBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  roots: readonly string[],
  at: Date
) {
  if (roots.length === 0 || !(await hasWorld(database))) return [...roots];
  const later = new Set(
    rowsOf(textRow)
      .parse(
        await database.execute(
          sql`SELECT r.id AS value FROM workflow.workflow_runs r WHERE r.id IN (${inList(roots)}) AND r.created_at > ${at.toISOString()}::timestamptz`
        )
      )
      .rows.map((row) => row.value)
  );
  return roots.filter((root) => !later.has(root));
}

/** Whether anything in these trees could still be doing something. */
export async function runTreesStillOpen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, roots: readonly string[]) {
  if (roots.length === 0 || !(await hasWorld(database))) return 0;
  const [row] = rowsOf(textRow).parse(
    await database.execute(
      sql`SELECT count(*)::text AS value FROM workflow.workflow_runs r WHERE ${rootOfRun} IN (${inList(roots)}) AND r.status::text NOT IN ${doneStatuses}`
    )
  ).rows;
  return Number(row?.value ?? 0);
}

/** Every run in these trees, however a framework release chooses to say a run is a child. */
async function treeOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, roots: readonly string[]) {
  return rowsOf(textRow)
    .parse(
      await database.execute(sql`
      WITH RECURSIVE tree(id) AS (
        SELECT id FROM workflow.workflow_runs WHERE id IN (${inList(roots)})
        UNION
        SELECT r.id FROM workflow.workflow_runs r
        JOIN tree ON r.attributes->>'$rootRunId' = tree.id
          OR r.attributes->>'$parentRunId' = tree.id
          OR r.attributes->>'$eve.root' = tree.id
          OR r.attributes->>'$eve.parent' = tree.id
          OR r.attributes->>'$eve.session' = tree.id
      )
      SELECT id AS value FROM tree
    `)
    )
    .rows.map((row) => row.value);
}

const queuedJobSchema = z.object({
  id: z.coerce.string(),
  payload: z.string(),
  runInput: z.boolean(),
  old: z.boolean(),
});

/** What a queued job says it is about, including what is inside its encoded body. */
function jobText(payload: string) {
  const data = z
    .looseObject({ data: z.string().optional() })
    .safeParse(JSON.parse(payload)).data?.data;
  return `${payload}\n${data ? Buffer.from(data, "base64").toString("utf8") : ""}`;
}

async function queuedJobs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, olderThan: Date) {
  return rowsOf(queuedJobSchema).parse(
    await database.execute(sql`
      SELECT id::text AS id, payload::text AS payload,
             (payload::text LIKE '%"runInput"%') AS "runInput",
             (created_at < ${olderThan.toISOString()}::timestamptz) AS old
      FROM graphile_worker._private_jobs
    `)
  ).rows;
}

async function deleteJobs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, ids: readonly string[]) {
  if (ids.length === 0) return 0;
  const batches = await database.execute(
    sql`DELETE FROM graphile_worker._private_jobs WHERE id IN (${sql.join(
      ids.map((id) => sql`${id}::bigint`),
      sql`, `
    )}) RETURNING id::text AS value`
  );
  return rowsOf(textRow).parse(batches).rows.length;
}

/**
 * These trees, whole: every table of the world with a run in it, and the queue. A job left
 * behind fails with "run not found" and retries up to 73 times, and it can hold what the run
 * was started with. The tables are read from the schema, so one a later world adds is not
 * missed. The caller has already stopped what it can stop, and any step still running finds
 * nothing to write its result to.
 */
export async function deleteRunTrees<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, roots: readonly string[]) {
  if (roots.length === 0 || !(await hasWorld(database))) {
    return { runs: 0, jobs: 0 };
  }
  return database.transaction(async (transaction) => {
    const doomed = await treeOf(transaction, roots);
    if (doomed.length === 0) return { runs: 0, jobs: 0 };
    const tables = rowsOf(textRow)
      .parse(
        await transaction.execute(sql`
        SELECT table_name AS value FROM information_schema.columns
        WHERE table_schema = 'workflow' AND column_name = 'run_id'
          AND table_name <> 'workflow_runs'
          AND table_name IN (SELECT table_name FROM information_schema.tables
                             WHERE table_schema = 'workflow' AND table_type = 'BASE TABLE')
      `)
      )
      .rows.map((row) => row.value);
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (const table of tables) {
      await transaction.execute(
        sql`DELETE FROM ${sql.identifier("workflow")}.${sql.identifier(table)} WHERE run_id IN (${inList(doomed)})`
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const runs = rowsOf(textRow).parse(
      await transaction.execute(
        sql`DELETE FROM workflow.workflow_runs WHERE id IN (${inList(doomed)}) RETURNING id AS value`
      )
    ).rows.length;
    const jobs = (await hasQueue(transaction))
      ? await deleteJobs(
          transaction,
          (await queuedJobs(transaction, new Date(0)))
            .filter((job) =>
              doomed.some((id) => jobText(job.payload).includes(id))
            )
            .map((job) => job.id)
        )
      : 0;
    return { runs, jobs };
  });
}

/**
 * A tree with nothing left running, and quiet since before this. At retention 0 the world has
 * cleared its payloads by now, and what stays is ids, statuses, step names and attributes.
 */
export async function listFinishedRunTrees<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly quietSince: Date; readonly limit: number }
) {
  if (!(await hasWorld(database))) return [];
  return rowsOf(textRow)
    .parse(
      await database.execute(sql`
      SELECT ${rootOfRun} AS value FROM workflow.workflow_runs r
      GROUP BY 1
      HAVING bool_and(r.status::text IN ${doneStatuses})
         AND max(r.updated_at) < ${input.quietSince.toISOString()}::timestamptz
      LIMIT ${input.limit}
    `)
    )
    .rows.map((row) => row.value);
}

const openSessionSchema = z.object({
  root: z.string(),
  conversationId: z.string(),
  userId: z.string(),
  channel: z.string(),
  market: z.string(),
  firstAt: z.coerce.date(),
});

/**
 * Every session open at a conversation, and when its tree began. Compaction does not reduce
 * what the world holds, so that date is how old the oldest words in it can be.
 */
export async function listOpenSessions<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  if (!(await hasWorld(database))) return [];
  return rowsOf(openSessionSchema).parse(
    await database.execute(sql`
      SELECT DISTINCT ${rootOfRun} AS root, c.id::text AS "conversationId",
             c.user_id AS "userId", c.channel, c.market,
             (SELECT min(x.created_at) FROM workflow.workflow_runs x
              WHERE coalesce(x.attributes->>'$rootRunId', x.id) = ${rootOfRun}) AS "firstAt"
      FROM workflow.workflow_hooks h
      JOIN workflow.workflow_runs r ON r.id = h.run_id
      JOIN conversations c ON h.token = 'eve:inbox:v1:' || c.channel || ':' || c.id::text
    `)
  ).rows;
}

/**
 * Trees that outlived anything the schedule allows, whatever they are and whoever they belong
 * to. Past this nobody's words can be allowed to remain, so a tree this old goes even if it
 * says it is running: it is what a change in the framework's own addresses would leave.
 */
export async function listRunTreesOlderThan<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly before: Date; readonly limit: number }
) {
  if (!(await hasWorld(database))) return [];
  return rowsOf(textRow)
    .parse(
      await database.execute(sql`
      SELECT ${rootOfRun} AS value FROM workflow.workflow_runs r
      GROUP BY 1
      HAVING min(r.created_at) < ${input.before.toISOString()}::timestamptz
      LIMIT ${input.limit}
    `)
    )
    .rows.map((row) => row.value);
}

/**
 * Jobs for runs that no longer exist, which would only fail and retry. One that carries what a
 * run starts from can be what creates it, so that kind is left alone unless it is old too.
 */
export async function deleteOrphanJobs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, olderThan: Date) {
  if (!(await hasWorld(database)) || !(await hasQueue(database))) return 0;
  const jobs = (await queuedJobs(database, olderThan)).filter((job) => job.old);
  if (jobs.length === 0) return 0;
  const known = new Set(
    rowsOf(textRow)
      .parse(
        await database.execute(
          sql`SELECT id AS value FROM workflow.workflow_runs`
        )
      )
      .rows.map((row) => row.value)
  );
  const orphans = jobs.filter((job) => {
    const named = jobText(job.payload).match(/wrun_[0-9A-Z]{26}/gu) ?? [];
    return named.length > 0 && !named.some((id) => known.has(id));
  });
  return deleteJobs(
    database,
    orphans.map((job) => job.id)
  );
}

// A law's floor ---------------------------------------------------------------------------

/** A message a floor reaches, as a deletion reads it: when, where and which way, and no words. */
interface FloorMessage {
  readonly id: bigint;
  readonly direction: string;
  readonly channel: string;
  readonly createdAt: Date;
}

/**
 * One message, under its own key, where nothing in the product can read it. Its words as they
 * opened, or, where no key we hold opens them (DAR13), its stored form as it was kept, the sealed
 * value and never words: the floor keeps what there is.
 */
function sealedMessage(input: {
  readonly keyring: AuditKeyring;
  readonly floor: RetentionFloor;
  readonly market: string;
  readonly subjectHash: string | undefined;
  readonly message: Omit<FloorMessage, "id">;
  readonly words: OpenedOrNot<string, string>;
}): typeof statutoryHolds.$inferInsert {
  const { keyring, floor, market, subjectHash, message, words } = input;
  const id = randomUUID();
  const keys = newSubjectKeys();
  return {
    id,
    subjectHash: subjectHash ?? null,
    market,
    class: floor.class,
    obligation: floor.obligation,
    wrappedKey: wrapSubjectKeys(keyring, id, keys),
    ciphertext: sealDetail(
      keys.data,
      id,
      JSON.stringify({
        direction: message.direction,
        channel: message.channel,
        ...(words.opened
          ? { body: words.words }
          : { sealedBody: words.stored, unopened: words.why.keyId }),
        at: message.createdAt.toISOString(),
      })
    ),
    processedAt: message.createdAt,
    heldUntil: new Date(heldUntil(floor, message.createdAt.getTime())),
  };
}

/**
 * What a market's floor still keeps of these messages, each sealed for its hold (`sealedMessage`),
 * their words read now and for these alone (DAR13): a deletion, a retention batch or the end of
 * incognito opens no message a floor does not keep, so one whose words no key we hold opens never
 * stops it, and a held one of those goes into its hold as it was stored. With no floor, or none of
 * them under it, nothing is read and nothing is held.
 */
export async function heldUnderFloor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly messages: readonly FloorMessage[];
    readonly floor: RetentionFloor | undefined;
    readonly keyring: AuditKeyring | undefined;
    readonly market: string;
    readonly subjectHash: string | undefined;
    readonly now: Date;
  }
): Promise<readonly (typeof statutoryHolds.$inferInsert)[]> {
  const { floor } = input;
  const sealing = floor
    ? input.messages.filter(
        (message) =>
          heldUntil(floor, message.createdAt.getTime()) > input.now.getTime()
      )
    : [];
  if (sealing.length === 0 || !floor) return [];
  const { keyring } = input;
  if (!keyring) {
    throw new Error("Nothing can be sealed with no ledger keys here.");
  }
  const bodies = new Map<bigint, OpenedOrNot<string, string>>();
  /* oxlint-disable eslint/no-await-in-loop -- A bounded page of ids at a time, in one transaction. */
  for (let at = 0; at < sealing.length; at += floorPage) {
    const rows = await database
      .select({
        id: conversationMessages.id,
        body: openedOrNot(conversationMessages.body),
      })
      .from(conversationMessages)
      .where(
        inArray(
          conversationMessages.id,
          sealing.slice(at, at + floorPage).map((message) => message.id)
        )
      );
    for (const row of rows) bodies.set(row.id, row.body);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return sealing.flatMap((message) => {
    const words = bodies.get(message.id);
    return words === undefined
      ? []
      : [
          sealedMessage({
            keyring,
            floor,
            market: input.market,
            subjectHash: input.subjectHash,
            message,
            words,
          }),
        ];
  });
}

/** How many messages' words a floor's hold reads at a time. */
const floorPage = 500;

// Ours ------------------------------------------------------------------------------------

export interface ErasedCounts {
  readonly messages: number;
  readonly memory: number;
  readonly profile: number;
  readonly work: number;
  readonly vault: number;
  readonly traces: number;
  readonly spend: number;
  /** Their usage counts: lifetime totals and days, by identity and by person (OV8). */
  readonly usage: number;
  readonly account: number;
  /** Cases an operator had open on them, which has nobody left to be about. */
  readonly cases: number;
  /** Rows that moved under a floor. */
  readonly sealed: number;
  /** When the last thing sealed comes out. */
  readonly sealedUntil: Date | undefined;
}

async function count(rows: Promise<readonly { readonly n: string }[]>) {
  return Number((await rows)[0]?.n ?? 0);
}

const n = sql<string>`count(*)`;

/**
 * What this account is reached by and everything hanging off it, which a deletion needs to know
 * before it starts, and to report on after it has gone.
 */
export async function readErasureScope<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string }
) {
  const accountOwner = `better-auth:${input.userId}`;
  const [threads, identities, images, profiles] = await Promise.all([
    database
      .select({ id: conversations.id, channel: conversations.channel })
      .from(conversations)
      .where(eq(conversations.userId, input.userId)),
    database
      .select({
        channel: channelIdentities.channel,
        externalId: channelIdentities.externalId,
        phone: channelIdentities.phoneE164,
      })
      .from(channelIdentities)
      .where(eq(channelIdentities.userId, input.userId)),
    database
      .select({ path: browserImageArtifacts.storagePathname })
      .from(browserImageArtifacts)
      .where(eq(browserImageArtifacts.createdByUserId, accountOwner)),
    database
      .select({ id: browserSessions.sessionId })
      .from(browserSessions)
      .where(eq(browserSessions.createdByUserId, accountOwner)),
  ]);
  return {
    conversations: threads,
    identities,
    imagePaths: images.map((row) => row.path),
    browserProfiles: profiles.length,
  };
}

/** `link-eve:["<userId>",...`, as `db/services/auth/link.ts` names a Link attempt, for LIKE. */
function linkAttemptsOf(userId: string) {
  const literal = `link-eve:[${JSON.stringify(userId)},`.replaceAll(
    /[\\%_]/gu,
    (character) => `\\${character}`
  );
  return `${literal}%`;
}

function erasable(column: SQL, values: readonly string[]) {
  return values.length === 0
    ? sql`false`
    : sql`${column} IN (${inList(values)})`;
}

/**
 * Everything of ours about one person, in one transaction, so a failure leaves them whole to be
 * tried again. A message the market's floor reaches moves out first, and its seal has its own
 * key. Traces hold no words, and a market whose floor keeps them keeps them: they name a trace
 * and nobody, and the receipt says so. No message's words are read but those a floor keeps
 * (`heldUnderFloor`, DAR13), so one sealed under a key we no longer hold goes with the rest.
 */
export async function eraseSubjectRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly subjectHashes: readonly string[];
    readonly market: string;
    readonly now: Date;
    readonly messageFloor: RetentionFloor | undefined;
    readonly traceFloor: RetentionFloor | undefined;
    readonly keyring: AuditKeyring | undefined;
  }
): Promise<ErasedCounts> {
  const { userId, workspaceId, subjectHashes, market, now } = input;
  return database.transaction(async (transaction) => {
    const threads = await transaction
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.userId, userId));
    const threadIds = threads.map((row) => row.id);
    const messages =
      threadIds.length === 0
        ? []
        : await transaction
            .select({
              id: conversationMessages.id,
              direction: conversationMessages.direction,
              channel: conversationMessages.channel,
              createdAt: conversationMessages.createdAt,
              traceId: conversationMessages.traceId,
              turnKey: conversationMessages.turnKey,
            })
            .from(conversationMessages)
            .where(inArray(conversationMessages.conversationId, threadIds));

    const holds = await heldUnderFloor(transaction, {
      messages,
      floor: input.messageFloor,
      keyring: input.keyring,
      market,
      subjectHash: subjectHashes[0],
      now,
    });
    if (holds.length > 0) {
      await transaction.insert(statutoryHolds).values([...holds]);
    }

    const turnRows =
      threadIds.length === 0
        ? []
        : await transaction
            .select({ turnKey: conversationTurns.turnKey })
            .from(conversationTurns)
            .where(inArray(conversationTurns.conversationId, threadIds));
    const traces = [
      ...new Set(messages.flatMap((row) => (row.traceId ? [row.traceId] : []))),
    ];
    const turnKeys = turnRows.map((row) => row.turnKey);
    let traceRows = 0;
    if (!input.traceFloor && traces.length > 0) {
      traceRows += (
        await transaction
          .delete(telemetrySpans)
          .where(inArray(telemetrySpans.traceId, traces))
          .returning({ id: telemetrySpans.spanId })
      ).length;
      traceRows += (
        await transaction
          .delete(messageSources)
          .where(inArray(messageSources.traceId, traces))
          .returning({ id: messageSources.id })
      ).length;
      traceRows += (
        await transaction
          .delete(controlPlaneDecisions)
          .where(inArray(controlPlaneDecisions.traceId, traces))
          .returning({ id: controlPlaneDecisions.id })
      ).length;
    }
    if (!input.traceFloor && traces.length + turnKeys.length > 0) {
      traceRows += (
        await transaction
          .delete(deliveredMessages)
          .where(
            sql`${erasable(sql`${deliveredMessages.traceId}`, traces)} OR ${erasable(sql`${deliveredMessages.turnKey}`, turnKeys)}`
          )
          .returning({ id: deliveredMessages.id })
      ).length;
    }

    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    let spend = 0;
    let cases = 0;
    // The person's own ref, so every channel they linked goes, and their cost's share moves to the
    // `erased` row instead of leaving the day's totals (OV4, OV8).
    const refs = usageRefsOf(userId, subjectHashes);
    const personRef = refs?.personRef;
    const usage = refs ? await eraseUsage(transaction, refs) : 0;
    for (const subject of subjectHashes) {
      spend += await eraseSubjectCost(transaction, subject, { personRef, now });
      // Off every beta invite and allowlist, so coming back takes a new invite (decision LB2).
      await forgetBetaTester(transaction, { subject, now: now.getTime() });
      cases += (
        await transaction
          .delete(complianceCases)
          .where(eq(complianceCases.subjectHash, subject))
          .returning({ id: complianceCases.id })
      ).length;
      await transaction
        .delete(channelOnboarding)
        .where(eq(channelOnboarding.handleHash, subject));
      await transaction
        .delete(channelDeclines)
        .where(eq(channelDeclines.handleHash, subject));
      await transaction
        .delete(channelBusinessConnections)
        .where(eq(channelBusinessConnections.ownerHash, subject));
      await transaction
        .delete(onBehalfChats)
        .where(eq(onBehalfChats.ownerHash, subject));
      await transaction
        .delete(waitlistEntries)
        .where(eq(waitlistEntries.numberHash, subject));
      // A sign-up page's visit their chat claimed or proved, with the name they typed (FI1). It
      // goes within a day by itself too, so it is taken under its own savepoint, and its failing
      // can stop nothing else in a deletion.
      await transaction
        .transaction((visits) =>
          visits
            .delete(portalSessions)
            .where(
              or(
                eq(portalSessions.boundSubject, subject),
                eq(portalSessions.claimedSubject, subject)
              )
            )
        )
        .catch(() => undefined);
      // The first name their invites showed: the invites stay, as the cap's record, nameless.
      await transaction
        .transaction((names) =>
          names.delete(inviteNames).where(
            inArray(
              inviteNames.inviteId,
              names
                .select({ id: betaInvites.id })
                .from(betaInvites)
                .where(
                  inArray(betaInvites.issuedBy, [
                    testerIssuer(subject),
                    `founder:${subject.slice(0, 16)}`,
                  ])
                )
            )
          )
        )
        .catch(() => undefined);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // A name and an email left on the landing site's waitlist under an email this account knows them
    // by, found by the list's own keyed hash (JWL9). One left under another address cannot be linked.
    const [knownProfiles, knownSignIns] = await Promise.all([
      transaction
        .select({ email: userProfiles.email })
        .from(userProfiles)
        .where(eq(userProfiles.workspaceId, workspaceId)),
      transaction
        .select({ email: user.email })
        .from(user)
        .where(eq(user.id, userId)),
    ]);
    await forgetWaitlistLeads(transaction, [
      ...knownProfiles.map((row) => row.email),
      ...knownSignIns.map((row) => row.email),
    ]);

    const inWorkspace = eq(memoryDocuments.workspaceId, workspaceId);
    const [memory, profile, work, jobs, vault, secrets, threadsOfChat] =
      await Promise.all([
        count(
          transaction.select({ n }).from(memoryDocuments).where(inWorkspace)
        ),
        count(
          transaction
            .select({ n })
            .from(userProfiles)
            .where(eq(userProfiles.workspaceId, workspaceId))
        ),
        count(
          transaction
            .select({ n })
            .from(workstreams)
            .where(eq(workstreams.workspaceId, workspaceId))
        ),
        count(
          transaction
            .select({ n })
            .from(scheduledAgentJobs)
            .where(eq(scheduledAgentJobs.workspaceId, workspaceId))
        ),
        count(
          transaction
            .select({ n })
            .from(vaultItems)
            .where(eq(vaultItems.workspaceId, workspaceId))
        ),
        count(
          transaction
            .select({ n })
            .from(encryptedSecrets)
            .where(eq(encryptedSecrets.workspaceId, workspaceId))
        ),
        count(
          transaction
            .select({ n })
            .from(chats)
            .where(eq(chats.workspaceId, workspaceId))
        ),
      ]);
    const browserWork = await count(
      transaction
        .select({ n })
        .from(browserTraces)
        .where(eq(browserTraces.workspaceId, workspaceId))
    );

    const [account] = await transaction
      .select({ phone: user.phoneNumber })
      .from(user)
      .where(eq(user.id, userId));
    if (account?.phone) {
      // Where a number was signed in with, its codes go too.
      await transaction
        .delete(verification)
        .where(eq(verification.identifier, account.phone));
    }
    // A Link sign-in they started names them and where it was going (finding 317).
    await transaction
      .delete(verification)
      .where(like(verification.identifier, linkAttemptsOf(userId)));
    // Every app connected to our MCP server for them, its tokens, its sign-ins and its errands'
    // rows (`services/oauth-grants.ts`, AGB-p3-2): each row names them in its value.
    await transaction
      .delete(verification)
      .where(
        and(
          like(verification.identifier, "mcp-oauth:%"),
          sql`${verification.value}::jsonb ->> 'userId' = ${userId}`
        )
      );
    // Their A2A handle, the requests other agents sent them and the keys pinned for agents they
    // messaged (`services/agent-peers.ts`, AGB-p4-p5-1): each row names them in its value.
    await eraseAgentPeersOf(transaction, userId);
    // Their link to connect and their invite link (`services/personal-links.ts`, WD5, WD6): each
    // row names them in its value.
    await erasePersonalLinksOf(transaction, userId);
    // Anything else they had asked for ends here, along with what could reach them about it. An
    // export link goes with their account, so nothing would come round to close one afterwards,
    // and a request left open held their id in clear for good. The deletion itself is the
    // caller's to close, with its receipt.
    await transaction
      .update(rightsRequests)
      .set({
        status: "closed",
        outcome: "erased",
        closedAt: now,
        providerConversationId: null,
        deliveryHint: null,
        leaseUntil: null,
        retryAt: null,
      })
      .where(
        and(
          eq(rightsRequests.userId, userId),
          ne(rightsRequests.status, "closed"),
          ne(rightsRequests.kind, "erase")
        )
      );
    // A closed request about someone gone says what was asked, and no longer who asked it.
    await transaction
      .update(rightsRequests)
      .set({
        subjectHash: null,
        userId: null,
        workspaceId: null,
        providerConversationId: null,
        deliveryHint: null,
      })
      .where(
        and(
          eq(rightsRequests.userId, userId),
          eq(rightsRequests.status, "closed"),
          ne(rightsRequests.kind, "erase")
        )
      );
    // Their workspace holds everything they saved, and their account every way of reaching them.
    await transaction.delete(workspaces).where(eq(workspaces.id, workspaceId));
    const accounts = await transaction
      .delete(user)
      .where(eq(user.id, userId))
      .returning({ id: user.id });

    return {
      messages: messages.length,
      memory,
      profile,
      work: work + jobs + browserWork + threadsOfChat,
      vault: vault + secrets,
      traces: traceRows,
      spend,
      usage,
      account: accounts.length,
      cases,
      sealed: holds.length,
      sealedUntil:
        holds.length > 0
          ? new Date(Math.max(...holds.map((hold) => hold.heldUntil.getTime())))
          : undefined,
    };
  });
}

/**
 * The usage refs a deletion takes, by person and by identity. Where no subject key is set none can
 * be made, and none was made when the counts were written either, so there is nothing to take.
 */
function usageRefsOf(
  userId: string | undefined,
  subjectHashes: readonly string[]
) {
  try {
    return {
      personRef: userId === undefined ? undefined : usagePersonRef(userId),
      identityRefs: subjectHashes.map((subject) => usageIdentityRef(subject)),
    };
  } catch {
    return undefined;
  }
}

/**
 * What an erasure's second pass needs about whom it took, kept on its own request before its
 * rows go (finding 132): every subject hash it took, and the usage person ref. The pass reads
 * these, so a late row on any chat of theirs, or one keyed by the person alone, goes too.
 */
export async function noteLateRowSubjects<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly requestId: string;
    readonly userId: string;
    readonly subjectHashes: readonly string[];
  }
) {
  await database
    .update(rightsRequests)
    .set({
      lateSubjects: [...input.subjectHashes],
      latePersonRef:
        usageRefsOf(input.userId, input.subjectHashes)?.personRef ?? null,
    })
    .where(eq(rightsRequests.id, input.requestId));
}

/**
 * The second pass (D13). A cost or usage row a replica still held in its buffer can land after a
 * deletion's transaction, so the deletes of usage and cost run again for every deletion closed at
 * least ten minutes ago, until one pass has run after its seventy-minute mark: a scheduler that
 * was down for hours still gives each its pass (finding 131). Within the replay window only, since
 * after it the request keeps no hash. Every hash the deletion took, and its person ref, are taken
 * (finding 132). Returns the rows it found.
 *
 * A pass reaches the deletion's own seventy minutes and no further (A2S2): the rows whose work
 * was by that mark, which is everything a pass on time could have found. Someone who deleted
 * everything and came back keeps what they did after it, however late a pass runs, and so does
 * a deletion closed before these passes were counted, which looks never passed on its first run.
 * Inside those seventy minutes too, the cost of a turn or a job they began after the deletion stays
 * theirs, proved by the message or the job that began it, and their spend windows count it again
 * (SXS4-3): a reset twenty-five minutes before an acceptance run had taken every chat turn of the run
 * from the ledger. Their usage days within the reach still go, as a day cannot be split by turn.
 */
export async function eraseLateRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, input: { readonly now: Date }) {
  const minuteMs = 60_000;
  const replayWindowMs = 30 * 24 * 60 * minuteMs;
  const closed = await database
    .select({
      id: rightsRequests.id,
      closedAt: rightsRequests.closedAt,
      subjectHash: rightsRequests.subjectHash,
      lateSubjects: rightsRequests.lateSubjects,
      latePersonRef: rightsRequests.latePersonRef,
    })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "closed"),
        or(
          isNotNull(rightsRequests.subjectHash),
          isNotNull(rightsRequests.lateSubjects)
        ),
        lte(
          rightsRequests.closedAt,
          new Date(input.now.getTime() - 10 * minuteMs)
        ),
        gte(
          rightsRequests.closedAt,
          new Date(input.now.getTime() - replayWindowMs)
        ),
        or(
          isNull(rightsRequests.lateRowsAt),
          sql`${rightsRequests.lateRowsAt} < ${rightsRequests.closedAt} + interval '70 minutes'`
        )
      )
    );
  let found = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A handful of deletions an hour, one at a time. */
  for (const row of closed) {
    const subjects = [
      ...new Set([
        ...(row.subjectHash ? [row.subjectHash] : []),
        ...(row.lateSubjects ?? []),
      ]),
    ];
    const personRef = row.latePersonRef ?? undefined;
    // Selected by its closing time, so it has one; with none there is no mark to stop at.
    if (row.closedAt === null) continue;
    const { closedAt } = row;
    const until = new Date(closedAt.getTime() + 70 * minuteMs);
    found += await database.transaction(async (transaction) => {
      const refs = usageRefsOf(undefined, subjects);
      const usage = refs
        ? await eraseUsage(transaction, { ...refs, personRef, until })
        : 0;
      let cost = 0;
      for (const subject of subjects) {
        cost += await eraseSubjectCost(transaction, subject, {
          personRef,
          now: input.now,
          until,
          // What they began since they came back stays theirs (SXS4-3).
          cameBackAfter: closedAt,
        });
      }
      await transaction
        .update(rightsRequests)
        .set({ lateRowsAt: input.now })
        .where(eq(rightsRequests.id, row.id));
      return usage + cost;
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // So `pnpm ctl doctor --production` can tell this pass still runs, whether the schedule or the
  // route a host with no schedule runner calls (cold audit 29, A2V14).
  await noteScheduleRun(database, lateRowsHeartbeat, input.now);
  return found;
}

/**
 * What could outlive the deletion, under any hash of theirs, for its receipt: their cost rows are
 * gone, so none of these.
 */
export async function latestLedgerEnd<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHashes: readonly string[]) {
  if (subjectHashes.length === 0) return undefined;
  const rows = rowsOf(z.object({ value: z.string().nullable() })).parse(
    await database.execute(sql`
      SELECT max(e.expires_at)::text AS value FROM audit_events e
      JOIN audit_subjects s ON s.subject_id::text = e.subject_ref
      WHERE s.subject_hash IN (${inList(subjectHashes)})
    `)
  ).rows;
  const value = rows[0]?.value;
  return value ? new Date(value) : undefined;
}

/**
 * Which kinds of ledger row this person has, under any hash of theirs, which is what sets the
 * latest floor.
 */
export async function ledgerTypesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHashes: readonly string[]) {
  if (subjectHashes.length === 0) return [];
  return rowsOf(textRow)
    .parse(
      await database.execute(sql`
      SELECT DISTINCT e.type AS value FROM audit_events e
      JOIN audit_subjects s ON s.subject_id::text = e.subject_ref
      WHERE s.subject_hash IN (${inList(subjectHashes)})
    `)
    )
    .rows.map((row) => row.value);
}

/**
 * Which adapters have handled something of theirs, as the record shows it: every billed call
 * made for them, every ledger row that names one, and every span of a turn of theirs. Read
 * before anything goes, because a deletion takes the cost rows and the spans with it. A receipt
 * names these and nobody else (decision Y2).
 */
export async function adaptersThatServed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly subjectHashes: readonly string[] }
) {
  if (input.subjectHashes.length === 0) return [];
  const subjects = inList(input.subjectHashes);
  return rowsOf(textRow)
    .parse(
      await database.execute(sql`
      SELECT DISTINCT adapter AS value FROM cost_ledger
      WHERE subject_ref IN (${subjects})
      UNION
      SELECT DISTINCT e.adapter AS value FROM audit_events e
      JOIN audit_subjects s ON s.subject_id::text = e.subject_ref
      WHERE s.subject_hash IN (${subjects}) AND e.adapter IS NOT NULL
      UNION
      SELECT DISTINCT sp.attributes->>'adapter' AS value FROM telemetry_spans sp
      WHERE sp.attributes ? 'adapter' AND sp.trace_id IN (
        SELECT m.trace_id FROM conversation_messages m
        JOIN conversations c ON c.id = m.conversation_id
        WHERE c.user_id = ${input.userId} AND m.trace_id IS NOT NULL
      )
    `)
    )
    .rows.map((row) => row.value);
}
