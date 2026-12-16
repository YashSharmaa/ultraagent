/**
 * The rows in `schema/compute-projects.ts`: a conversation's project and its sealed copies, the
 * compare-and-swap that decides which copy is the project's (HX24, HX62), the jobs and the one each
 * continues (HX63), the machines the app claimed (HX22), and the reaper's lease (HX64).
 *
 * A project's private key is made here, sealed at once under the deployment's
 * `SECRET_ENCRYPTION_KEY` with the project's ref bound to it, and opened only for one restore. A
 * runner is only ever given the public key. Shredding the sealed key is the end of every copy.
 */
import {
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { ageIdentityOf, ageRecipientOf } from "@core/compute/age-keys";
import { openTaskStatuses } from "@core/orchestration/task";
import { env } from "@shared/environment";
import {
  computeJobFiles,
  computeJobs,
  computeMachines,
  computeProjects,
  computeReaperLeases,
  computeSnapshots,
} from "../schema/compute-projects";
import type { JobFileWay, MachineEndReason } from "../schema/compute-projects";
import { backgroundTasks } from "../schema/tasks";
import { getInstallationSecrets } from "./installation-secrets";
import type { MessagingDatabase } from "./messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

const rawKeyBytes = 32;

/** A new key pair for a project, as age writes keys: the recipient for runners, the identity for us. */
function newProjectKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const secret = privateKey.export({ format: "der", type: "pkcs8" });
  const raw = publicKey.export({ format: "der", type: "spki" });
  return {
    recipient: ageRecipientOf(
      Uint8Array.from(raw.subarray(raw.length - rawKeyBytes))
    ),
    identity: ageIdentityOf(
      Uint8Array.from(secret.subarray(secret.length - rawKeyBytes))
    ),
  };
}

const aadOf = (ref: string) => `compute-project:${ref}`;

function seal(key: Buffer, ref: string, identity: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aadOf(ref)));
  const sealed = Buffer.concat([
    cipher.update(identity, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    sealed.toString("base64url"),
  ].join(".");
}

function unseal(key: Buffer, ref: string, value: string) {
  const [version, iv, tag, sealed] = value.split(".");
  if (version !== "v1" || !iv || !tag || !sealed) {
    throw new Error("A sealed key is in a format this cannot read.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64url"),
    // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
    { authTagLength: 16 }
  );
  decipher.setAAD(Buffer.from(aadOf(ref)));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

async function deploymentKeys() {
  const { secretEncryptionKey } = await getInstallationSecrets();
  return [secretEncryptionKey, env.SECRET_ENCRYPTION_KEY_PREVIOUS]
    .filter((key): key is string => key !== undefined && key !== "")
    .map((key) => Buffer.from(key, "base64"));
}

/**
 * `pnpm ctl vault reseal`: every project's key sealed under the previous deployment key is sealed
 * again under the current one, so dropping the previous key leaves no project unopenable (cold
 * audit 152, A2V13). A shredded key has nothing to seal. Counts, never a value.
 */
export async function resealProjectKeys<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  keys: { readonly current: string; readonly previous: string | undefined }
) {
  const current = Buffer.from(keys.current, "base64");
  const previous =
    keys.previous === undefined
      ? undefined
      : Buffer.from(keys.previous, "base64");
  const rows = await database
    .select({
      id: computeProjects.id,
      ref: computeProjects.ref,
      sealed: computeProjects.sealedIdentity,
    })
    .from(computeProjects)
    .where(isNotNull(computeProjects.sealedIdentity));
  const counts = { resealed: 0, current: 0, unreadable: 0 };
  for (const row of rows) {
    if (row.sealed === null) continue;
    try {
      unseal(current, row.ref, row.sealed);
      counts.current += 1;
      continue;
    } catch {
      // Not under the key in use: under the previous one, or under neither.
    }
    let identity: string;
    try {
      if (previous === undefined) throw new Error("no previous key");
      identity = unseal(previous, row.ref, row.sealed);
    } catch {
      counts.unreadable += 1;
      continue;
    }
    // Only where it is still the same sealed value, so a shred that raced this is never undone.
    // oxlint-disable-next-line eslint/no-await-in-loop -- One row at a time keeps one key in memory.
    const resealed = await database
      .update(computeProjects)
      .set({ sealedIdentity: seal(current, row.ref, identity) })
      .where(
        and(
          eq(computeProjects.id, row.id),
          eq(computeProjects.sealedIdentity, row.sealed)
        )
      )
      .returning({ id: computeProjects.id });
    if (resealed.length > 0) counts.resealed += 1;
  }
  return counts;
}

type ProjectRow = typeof computeProjects.$inferSelect;
type SnapshotRow = typeof computeSnapshots.$inferSelect;

/** The conversation's project, made with a key pair of its own the first time it is asked for. */
export async function openProject<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly ref: string;
    readonly market: string;
    readonly now: number;
  }
): Promise<ProjectRow> {
  const existing = await readProject(database, input.conversationId);
  if (existing) return existing;
  const keys = newProjectKeys();
  const [key] = await deploymentKeys();
  if (!key) throw new Error("No deployment key can seal a project's key.");
  await database
    .insert(computeProjects)
    .values({
      ref: input.ref,
      conversationId: input.conversationId,
      market: input.market,
      recipient: keys.recipient,
      sealedIdentity: seal(key, input.ref, keys.identity),
      lastUsedAt: new Date(input.now),
      createdAt: new Date(input.now),
    })
    .onConflictDoNothing();
  // A racing claim may have made it first: whichever row landed is the project.
  const row = await readProject(database, input.conversationId);
  if (!row) throw new Error("The project could not be made.");
  return row;
}

