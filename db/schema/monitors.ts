/**
 * Monitors and standing orders (wave 4, E, decisions MN1 to MN9, AM14's filed trips and bills, and
 * wave 7's fares, slots, chasers and briefs, WT1 to WT14):
 * what to watch (`target`, checked
 * against `monitorTargetSchema` on every read), how often, until when, and what the last check saw
 * (`state`: facts and digests, never a page's words or a mail's body). `label` is the person's own
 * short name for it. A lease lets every replica sweep at once without checking one twice. It goes
 * with them on erasure through their workspace membership.
 */
import { sql } from "drizzle-orm";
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
  uuid,
} from "drizzle-orm/pg-core";
import {
  monitorAfterHit,
  monitorKinds,
  monitorOffers,
  monitorStatuses,
} from "@core/monitors/model";
import { workspaceMemberships } from "./workspaces";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const monitors = pgTable(
  "monitors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id").notNull(),
    createdByUserId: text("created_by_user_id").notNull(),
    market: text("market").notNull(),
    /** Where its alerts go: our own conversation row on a messaging channel. */
    conversationChannel: text("conversation_channel").notNull(),
    conversationId: text("conversation_id").notNull(),
    kind: text("kind", { enum: monitorKinds }).notNull(),
    label: text("label").notNull(),
    target: jsonb("target").notNull(),
    state: jsonb("state").notNull().default({}),
    /** The site it reads, for the per-site limit. Empty for mail and calendar. */
    host: text("host"),
    everyMinutes: integer("every_minutes").notNull().default(60),
    /** They said yes to checking faster than hourly. */
    fasterAgreed: boolean("faster_agreed").notNull().default(false),
    /**
     * They said to be told the moment it happens, at night too ("even if it's 3am"). Only then
     * does an alert go through quiet hours (decision NL14, the founders' D7).
     */
    atNight: boolean("at_night").notNull().default(false),
    afterHit: text("after_hit", { enum: monitorAfterHit })
      .notNull()
      .default("stop"),
    offer: text("offer", { enum: monitorOffers }).notNull().default("none"),
    status: text("status", { enum: monitorStatuses })
      .notNull()
      .default("active"),
    nextCheckAt: instant("next_check_at").notNull(),
    lastCheckedAt: instant("last_checked_at"),
    lastHitAt: instant("last_hit_at"),
    hits: integer("hits").notNull().default(0),
    failures: integer("failures").notNull().default(0),
    expiresAt: instant("expires_at").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: instant("lease_until"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "monitors_membership_fkey",
      columns: [table.workspaceId, table.createdByUserId],
      foreignColumns: [
        workspaceMemberships.workspaceId,
        workspaceMemberships.userId,
      ],
    }).onDelete("cascade"),
    index("monitors_due_idx").on(table.status, table.nextCheckAt),
    index("monitors_owner_idx").on(
      table.workspaceId,
      table.createdByUserId,
      table.status
    ),
    index("monitors_host_idx").on(table.host),
    check(
      "monitors_kind_check",
      sql`${table.kind} in ('price', 'reply', 'calendar', 'page', 'filed', 'fare', 'slot', 'brief', 'place', 'unconfirmed')`
    ),
    check(
      "monitors_status_check",
      sql`${table.status} in ('active', 'paused', 'done', 'stopped', 'expired', 'failed', 'waiting')`
    ),
    check(
      "monitors_every_check",
      sql`${table.everyMinutes} >= 15 and ${table.everyMinutes} <= 1440`
    ),
    check(
      "monitors_faster_check",
      sql`${table.everyMinutes} >= 60 or ${table.fasterAgreed}`
    ),
    check(
      "monitors_counts_check",
      sql`${table.hits} >= 0 and ${table.failures} >= 0`
    ),
    check(
      "monitors_label_check",
      sql`char_length(${table.label}) between 1 and 120`
    ),
  ]
);
