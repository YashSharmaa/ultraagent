import { relations, sql } from "drizzle-orm";
import type { Interaction } from "eve/events";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { nothingKept } from "@core/control-plane/registry/pieces";
import type { KeptWords } from "@core/control-plane/registry/pieces";
import { workspaceMemberships } from "./workspaces";

/**
 * Where a schedule's messages go back to: an evaluation on the framework's channel, or a messaging
 * channel. The one list,
 * so a turn on any channel that can make a schedule can name itself here.
 */
export const scheduleConversationChannels = [
  "eve",
  "imessage",
  "telegram",
  "whatsapp",
  "simulator",
] as const;

export const scheduledAgentJobs = pgTable(
  "scheduled_agent_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    createdByUserId: text("created_by_user_id").notNull(),
    // Its task as plain text, for a list of their routines, a label and a log; a run is told its
    // task from `task` (registry batch 7b, decision PRG238), never from this.
    prompt: text("prompt").notNull(),
    // Its task as one piece (PRG238): a person's or a model's words, an app's, or a seed's id with
    // its values; on a routine kept before the cutover, its prompt as a legacy piece, which no row
    // written since can hold (the table's own trigger).
    // Kept words alone (PRG255): only `storedOf` makes them, and this column's own read.
    task: jsonb("task").$type<KeptWords>().notNull().default(nothingKept()),
    // Set when the schedule is made, because no person is on hand when it runs.
    market: text("market"),
    conversationChannel: text("conversation_channel", {
      enum: scheduleConversationChannels,
    }).notNull(),
    // On the framework's channel its session. On a messaging channel our own conversation row.
    conversationId: text("conversation_id").notNull(),
    replyAnchorMessageId: text("reply_anchor_message_id"),
    // What to say at the time, word for word and with no work behind it. Empty, a worker runs.
    say: text("say"),
    timing: jsonb("timing").notNull(),
    // They said this time themselves. A time a model picked waits for the daytime like anything else.
    timeNamed: boolean("time_named").notNull().default(false),
    missedRunPolicy: text("missed_run_policy", {
      enum: ["skip", "run_latest", "catch_up"],
    })
      .notNull()
      .default("run_latest"),
    status: text("status", {
      enum: ["active", "paused", "completed", "deleted"],
    })
      .notNull()
      .default("active"),
    nextRunAt: timestamp("next_run_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    lastRunAt: timestamp("last_run_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    lastError: text("last_error"),
    /**
     * What a routine kept from its last run to compare the next one against, in its own words
     * and capped (decision NL10): the last rate, the listings already told. It is theirs as the
     * prompt is, so it goes with the schedule and is cleared when the schedule ends.
     */
    state: text("state"),
    /**
     * The run that wrote `state` had read something nobody here wrote, so the state carries that
     * reading into the next run, which starts tainted (decision FC3). A boolean, never what was read.
     */
    stateTainted: boolean("state_tainted").notNull().default(false),
    /**
     * A routine that only looks something up and reports back (RV-2, ruling R6): its runs are
     * offered read tools alone, and any other call in them is refused. Set only when it is made,
     * never by a change. False, the default and every routine kept before this, runs as before:
     * a missing or false value never lets anything through that was not let through already.
     */
    onlyReads: boolean("only_reads").notNull().default(false),
    /**
     * An app connected to our MCP server handed this over (AGB-p3-4): the app's host, set only when
     * it is made and never by a change. Its words are the app's and never the person's, so no host
     * or address in them is vouched for, its runs start tainted (FC3), and its run is told whose
     * they are. Empty, the default and every routine before this, is one of theirs as before.
     */
    fromApp: text("from_app"),
    revision: integer("revision").notNull().default(0),
    createdAt: timestamp("created_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "scheduled_agent_jobs_membership_fkey",
      columns: [table.workspaceId, table.createdByUserId],
      foreignColumns: [
        workspaceMemberships.workspaceId,
        workspaceMemberships.userId,
      ],
    }).onDelete("cascade"),
    check(
      "scheduled_agent_jobs_conversation_channel_check",
      sql`${table.conversationChannel} IN ('eve', 'imessage', 'telegram', 'whatsapp', 'simulator')`
    ),
    check(
      "scheduled_agent_jobs_conversation_id_check",
      sql`${table.conversationId} <> ''`
    ),
    check(
      "scheduled_agent_jobs_missed_run_policy_check",
      sql`${table.missedRunPolicy} IN ('skip', 'run_latest', 'catch_up')`
    ),
    check(
      "scheduled_agent_jobs_status_check",
      sql`${table.status} IN ('active', 'paused', 'completed', 'deleted')`
    ),
    index("scheduled_agent_jobs_due_idx").on(
      table.status,
      table.nextRunAt.asc().nullsLast()
    ),
    index("scheduled_agent_jobs_owner_idx").on(
      table.workspaceId,
      table.createdByUserId,
      table.conversationChannel,
      table.conversationId,
      table.nextRunAt.asc().nullsLast()
    ),
  ]
);