export async function readProject<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select()
    .from(computeProjects)
    .where(eq(computeProjects.conversationId, conversationId))
    .limit(1);
  return row;
}

/** Used now, so its 7 days start again (HX61). */
export async function touchProject<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly projectId: string; readonly at: number }
) {
  await database
    .update(computeProjects)
    .set({ lastUsedAt: new Date(input.at) })
    .where(eq(computeProjects.id, input.projectId));
}

/**
 * The private key, for one restore and nothing else. Undefined once it has been shredded or the
 * project quarantined, so nothing can be put back from it.
 */
export async function identityForRestore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, projectId: string) {
  const [row] = await database
    .select({
      ref: computeProjects.ref,
      sealed: computeProjects.sealedIdentity,
      quarantinedAt: computeProjects.quarantinedAt,
    })
    .from(computeProjects)
    .where(eq(computeProjects.id, projectId))
    .limit(1);
  if (!row?.sealed || row.quarantinedAt) return undefined;
  for (const key of await deploymentKeys()) {
    try {
      return unseal(key, row.ref, row.sealed);
    } catch {
      // The key before this one, while a rotation is under way.
    }
  }
  return undefined;
}

/** A machine ended for abuse: its project is never put back again (S-COST-4). */
export async function quarantineProject<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly projectId: string; readonly at: number }
) {
  await database
    .update(computeProjects)
    .set({ quarantinedAt: new Date(input.at) })
    .where(eq(computeProjects.id, input.projectId));
}

export async function snapshotById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(computeSnapshots)
    .where(eq(computeSnapshots.id, id))
    .limit(1);
  return row;
}

export type CommitOutcome =
  | {
      readonly kind: "head";
      readonly generation: number;
      readonly snapshotId: string;
    }
  | {
      readonly kind: "branch";
      readonly branch: string;
      readonly snapshotId: string;
    }
  | {
      readonly kind: "held";
      readonly branch: string;
      readonly snapshotId: string;
    };

/**
 * A save of a job a forget reached through the record (FGT2): it never becomes a copy, and the
 * caller deletes its bytes.
 */
export class SavedAfterForgetError extends Error {
  constructor() {
    super("The job this copy was saved for was reached by a forget.");
    this.name = "SavedAfterForgetError";
  }
}

/**
 * A sealed copy a machine saved, offered to the project. It becomes the project's newest copy only
 * if the project's newest is still the one that machine started from (compare-and-swap on the
 * copy, HX62). If another job got there first it is kept as a branch named for its job, never
 * written over the other (SR7). A copy from a machine that started empty after a failed restore is
 * held as a branch until the person says yes (`approved`), so an empty machine never replaces work.
 * A copy of a job a forget has reached is refused (`SavedAfterForgetError`, FGT2): the job's row is
 * read under a share lock, so a forget's mark waits for a save already landing, whose copy its read
 * of the job's copies then finds, and a save after the mark finds it.
 */
