/**
 * Our own status page (decisions MS2 to MS8): what our checks found, a day of them per component
 * for the 90-day bars, incidents and their updates in plain words, and the people who asked to be
 * emailed about them. Nothing here is about a person but a subscriber's address, which is sealed
 * under a key the database does not hold and found again by a keyed hash.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

const severities = sql`('ok', 'degraded', 'partial', 'down')`;

/** One check of one component. Kept two days: the bars come from `status_days`. */
export const statusChecks = pgTable(
  "status_checks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    component: text("component").notNull(),
    at: instant("at").notNull(),
    severity: text("severity", {
      enum: ["ok", "degraded", "partial", "down"],
    }).notNull(),
    code: text("code").notNull(),
  },
  (table) => [
    index("status_checks_component_at_idx").on(table.component, table.at),
    check(
      "status_checks_severity_check",
      sql`${table.severity} IN ${severities}`
    ),
    check(
      "status_checks_code_check",
      sql`${table.code} ~ '^[a-z0-9_.]{1,64}$'`
    ),
  ]
);

/** A day of checks for one component, added to as each check lands. Kept 90 days. */
export const statusDays = pgTable(
  "status_days",
  {
    component: text("component").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    checks: integer("checks").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    worst: text("worst", {
      enum: ["ok", "degraded", "partial", "down"],
    })
      .notNull()
      .default("ok"),
  },
  (table) => [
    primaryKey({ columns: [table.component, table.day] }),
    check("status_days_worst_check", sql`${table.worst} IN ${severities}`),
  ]
);

export const statusIncidents = pgTable(
  "status_incidents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    components: text("components").array().notNull(),
    status: text("status", {
      enum: ["investigating", "identified", "monitoring", "resolved"],
    }).notNull(),
    impact: text("impact", {
      enum: ["degraded_performance", "partial_outage", "major_outage"],
    }).notNull(),
    /** Opened by our own checks rather than by a person. */
    automatic: boolean("automatic").notNull(),
    /** A person has posted on it, so only a person closes it (MS5). */
    touched: boolean("touched").notNull().default(false),
    openedAt: instant("opened_at").notNull(),
    movedAt: instant("moved_at").notNull(),
    resolvedAt: instant("resolved_at"),
  },
  (table) => [
    index("status_incidents_open_idx")
      .on(table.status)
      .where(sql`${table.status} <> 'resolved'`),
    index("status_incidents_opened_idx").on(table.openedAt),
    check(
      "status_incidents_status_check",
      sql`${table.status} IN ('investigating', 'identified', 'monitoring', 'resolved')`
    ),
  ]
);

/** What the timeline says, in plain words from config or from a person on the record. */
export const statusIncidentUpdates = pgTable(
  "status_incident_updates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => statusIncidents.id, { onDelete: "cascade" }),
    at: instant("at").notNull(),
    status: text("status", {
      enum: ["investigating", "identified", "monitoring", "resolved"],
    }).notNull(),
    body: text("body").notNull(),
    /** `system` for our own checks, or the operator who posted it. */
    by: text("by").notNull(),
  },
  (table) => [
    index("status_incident_updates_incident_idx").on(
      table.incidentId,
      table.at
    ),
    check(
      "status_incident_updates_body_check",
      sql`length(${table.body}) BETWEEN 1 AND 2000`
    ),
  ]
);

/**
 * Someone who asked to be emailed. `updates` is anyone from the public form, `operators` the
 * founders' alert list, added by `pnpm ctl status alerts add`. Both confirm by a link in their
 * mail before anything else is sent, and both leave with one click.
 */
export const statusSubscribers = pgTable(
  "status_subscribers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    list: text("list", { enum: ["updates", "operators"] }).notNull(),
    emailHash: text("email_hash").notNull(),
    sealedEmail: text("sealed_email").notNull(),
    /** A digest of the words they agreed to. The words are versioned config. */
    consentWording: text("consent_wording").notNull(),
    createdAt: instant("created_at").notNull(),
    /** Set when the confirmation mail went, with the hash of the token it held. */
    confirmSentAt: instant("confirm_sent_at"),
    confirmTokenHash: text("confirm_token_hash"),
    confirmedAt: instant("confirmed_at"),
  },
  (table) => [
    uniqueIndex("status_subscribers_hash_idx").on(table.list, table.emailHash),
    index("status_subscribers_unconfirmed_idx")
      .on(table.createdAt)
      .where(sql`${table.confirmedAt} IS NULL`),
    check(
      "status_subscribers_wording_check",
      sql`${table.consentWording} ~ '^[a-f0-9]{16}$'`
    ),
  ]
);

/** One update sent to one confirmed subscriber, so nobody gets the same one twice. */
export const statusNotices = pgTable(
  "status_notices",
  {
    subscriberId: uuid("subscriber_id")
      .notNull()
      .references(() => statusSubscribers.id, { onDelete: "cascade" }),
    updateId: uuid("update_id")
      .notNull()
      .references(() => statusIncidentUpdates.id, { onDelete: "cascade" }),
    sentAt: instant("sent_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.subscriberId, table.updateId] })]
);