export const scheduledAgentRuns = pgTable(
  "scheduled_agent_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => scheduledAgentJobs.id, { onDelete: "cascade" }),
    scheduledFor: timestamp("scheduled_for", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }).notNull(),
    status: text("status", {
      enum: [
        "queued",
        "running",
        "waiting_for_input",
        "completed",
        "dead_letter",
      ],
    })
      .notNull()
      .default("queued"),
    workerSessionId: text("worker_session_id"),
    // Retained for installations still serving pre-1.0 sessions. New runs do not defer by turn.
    deferredCompletionTurnId: text("deferred_completion_turn_id"),
    pendingInputRequests: jsonb("pending_input_requests").$type<
      readonly Interaction[]
    >(),
    outcome: jsonb("outcome"),
    reportStatus: text("report_status", {
      enum: [
        "not_ready",
        "not_needed",
        "pending",
        "queued",
        "delivered",
        "suppressed",
      ],
    })
      .notNull()
      .default("not_ready"),
    reportSequence: integer("report_sequence").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    // Model calls its worker has made, held to a routine's step limit as a job's are (NL11).
    stepsUsed: integer("steps_used").notNull().default(0),
    // Its reading reaches whoever hears about it, as a background task's does (FC2).
    tainted: boolean("tainted").notNull().default(false),
    // A turn has taken that on, so it counts in the conversation from there.
    taintTaken: boolean("taint_taken").notNull().default(false),
    // What this run may read, as `core/research/read-set.ts` writes it: its own search's results
    // and the links on those pages, each by its ref and exact form. Addresses only, never a page.
    readableAddresses: jsonb("readable_addresses")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    // The connector tools this run read through, by their runtime names (codes, never what they
    // read), and `*` where a read could not say which: so a disconnect finds the runs that read
    // that account and takes what they kept (F49, as a task's `granted_tools` does, RR12).
    readTools: jsonb("read_tools")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    retryAt: timestamp("retry_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    reportLeaseToken: uuid("report_lease_token"),
    reportLeaseExpiresAt: timestamp("report_lease_expires_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    lastError: text("last_error"),
    startedAt: timestamp("started_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    completedAt: timestamp("completed_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "scheduled_agent_runs_status_check",
      sql`${table.status} IN ('queued', 'running', 'waiting_for_input', 'completed', 'dead_letter')`
    ),
    check(
      "scheduled_agent_runs_report_status_check",
      sql`${table.reportStatus} IN ('not_ready', 'not_needed', 'pending', 'queued', 'delivered', 'suppressed')`
    ),
    uniqueIndex("scheduled_agent_runs_occurrence_idx").on(
      table.jobId,
      table.scheduledFor
    ),
    index("scheduled_agent_runs_ready_idx").on(
      table.status,
      table.retryAt.asc().nullsFirst()
    ),
    index("scheduled_agent_runs_report_idx").on(
      table.reportStatus,
      table.updatedAt.asc()
    ),
  ]
);

export const scheduledAgentJobsRelations = relations(
  scheduledAgentJobs,
  ({ many, one }) => ({
    membership: one(workspaceMemberships, {
      fields: [
        scheduledAgentJobs.workspaceId,
        scheduledAgentJobs.createdByUserId,
      ],
      references: [
        workspaceMemberships.workspaceId,
        workspaceMemberships.userId,
      ],
    }),
    runs: many(scheduledAgentRuns),
  })
);

export const scheduledAgentRunsRelations = relations(
  scheduledAgentRuns,
  ({ one }) => ({
    job: one(scheduledAgentJobs, {
      fields: [scheduledAgentRuns.jobId],
      references: [scheduledAgentJobs.id],
    }),
  })
);

/**
 * When each of the deployment's own timers last ran, from whichever process ran it. A deployment
 * where no process runs them starts clean and never purges, sweeps or checkpoints, so the doctor
 * reads this. One row a timer, and nothing about anyone.
 */
export const scheduleRuns = pgTable("schedule_runs", {
  name: text("name").primaryKey(),
  lastRunAt: timestamp("last_run_at", {
    mode: "date",
    precision: 3,
    withTimezone: true,
  }).notNull(),
});