export async function commitSnapshot<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly projectId: string;
    /** The copy its machine started from, or null for a project with none. */
    readonly baseSnapshotId: string | null;
    /** The generation the copy was sealed as: one past its base's. */
    readonly generation: number;
    readonly objectKey: string;
    readonly bytes: number;
    readonly sha256?: string | undefined;
    readonly taskId?: string | undefined;
    readonly unsynced: boolean;
    readonly approved?: boolean | undefined;
    readonly at: number;
  }
): Promise<CommitOutcome> {
  const at = new Date(input.at);
  const branchName = `${input.unsynced ? "unsynced" : "branch"}-${String(input.generation)}-${randomBytes(4).toString("hex")}`;
  const holding = input.unsynced && input.approved !== true;
  const { taskId } = input;
  return database.transaction(async (transaction) => {
    if (taskId !== undefined) {
      const [job] = await transaction
        .select({ forgottenAt: computeJobs.forgottenAt })
        .from(computeJobs)
        .where(eq(computeJobs.taskId, taskId))
        .for("share");
      if (job !== undefined && job.forgottenAt !== null) {
        throw new SavedAfterForgetError();
      }
    }
    const [row] = await transaction
      .insert(computeSnapshots)
      .values({
        projectId: input.projectId,
        generation: input.generation,
        parent: input.generation - 1,
        branch: branchName,
        objectKey: input.objectKey,
        bytes: input.bytes,
        sha256: input.sha256,
        unsynced: input.unsynced,
        taskId: input.taskId,
        createdAt: at,
        refreshedAt: at,
      })
      .returning({ id: computeSnapshots.id });
    if (!row) throw new Error("The snapshot could not be recorded.");
    const [moved] = holding
      ? []
      : await transaction
          .update(computeProjects)
          .set({
            generation: input.generation,
            headSnapshotId: row.id,
            lastUsedAt: at,
          })
          .where(
            and(
              eq(computeProjects.id, input.projectId),
              input.baseSnapshotId === null
                ? isNull(computeProjects.headSnapshotId)
                : eq(computeProjects.headSnapshotId, input.baseSnapshotId),
              isNull(computeProjects.quarantinedAt),
              sql`${computeProjects.sealedIdentity} IS NOT NULL`
            )
          )
          .returning({ id: computeProjects.id });
    if (moved) {
      await transaction
        .update(computeSnapshots)
        .set({ branch: null })
        .where(eq(computeSnapshots.id, row.id));
      return {
        kind: "head",
        generation: input.generation,
        snapshotId: row.id,
      } as const;
    }
    return holding
      ? ({ kind: "held", branch: branchName, snapshotId: row.id } as const)
      : ({ kind: "branch", branch: branchName, snapshotId: row.id } as const);
  });
}

/**
 * The person said yes to a held or losing copy: it becomes the project's newest, if nothing moved
 * since this read the project. Its bytes keep the generation they were sealed as, which a restore
 * checks, so the line moves by pointing at it, never by renumbering it.
 */
export async function adoptBranch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly snapshotId: string; readonly at: number }
): Promise<CommitOutcome | undefined> {
  const branch = await snapshotById(database, input.snapshotId);
  if (!branch?.branch) return undefined;
  const [project] = await database
    .select({ head: computeProjects.headSnapshotId })
    .from(computeProjects)
    .where(eq(computeProjects.id, branch.projectId))
    .limit(1);
  if (!project) return undefined;
  const [moved] = await database
    .update(computeProjects)
    .set({
      generation: branch.generation,
      headSnapshotId: branch.id,
      lastUsedAt: new Date(input.at),
    })
    .where(
      and(
        eq(computeProjects.id, branch.projectId),
        project.head === null
          ? isNull(computeProjects.headSnapshotId)
          : eq(computeProjects.headSnapshotId, project.head),
        isNull(computeProjects.quarantinedAt)
      )
    )
    .returning({ id: computeProjects.id });
  if (!moved) return undefined;
  await database
    .update(computeSnapshots)
    .set({ branch: null, unsynced: false })
    .where(eq(computeSnapshots.id, branch.id));
  return {
    kind: "head",
    generation: branch.generation,
    snapshotId: branch.id,
  } as const;
}

/** The copies of a project past keeping: the line's newest two stay, and a branch stays 7 days. */
export async function snapshotsPastKeeping<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly projectId: string; readonly branchesBefore: number }
) {
  const [project] = await database
    .select({ head: computeProjects.headSnapshotId })
    .from(computeProjects)
    .where(eq(computeProjects.id, input.projectId))
    .limit(1);
  const rows = await database
    .select()
    .from(computeSnapshots)
    .where(eq(computeSnapshots.projectId, input.projectId))
    .orderBy(desc(computeSnapshots.createdAt));
  const line = rows.filter((row) => row.branch === null);
  const keptLine = new Set(line.slice(0, 2).map((row) => row.id));
  return rows.filter(
    (row) =>
      row.id !== project?.head &&
      (row.branch === null
        ? !keptLine.has(row.id)
        : row.createdAt.getTime() < input.branchesBefore)
  );
}

export async function deleteSnapshotRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ids: readonly string[]) {
  if (ids.length === 0) return 0;
  const gone = await database
    .delete(computeSnapshots)
    .where(inArray(computeSnapshots.id, [...ids]))
    .returning({ id: computeSnapshots.id });
  return gone.length;
}

