/**
 * The workspace that lasts (decisions AD10, HX24 and HX60 to HX64): a project per conversation,
 * its sealed copies, the jobs that used it and which one each continues, the machines that held
 * it, and the reaper's lease. Nothing here is what anyone wrote or a file's name: a project is
 * known by a keyed hash of its conversation, its bytes sit sealed in the cell's bucket, and its
 * private key is sealed under the deployment's key until "forget" shreds it.
 *
 * Every row goes with its conversation, so "delete everything" takes them, after the bytes and the
 * machines they point at (`agent/lib/rights/erasure.ts`).
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { conversations } from "./messaging";
import { backgroundTasks } from "./tasks";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** Why a machine ended, as the app recorded it. A code from this list only. */
export const machineEndReasons = [
  "job_ended",
  "session_ended",
  "deadline",
  "orphan",
  "forget",
  "kill",
  "abuse",
  "gone",
] as const;
export type MachineEndReason = (typeof machineEndReasons)[number];

export const computeProjects = pgTable(
  "compute_projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** `subjectHash("compute", conversationId)`: all the bucket and a runner ever know it by. */
    ref: text("ref").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    /** The generation its newest own copy was sealed as. 0 before anything was saved. */
    generation: integer("generation").notNull().default(0),
    /**
     * Its newest own copy, and the compare-and-swap's key: a write-back lands only on the copy its
     * machine started from (HX62). Null before anything was saved.
     */
    headSnapshotId: uuid("head_snapshot_id"),
    /** The public key, `age1…`. A runner may hold it: it can seal, never open. */
    recipient: text("recipient").notNull(),
    /**
     * The private key, sealed under the deployment's key with this row's ref bound to it. Null once
     * shredded, which makes every copy anywhere unreadable (HX24).
     */
    sealedIdentity: text("sealed_identity"),
    /** It goes 7 days after this, whatever the bucket's own rule says (HX61). */
    lastUsedAt: instant("last_used_at").defaultNow().notNull(),
    /** A machine ended for abuse puts the project out of reach: never restored again (S-COST-4). */
    quarantinedAt: instant("quarantined_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("compute_projects_ref_uidx").on(table.ref),
    uniqueIndex("compute_projects_conversation_uidx").on(table.conversationId),
    index("compute_projects_used_idx").on(table.lastUsedAt),
    check("compute_projects_generation_check", sql`${table.generation} >= 0`),
  ]
);

