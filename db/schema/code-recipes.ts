/**
 * Recipes and their runs (workspace round, HX-F; decisions HX80 to HX89). A recipe is a code job
 * that worked once, kept for one person in one conversation after their yes: its spec (checked
 * against `recipeSpecSchema` on every read), the exact files that ran, and the hash of everything
 * their yes covered (`grant_digest`), which a run checks before it starts, so a recipe never runs
 * code their yes did not see (S-ACT-2). A draft is what a code job kept, waiting a day for that yes.
 *
 * A run is a row with its own key, so a window's run happens once however often it is tried: its
 * figures (numbers only, never words a run printed), the files and page it made, and why it failed
 * from a closed list. Nothing here is ever a person's words but the recipe's name and labels, which
 * are theirs.
 *
 * Both tables go with their conversation (a foreign key that cascades), so "delete everything"
 * takes them with the transcript; "forget X" deletes a recipe whose name, labels or code hold X,
 * its runs with it (`forgetInRecipes`); an export carries each (`recipesForExport`); and retention
 * takes a draft after a day, a run past 30 days and a recipe 180 days after its last use
 * (`purgeRecipes`). `tests/rights/coverage.test.ts` names them once the integrator lists them.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { recipeRunFailures } from "@core/compute/recipes";
import { conversations } from "./messaging";
import { backgroundTasks } from "./tasks";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const recipeStatuses = ["draft", "active", "paused", "ended"] as const;
export const recipeRunTriggers = [
  "manual",
  "automation",
  "chain",
  "routine",
] as const;
export const recipeRunStatuses = [
  "queued",
  "running",
  "done",
  "failed",
] as const;

export const codeRecipes = pgTable(
  "code_recipes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The person, as their conversation holds them. */
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    subjectHash: text("subject_hash").notNull(),
    /** Their name for it, and the same lower-cased with single spaces, as it is looked up. */
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    spec: jsonb("spec").notNull(),
    /** The code that ran, file by file, as the machine held it. */
    files: jsonb("files").notNull(),
    /** The job that made it, while that job's row lasts. */
    taskId: uuid("task_id").references(() => backgroundTasks.id, {
      onDelete: "set null",
    }),
    status: text("status", { enum: recipeStatuses }).notNull().default("draft"),
    /** sha256 of `recipeGrantMaterial`: what the spec and files hash to now. */
    digest: text("digest").notNull(),
    /** The digest their yes was given to, and when. A run needs it to equal `digest`. */
    grantedDigest: text("granted_digest"),
    grantedAt: instant("granted_at"),
    runs: integer("runs").notNull().default(0),
    /** Runs in a row that failed. */
    failures: integer("failures").notNull().default(0),
    lastRunAt: instant("last_run_at"),
    /** A draft's day, or 180 days after its last use. */
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    // One kept recipe of a name in a conversation; drafts may wait beside it.
    uniqueIndex("code_recipes_name_uidx")
      .on(table.conversationId, table.nameKey)
      .where(sql`${table.status} IN ('active', 'paused')`),
    index("code_recipes_conversation_idx").on(
      table.conversationId,
      table.status
    ),
    index("code_recipes_user_idx").on(table.userId, table.status),
    index("code_recipes_expiry_idx").on(table.expiresAt),
    check(
      "code_recipes_status_check",
      sql`${table.status} IN ('draft', 'active', 'paused', 'ended')`
    ),
    check(
      "code_recipes_name_check",
      sql`char_length(${table.name}) between 1 and 60`
    ),
    check(
      "code_recipes_granted_check",
      sql`${table.status} = 'draft' OR ${table.status} = 'ended' OR ${table.grantedDigest} IS NOT NULL`
    ),
    check(
      "code_recipes_counts_check",
      sql`${table.runs} >= 0 and ${table.failures} >= 0`
    ),
  ]
);

/** One run of a recipe, keyed so a window's run happens once. */
export const codeRecipeRuns = pgTable(
  "code_recipe_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => codeRecipes.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** What makes it one run: `automation:<id>:<moment>`, `manual:<turn>:<call>`, and so on. */
    runKey: text("run_key").notNull(),
    trigger: text("trigger", { enum: recipeRunTriggers }).notNull(),
    status: text("status", { enum: recipeRunStatuses })
      .notNull()
      .default("queued"),
    /** Why it failed, from `recipeRunFailures`, never a word a run printed. */
    failure: text("failure", { enum: recipeRunFailures }),
    /** The figures it handed back, by name: numbers only. */
    figures: jsonb("figures").notNull().default({}),
    /** The made files' rows and the page's, by id, with the title each was kept under. */
    made: jsonb("made").notNull().default([]),
    /** The digest it ran under, so a run is tied to the code its yes covered. */
    digest: text("digest").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: instant("lease_until"),
    startedAt: instant("started_at"),
    endedAt: instant("ended_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("code_recipe_runs_key_uidx").on(table.runKey),
    index("code_recipe_runs_recipe_idx").on(table.recipeId, table.createdAt),
    index("code_recipe_runs_due_idx").on(table.status, table.leaseUntil),
    index("code_recipe_runs_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
    check(
      "code_recipe_runs_trigger_check",
      sql`${table.trigger} IN ('manual', 'automation', 'chain', 'routine')`
    ),
    check(
      "code_recipe_runs_status_check",
      sql`${table.status} IN ('queued', 'running', 'done', 'failed')`
    ),
  ]
);

/**
 * Which of their kept files each recipe run read into its machine (SF24): one row per run and
 * file, by the file's keyed folder, written by our code before a byte of it goes in (`recipeBringer`),
 * so a forget of the file stops a run still going and ends what a finished one made from it, as the
 * job record does for a code job (`compute_job_files`). Never a name or a byte of the file. Goes
 * with the run and with the file's conversation.
 */
export const codeRecipeRunFiles = pgTable(
  "code_recipe_run_files",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => codeRecipeRuns.id, { onDelete: "cascade" }),
    /** The conversation the file was kept under: the recipe's own (S-LEAK-5). */
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The kept file's folder (`originals/<keyed hash>/<keyed folder>`). */
    folder: text("folder").notNull(),
    receivedAt: instant("received_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.folder] }),
    index("code_recipe_run_files_folder_idx").on(
      table.conversationId,
      table.folder
    ),
  ]
);