/** Copies whose bytes are old enough that the bucket's own rule, which counts from creation, is near. */
export async function snapshotsToRefresh<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly refreshedBefore: number;
    readonly usedSince: number;
    readonly limit: number;
  }
) {
  return database
    .select({
      snapshot: computeSnapshots,
      market: computeProjects.market,
    })
    .from(computeSnapshots)
    .innerJoin(
      computeProjects,
      eq(computeProjects.headSnapshotId, computeSnapshots.id)
    )
    .where(
      and(
        lt(computeSnapshots.refreshedAt, new Date(input.refreshedBefore)),
        sql`${computeProjects.lastUsedAt} >= ${new Date(input.usedSince)}`
      )
    )
    .orderBy(asc(computeSnapshots.refreshedAt))
    .limit(input.limit);
}

export async function markRefreshed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly at: number }
) {
  await database
    .update(computeSnapshots)
    .set({ refreshedAt: new Date(input.at) })
    .where(eq(computeSnapshots.id, input.id));
}

/** Projects nobody has used for their days, and those their conversation is past. */
export async function projectsUnusedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly before: number; readonly limit: number }
) {
  return database
    .select({
      id: computeProjects.id,
      ref: computeProjects.ref,
      market: computeProjects.market,
      conversationId: computeProjects.conversationId,
    })
    .from(computeProjects)
    .where(lt(computeProjects.lastUsedAt, new Date(input.before)))
    .orderBy(asc(computeProjects.lastUsedAt))
    .limit(input.limit);
}

/** Projects someone used lately, whose older copies the reaper may prune. */
export async function projectsUsedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly since: number; readonly limit: number }
) {
  return database
    .select({
      id: computeProjects.id,
      market: computeProjects.market,
      conversationId: computeProjects.conversationId,
    })
    .from(computeProjects)
    .where(sql`${computeProjects.lastUsedAt} >= ${new Date(input.since)}`)
    .orderBy(desc(computeProjects.lastUsedAt))
    .limit(input.limit);
}

export async function projectsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  return database
    .select({
      id: computeProjects.id,
      ref: computeProjects.ref,
      market: computeProjects.market,
      conversationId: computeProjects.conversationId,
    })
    .from(computeProjects)
    .where(inArray(computeProjects.conversationId, [...conversationIds]));
}

/** Shreds the private keys first, so no copy anywhere can be opened, then the rows go. */
export async function forgetProjects<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, projectIds: readonly string[]) {
  if (projectIds.length === 0) return 0;
  await database
    .update(computeProjects)
    .set({ sealedIdentity: null })
    .where(inArray(computeProjects.id, [...projectIds]));
  const gone = await database
    .delete(computeProjects)
    .where(inArray(computeProjects.id, [...projectIds]))
    .returning({ id: computeProjects.id });
  return gone.length;
}

// Jobs and what each continues ---------------------------------------------------------------

class ContinuesRefusedError extends Error {
  readonly code = "compute.continues_refused";

  constructor() {
    super("That job is not an earlier code job of this conversation.");
    this.name = "ContinuesRefusedError";
  }
}

/**
 * A new code job naming the earlier one it continues (`continues` on `start_task`). The earlier
 * job has to be a code job of this same conversation, read from our own rows, so a job can never
 * reach another conversation's files, whatever a model wrote.
 */
export async function noteContinues<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly conversationId: string;
    readonly continues: string;
    readonly at: number;
  }
) {
  const earlier = await jobOf(database, input.continues);
  if (
    !earlier ||
    earlier.conversationId !== input.conversationId ||
    earlier.taskId === input.taskId
  ) {
    throw new ContinuesRefusedError();
  }
  await database
    .insert(computeJobs)
    .values({
      taskId: input.taskId,
      conversationId: input.conversationId,
      continuesTaskId: input.continues,
      startedAt: new Date(input.at),
      // A job this code starts records every file of theirs its machine receives (SF19).
      filesRecorded: true,
    })
    .onConflictDoNothing();
}

/**
 * A code job's machine starting, and the copy it starts from: what this job itself last saved, if
 * a machine of it saved before (a retry after a lost runner goes on from there); else the copy the
 * job it continues left; else the project's newest. The first machine's choice of base is kept.
 */
