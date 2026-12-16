/**
 * Per-site recipes (wave 3c M, decisions REC1 to REC6): one flow on one site, as a confirmed run
 * took it, kept per person and per market so it can be replayed with no model. `steps` is the
 * recipe itself (`core/browser/recipes/recipe.ts`), checked against its schema on every read: the
 * site's roles and labels, and slots in place of anything they typed or chose. Nothing here is
 * what they wrote, and it goes with them on erasure through their workspace membership.
 */
import { sql } from "drizzle-orm";
import {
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
import { workspaceMemberships } from "./workspaces";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const browserRecipeStatuses = ["active", "stale"] as const;

export const browserRecipes = pgTable(
  "browser_recipes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id").notNull(),
    createdByUserId: text("created_by_user_id").notNull(),
    market: text("market").notNull(),
    /** The registrable site, as `siteOf` gives it. */
    site: text("site").notNull(),
    flow: text("flow").notNull(),
    version: integer("version").notNull(),
    recipe: jsonb("recipe").notNull(),
    status: text("status", { enum: browserRecipeStatuses })
      .notNull()
      .default("active"),
    successes: integer("successes").notNull().default(0),
    failures: integer("failures").notNull().default(0),
    /** Replays that failed since the last that went through. Two makes it stale. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    lastUsedAt: instant("last_used_at"),
  },
  (table) => [
    foreignKey({
      name: "browser_recipes_membership_fkey",
      columns: [table.workspaceId, table.createdByUserId],
      foreignColumns: [
        workspaceMemberships.workspaceId,
        workspaceMemberships.userId,
      ],
    }).onDelete("cascade"),
    uniqueIndex("browser_recipes_flow_idx").on(
      table.workspaceId,
      table.market,
      table.site,
      table.flow
    ),
    index("browser_recipes_user_idx").on(table.createdByUserId),
    check(
      "browser_recipes_status_check",
      sql`${table.status} in ('active', 'stale')`
    ),
    check(
      "browser_recipes_flow_check",
      sql`${table.flow} ~ '^[a-z][a-z0-9_]{0,39}$'`
    ),
    check(
      "browser_recipes_counts_check",
      sql`${table.successes} >= 0 and ${table.failures} >= 0 and ${table.consecutiveFailures} >= 0`
    ),
  ]
);