export const computeSnapshots = pgTable(
  "compute_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => computeProjects.id, { onDelete: "cascade" }),
    generation: integer("generation").notNull(),
    /** The generation it was made from. */
    parent: integer("parent").notNull(),
    /** Null on the project's own line; a code naming the job for a write-back that lost the race. */
    branch: text("branch"),
    /** The sealed copy's name in the cell's bucket. */
    objectKey: text("object_key").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    /** The sealed bytes' SHA-256, when the runner reported it. A restore checks it. */
    sha256: text("sha256"),
    /** Made by a machine that started empty after a failed restore. Never written back without a yes. */
    unsynced: boolean("unsynced").notNull().default(false),
    taskId: uuid("task_id"),
    createdAt: instant("created_at").defaultNow().notNull(),
    /** When its bytes were last copied onto themselves, for the bucket's lifecycle (SR8). */
    refreshedAt: instant("refreshed_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("compute_snapshots_object_uidx").on(table.objectKey),
    index("compute_snapshots_project_idx").on(table.projectId, table.createdAt),
    check(
      "compute_snapshots_generation_check",
      sql`${table.generation} > ${table.parent}`
    ),
    check(
      "compute_snapshots_sha_check",
      sql`${table.sha256} IS NULL OR ${table.sha256} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "compute_snapshots_branch_check",
      sql`${table.branch} IS NULL OR ${table.branch} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`
    ),
  ]
);

/**
 * A code job and the one it continues (`continues` on `start_task`): which copy it started from,
 * and which it left. The continued job is always one of the same conversation, checked by our code
 * from these rows, never taken from what a model wrote.
 */
export const computeJobs = pgTable(
  "compute_jobs",
  {
    taskId: uuid("task_id")
      .primaryKey()
      .references(() => backgroundTasks.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => computeProjects.id, {
      onDelete: "set null",
    }),
    continuesTaskId: uuid("continues_task_id"),
    baseSnapshotId: uuid("base_snapshot_id"),
    resultSnapshotId: uuid("result_snapshot_id"),
    startedAt: instant("started_at").defaultNow().notNull(),
    endedAt: instant("ended_at"),
    /**
     * Whether every file of theirs this job's machine received is in `compute_job_files` (SF19):
     * true for a job this code started, false for a row from before the record, which a forget
     * places only within its own chat and only for copies (SF21).
     */
    filesRecorded: boolean("files_recorded").notNull().default(false),
    /**
     * When a forget reached this job through the record (FGT2): written before the job is stopped
     * and its copies are read, so a save its machine lands after that is refused, its bytes
     * deleted, and never becomes a copy that holds what went (`commitSnapshot`).
     */
    forgottenAt: instant("forgotten_at"),
  },
  (table) => [
    index("compute_jobs_conversation_idx").on(
      table.conversationId,
      table.startedAt
    ),
  ]
);

/** How a job's machine came to hold one of their kept files (SF19). */
export const jobFileWays = [
  /** Its words, as our reader read them, put in the job's evidence at its start (OC-1, SF24). */
  "started",
  /** The earlier file `earlierFileOf` picked for the job at its start, named in its assignment (SF24). */
  "picked",
  /** `bring_file`, into `/workspace/in`. */
  "brought",
  /** `search_files`, into the machine's cache. */
  "searched",
  /** `hand_back_file`, written into `in/` to compare an edited copy with it. */
  "compared",
  /** `hand_back_file`, handed back to them unchanged as a made file of the job's (SF24). */
  "handed",
  /** A sealed copy it started from that another job saved after holding the file. */
  "restored",
] as const;
export type JobFileWay = (typeof jobFileWays)[number];

/**
 * Exactly which of their kept files each code job's machine received, and when (SF19): written by
 * our code before a byte of the file reaches the machine or the job's evidence, so a forget of a
 * file stops, ends and cleans exactly the jobs that held it, and no other. A file is named only by
 * its keyed folder, never by a name or a byte of it. Goes with the job's task and with the file's
 * conversation.
 */
export const computeJobFiles = pgTable(
  "compute_job_files",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => backgroundTasks.id, { onDelete: "cascade" }),
    rootId: uuid("root_id").notNull(),
    /** The conversation the file was kept under. */
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The kept file's folder (`originals/<keyed hash>/<keyed folder>`). */
    folder: text("folder").notNull(),
    way: text("way", { enum: jobFileWays }).notNull(),
    /** The first time it reached the job: a copy the job saved before then never held it. */
    receivedAt: instant("received_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.folder] }),
    index("compute_job_files_folder_idx").on(
      table.conversationId,
      table.folder
    ),
  ]
);

/**
 * Every machine the app claimed, as the app sees it, so the reaper can end one nobody holds with
 * no session alive (S-COST-5, SR13). A name is claimed once: an ended row is never claimed again,
 * and a machine is never handed back to a pool (HX22).
 */
export const computeMachines = pgTable(
  "compute_machines",
  {
    /** The keyed hash of the owning session the runner knows it by. */
    name: text("name").primaryKey(),
    adapter: text("adapter").notNull(),
    market: text("market").notNull(),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "cascade",
    }),
    projectId: uuid("project_id").references(() => computeProjects.id, {
      onDelete: "set null",
    }),
    taskId: uuid("task_id"),
    state: text("state", { enum: ["claimed", "ended"] })
      .notNull()
      .default("claimed"),
    claimedAt: instant("claimed_at").defaultNow().notNull(),
    /** It ends by itself then (the runner's dead-man switch), and the reaper makes sure. */
    deadlineAt: instant("deadline_at").notNull(),
    lastSeenAt: instant("last_seen_at").defaultNow().notNull(),
    endedAt: instant("ended_at"),
    endReason: text("end_reason", { enum: machineEndReasons }),
  },
  (table) => [
    index("compute_machines_open_idx")
      .on(table.deadlineAt)
      .where(sql`${table.state} = 'claimed'`),
    index("compute_machines_conversation_idx").on(table.conversationId),
    check("compute_machines_name_check", sql`${table.name} ~ '^[0-9a-f]{32}$'`),
    check(
      "compute_machines_end_check",
      sql`(${table.state} = 'ended') = (${table.endedAt} IS NOT NULL)`
    ),
  ]
);

/** One reaper per cell: whoever holds this row's lease sweeps, and nobody else (SR13). */
export const computeReaperLeases = pgTable("compute_reaper_leases", {
  cell: text("cell").primaryKey(),
  holder: text("holder"),
  leaseUntil: instant("lease_until"),
  /** The last pass that expired projects and kept files, which runs hourly, not every minute. */
  expiredAt: instant("expired_at"),
});