export async function startJob<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly conversationId: string;
    readonly projectId: string;
    readonly continues?: string | undefined;
    readonly at: number;
  }
) {
  const existing = await jobOf(database, input.taskId);
  if (existing && existing.conversationId !== input.conversationId) {
    throw new ContinuesRefusedError();
  }
  const continues = existing?.continuesTaskId ?? input.continues;
  let base: SnapshotRow | undefined;
  const own = existing?.resultSnapshotId ?? existing?.baseSnapshotId;
  if (own) base = await snapshotById(database, own);
  if (!base && continues !== undefined) {
    const earlier = await jobOf(database, continues);
    if (!earlier || earlier.conversationId !== input.conversationId) {
      throw new ContinuesRefusedError();
    }
    const left = earlier.resultSnapshotId ?? earlier.baseSnapshotId;
    base = left ? await snapshotById(database, left) : undefined;
  }
  if (!base) {
    const [project] = await database
      .select({ head: computeProjects.headSnapshotId })
      .from(computeProjects)
      .where(eq(computeProjects.id, input.projectId))
      .limit(1);
    base = project?.head
      ? await snapshotById(database, project.head)
      : undefined;
  }
  await database
    .insert(computeJobs)
    .values({
      taskId: input.taskId,
      conversationId: input.conversationId,
      projectId: input.projectId,
      continuesTaskId: continues ?? undefined,
      baseSnapshotId: base?.id,
      startedAt: new Date(input.at),
      // A row from before the record keeps saying so on a retry: its first try recorded nothing.
      filesRecorded: true,
    })
    .onConflictDoUpdate({
      target: computeJobs.taskId,
      set: {
        projectId: input.projectId,
        baseSnapshotId: sql`COALESCE(${computeJobs.baseSnapshotId}, ${base?.id ?? null})`,
      },
    });
  return { job: await jobOf(database, input.taskId), base };
}

export async function finishJob<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly resultSnapshotId?: string | undefined;
    readonly at: number;
  }
) {
  const ended: Partial<typeof computeJobs.$inferInsert> = {
    endedAt: new Date(input.at),
  };
  // A job that saved nothing keeps the copy it started from as what it left.
  if (input.resultSnapshotId !== undefined)
    ended.resultSnapshotId = input.resultSnapshotId;
  await database
    .update(computeJobs)
    .set(ended)
    .where(eq(computeJobs.taskId, input.taskId));
}

async function jobOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskId: string) {
  const [row] = await database
    .select()
    .from(computeJobs)
    .where(eq(computeJobs.taskId, taskId))
    .limit(1);
  return row;
}

/** A term as a pattern that matches only itself inside a longer text. */
function containing(term: string) {
  return `%${term.replaceAll(/[\\%_]/gu, (mark) => `\\${mark}`)}%`;
}

/**
 * The conversations whose code jobs are about any of these terms, by their own rows' words, for a
 * "forget X" that has to reach the workspace those jobs used. Read before the words are scrubbed.
 */
export async function conversationsOfCodeJobsAbout<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return [];
  const rows = await database
    .selectDistinct({ conversationId: computeJobs.conversationId })
    .from(computeJobs)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, computeJobs.taskId))
    .where(
      and(
        eq(backgroundTasks.userId, input.userId),
        or(
          ...input.terms.flatMap((term) => [
            sql`${backgroundTasks.label} ILIKE ${containing(term)}`,
            sql`${backgroundTasks.request} ILIKE ${containing(term)}`,
          ])
        )
      )
    );
  return rows.map(({ conversationId }) => conversationId);
}

/**
 * The code jobs of this conversation started inside a span (F48, SF6): its words made them, so
 * what they saved is the span's. Read before the span's rows go, since a job's row goes with its
 * task's.
 */
export async function codeJobsStartedIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly since: Date;
    /** A held window's end (finding 120): a job started after it did not run in it. */
    readonly until?: Date | undefined;
  }
) {
  return database
    .select({ taskId: computeJobs.taskId })
    .from(computeJobs)
    .where(
      and(
        eq(computeJobs.conversationId, input.conversationId),
        sql`${computeJobs.startedAt} >= ${input.since}`,
        input.until === undefined
          ? undefined
          : lt(computeJobs.startedAt, input.until)
      )
    );
}

/**
 * The code jobs of this conversation not on the record (SF21, SF25: `filesRecorded` false, whatever
 * rows a later tool of theirs wrote, since those say nothing of what came before) that were still
 * going when a file came, or ran on after it: nothing says which files their machines held, so a
 * forget of one takes this chat's copies (fail closed), and never stops one without proof. A job is
 * going while its task is open, whatever its first try's end says (a retry's), or while neither its
 * row nor its task says it ended.
 */
export async function unrecordedJobsRunningSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly since: Date }
) {
  const ended = sql`COALESCE(${computeJobs.endedAt}, ${backgroundTasks.finishedAt})`;
  return database
    .select({ taskId: computeJobs.taskId })
    .from(computeJobs)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, computeJobs.taskId))
    .where(
      and(
        eq(computeJobs.conversationId, input.conversationId),
        eq(computeJobs.filesRecorded, false),
        or(
          inArray(backgroundTasks.status, [...openTaskStatuses]),
          sql`${ended} IS NULL`,
          sql`${ended} >= ${input.since}`
        )
      )
    );
}

/**
 * The jobs not on the record, in any conversation, whose machines started from a copy one of these
 * jobs saved from `since` on, and those built on theirs in turn (SF25): a copy of a job the fail-
 * closed path reached may hold what went, so the jobs restored from it are placed the same way.
 * Read from our rows alone: each job's base copy and the job that saved it.
 */
export async function unrecordedDescendantsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly taskIds: readonly string[]; readonly since: Date }
) {
  const found = new Map<string, string>();
  let frontier = [...new Set(input.taskIds)];
  /* oxlint-disable eslint/no-await-in-loop -- One generation of copies at a time, and few. */
  for (let depth = 0; frontier.length > 0 && depth < 20; depth += 1) {
    const rows = await database
      .select({
        taskId: computeJobs.taskId,
        conversationId: computeJobs.conversationId,
      })
      .from(computeJobs)
      .innerJoin(
        computeSnapshots,
        eq(computeSnapshots.id, computeJobs.baseSnapshotId)
      )
      .where(
        and(
          eq(computeJobs.filesRecorded, false),
          inArray(computeSnapshots.taskId, frontier),
          sql`${computeSnapshots.createdAt} >= ${input.since}`
        )
      );
    frontier = [];
    for (const row of rows) {
      if (found.has(row.taskId) || input.taskIds.includes(row.taskId)) continue;
      found.set(row.taskId, row.conversationId);
      frontier.push(row.taskId);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return [...found].map(([taskId, conversationId]) => ({
    taskId,
    conversationId,
  }));
}

// What each job's machine received of their files (SF19) -------------------------------------

/**
 * That these jobs' machines (or evidence) receive these kept files now, written before a byte of
 * one goes in. The first time stands: a copy the job saved before it never held the file.
 */
export async function noteJobFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  rows: readonly {
    readonly taskId: string;
    readonly rootId: string;
    readonly conversationId: string;
    readonly folder: string;
    readonly way: JobFileWay;
    readonly at: number;
  }[]
) {
  if (rows.length === 0) return;
  await database
    .insert(computeJobFiles)
    .values(
      rows.map((row) => ({
        taskId: row.taskId,
        rootId: row.rootId,
        conversationId: row.conversationId,
        folder: row.folder,
        way: row.way,
        receivedAt: new Date(row.at),
      }))
    )
    .onConflictDoNothing();
}

/**
 * A job's machine starting from a sealed copy another job saved (SF19): every file that job held
 * when it saved that copy is now this job's too, from now. A copy saved before the file came does
 * not hold it, and passes nothing on. A copy saved by a job whose files are not on the record (one
 * from before it, or one built on such a copy, or no job we know of: `fromTaskId` undefined) may
 * hold any file, so this job is not on the record either (SF25): a forget then places it by the
 * fail-closed path (`unrecordedJobsRunningSince`, `unrecordedDescendantsOf`).
 */
export async function inheritJobFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly fromTaskId: string | undefined;
    readonly savedAt: Date;
    readonly at: number;
  }
) {
  if (input.fromTaskId === input.taskId) return;
  const from = input.fromTaskId;
  if (from === undefined) {
    await database
      .update(computeJobs)
      .set({ filesRecorded: false })
      .where(eq(computeJobs.taskId, input.taskId));
    return;
  }
  await database
    .update(computeJobs)
    .set({ filesRecorded: false })
    .where(
      and(
        eq(computeJobs.taskId, input.taskId),
        sql`NOT EXISTS (SELECT 1 FROM ${computeJobs} AS base WHERE base.task_id = ${from} AND base.files_recorded)`
      )
    );
  await database.execute(sql`
    INSERT INTO ${computeJobFiles} (task_id, root_id, conversation_id, folder, way, received_at)
    SELECT ${input.taskId}, task.root_id, held.conversation_id, held.folder, 'restored', ${new Date(input.at)}
    FROM ${computeJobFiles} AS held
    JOIN ${backgroundTasks} AS task ON task.id = ${input.taskId}
    WHERE held.task_id = ${from} AND held.received_at <= ${input.savedAt}
    ON CONFLICT DO NOTHING
  `);
}

/**
 * The code jobs of this market whose machines received any of these kept files (SF20), each with
 * when it first did, which of the files, and whether its task is still open (its own status, so a
 * retry on its second try is open whatever its first try's end says).
 */
export async function jobsHoldingFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly folders: readonly string[]; readonly market: string }
) {
  if (input.folders.length === 0) return [];
  const rows = await database
    .select({
      taskId: computeJobFiles.taskId,
      rootId: computeJobFiles.rootId,
      folder: computeJobFiles.folder,
      way: computeJobFiles.way,
      receivedAt: computeJobFiles.receivedAt,
      conversationId: backgroundTasks.conversationId,
      open: sql<boolean>`${inArray(backgroundTasks.status, [...openTaskStatuses])}`,
    })
    .from(computeJobFiles)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, computeJobFiles.taskId))
    .where(
      and(
        inArray(computeJobFiles.folder, [...input.folders]),
        eq(backgroundTasks.market, input.market)
      )
    );
  const byTask = new Map<
    string,
    {
      taskId: string;
      rootId: string;
      conversationId: string;
      open: boolean;
      since: Date;
      folders: Set<string>;
      ways: Set<JobFileWay>;
    }
  >();
  for (const row of rows) {
    const job = byTask.get(row.taskId) ?? {
      taskId: row.taskId,
      rootId: row.rootId,
      conversationId: row.conversationId,
      open: row.open,
      since: row.receivedAt,
      folders: new Set<string>(),
      ways: new Set<JobFileWay>(),
    };
    if (row.receivedAt < job.since) job.since = row.receivedAt;
    job.folders.add(row.folder);
    job.ways.add(row.way);
    byTask.set(row.taskId, job);
  }
  return [...byTask.values()];
}

/** The sealed copies each job saved from a moment on: those that hold what it received then. */
export async function copiesOfJobsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  jobs: readonly { readonly taskId: string; readonly since: Date }[]
) {
  if (jobs.length === 0) return [];
  return database
    .select({
      id: computeSnapshots.id,
      objectKey: computeSnapshots.objectKey,
      projectId: computeSnapshots.projectId,
    })
    .from(computeSnapshots)
    .where(
      or(
        ...jobs.map((job) =>
          and(
            eq(computeSnapshots.taskId, job.taskId),
            sql`${computeSnapshots.createdAt} >= ${job.since}`
          )
        )
      )
    );
}

/**
 * These copies' rows gone, and each project whose newest copy was one of them put back to its
 * newest own copy left (or to none), so no machine starts from a copy that went (SF20).
 */
export async function forgetCopies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ids: readonly string[]) {
  if (ids.length === 0) return 0;
  return database.transaction(async (transaction) => {
    const moved = await transaction
      .select({ id: computeProjects.id })
      .from(computeProjects)
      .where(inArray(computeProjects.headSnapshotId, [...ids]));
    const gone = await transaction
      .delete(computeSnapshots)
      .where(inArray(computeSnapshots.id, [...ids]))
      .returning({ id: computeSnapshots.id });
    for (const project of moved) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A project or two, in one transaction.
      const [left] = await transaction
        .select({
          id: computeSnapshots.id,
          generation: computeSnapshots.generation,
        })
        .from(computeSnapshots)
        .where(
          and(
            eq(computeSnapshots.projectId, project.id),
            isNull(computeSnapshots.branch)
          )
        )
        .orderBy(desc(computeSnapshots.createdAt))
        .limit(1);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await transaction
        .update(computeProjects)
        .set({
          headSnapshotId: left?.id ?? null,
          generation: left?.generation ?? 0,
        })
        .where(eq(computeProjects.id, project.id));
    }
    return gone.length;
  });
}

/** The machines these jobs still hold, for a forget that must end them (SF20). */
export async function machinesOfTasks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskIds: readonly string[]) {
  if (taskIds.length === 0) return [];
  return database
    .select()
    .from(computeMachines)
    .where(
      and(
        inArray(computeMachines.taskId, [...taskIds]),
        eq(computeMachines.state, "claimed")
      )
    );
}

/**
 * These jobs marked as reached by a forget (FGT2), before it stops them or reads their copies: from
 * then on a save of theirs is refused (`commitSnapshot`), and the mark waits for a save already
 * landing, which holds the row's share lock, so that copy is on record for the read that follows.
 * The first mark stands. Says how many were marked now.
 */
export async function markJobsForgotten<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly taskIds: readonly string[]; readonly at: Date }
) {
  if (input.taskIds.length === 0) return 0;
  const marked = await database
    .update(computeJobs)
    .set({ forgottenAt: input.at })
    .where(
      and(
        inArray(computeJobs.taskId, [...new Set(input.taskIds)]),
        isNull(computeJobs.forgottenAt)
      )
    )
    .returning({ taskId: computeJobs.taskId });
  return marked.length;
}

/** The record's rows of kept files that are gone (SF20). */
export async function forgetJobFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, folders: readonly string[]) {
  if (folders.length === 0) return 0;
  const gone = await database
    .delete(computeJobFiles)
    .where(inArray(computeJobFiles.folder, [...folders]))
    .returning({ taskId: computeJobFiles.taskId });
  return gone.length;
}

// Machines -----------------------------------------------------------------------------------

class MachineReclaimedError extends Error {
  readonly code = "compute.reclaimed";

  constructor() {
    super("That machine has ended, and a machine is never claimed twice.");
    this.name = "MachineReclaimedError";
  }
}

/** A machine the app now holds. A name that already ended is never claimed again (HX22). */
export async function noteMachineClaimed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly name: string;
    readonly adapter: string;
    readonly market: string;
    readonly conversationId?: string | undefined;
    readonly projectId?: string | undefined;
    readonly taskId?: string | undefined;
    readonly deadlineAt: number;
    readonly at: number;
  }
) {
  const [row] = await database
    .insert(computeMachines)
    .values({
      name: input.name,
      adapter: input.adapter,
      market: input.market,
      conversationId: input.conversationId,
      projectId: input.projectId,
      taskId: input.taskId,
      deadlineAt: new Date(input.deadlineAt),
      claimedAt: new Date(input.at),
      lastSeenAt: new Date(input.at),
    })
    .onConflictDoUpdate({
      target: computeMachines.name,
      set: { lastSeenAt: new Date(input.at) },
      setWhere: eq(computeMachines.state, "claimed"),
    })
    .returning({ name: computeMachines.name });
  if (!row) throw new MachineReclaimedError();
}

/** The machine ended. Saying so twice changes nothing, and the first reason stands. */
export async function noteMachineEnded<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly name: string;
    readonly reason: MachineEndReason;
    readonly at: number;
  }
) {
  const ended = await database
    .update(computeMachines)
    .set({
      state: "ended",
      endedAt: new Date(input.at),
      endReason: input.reason,
    })
    .where(
      and(
        eq(computeMachines.name, input.name),
        eq(computeMachines.state, "claimed")
      )
    )
    .returning({ name: computeMachines.name });
  return ended.length > 0;
}

export async function noteMachinesSeen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly names: readonly string[]; readonly at: number }
) {
  if (input.names.length === 0) return;
  await database
    .update(computeMachines)
    .set({ lastSeenAt: new Date(input.at) })
    .where(
      and(
        inArray(computeMachines.name, [...input.names]),
        eq(computeMachines.state, "claimed")
      )
    );
}

/** Machines the app still holds, oldest deadline first. */
export async function openMachines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly limit: number }) {
  return database
    .select()
    .from(computeMachines)
    .where(eq(computeMachines.state, "claimed"))
    .orderBy(asc(computeMachines.deadlineAt))
    .limit(input.limit);
}

/** Names the app ended since a moment, whose machines nobody wants, so a runner's copy goes. */
export async function machinesEndedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly since: number; readonly limit: number }
) {
  return database
    .select({ name: computeMachines.name, market: computeMachines.market })
    .from(computeMachines)
    .where(
      and(
        eq(computeMachines.state, "ended"),
        sql`${computeMachines.endedAt} >= ${new Date(input.since)}`
      )
    )
    .limit(input.limit);
}

/** What any of these conversations holds, for a forget that must end it first. */
export async function machinesOfConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  return database
    .select()
    .from(computeMachines)
    .where(
      and(
        inArray(computeMachines.conversationId, [...conversationIds]),
        eq(computeMachines.state, "claimed")
      )
    );
}

/** Rows of machines long ended, which say nothing anyone needs after a day. */
export async function purgeEndedMachines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly before: number }) {
  const gone = await database
    .delete(computeMachines)
    .where(
      and(
        eq(computeMachines.state, "ended"),
        lt(computeMachines.endedAt, new Date(input.before))
      )
    )
    .returning({ name: computeMachines.name });
  return gone.length;
}

// The reaper's lease -------------------------------------------------------------------------

/** Whether this holder sweeps the cell now. One does at a time, and a dead holder's lease runs out. */
export async function takeReaperLease<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly cell: string;
    readonly holder: string;
    readonly now: number;
    readonly leaseMs: number;
  }
) {
  const now = new Date(input.now);
  const until = new Date(input.now + input.leaseMs);
  await database
    .insert(computeReaperLeases)
    .values({ cell: input.cell })
    .onConflictDoNothing();
  const taken = await database
    .update(computeReaperLeases)
    .set({ holder: input.holder, leaseUntil: until })
    .where(
      and(
        eq(computeReaperLeases.cell, input.cell),
        or(
          isNull(computeReaperLeases.leaseUntil),
          lt(computeReaperLeases.leaseUntil, now),
          eq(computeReaperLeases.holder, input.holder)
        )
      )
    )
    .returning({ cell: computeReaperLeases.cell });
  return taken.length > 0;
}

/**
 * Whether the hourly pass (expiring projects and kept files) is due, claimed at once so only one
 * sweep runs it.
 */
export async function claimExpiryPass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly cell: string;
    readonly holder: string;
    readonly now: number;
    readonly everyMs: number;
  }
) {
  const claimed = await database
    .update(computeReaperLeases)
    .set({ expiredAt: new Date(input.now) })
    .where(
      and(
        eq(computeReaperLeases.cell, input.cell),
        eq(computeReaperLeases.holder, input.holder),
        or(
          isNull(computeReaperLeases.expiredAt),
          lt(computeReaperLeases.expiredAt, new Date(input.now - input.everyMs))
        )
      )
    )
    .returning({ cell: computeReaperLeases.cell });
  return claimed.length > 0;
}
