import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { JsonValue } from "@core/control-plane/types";

const overrideActions = [
  "set",
  "unset",
  "signoff",
  "signoff_revoked",
  "incident_opened",
  "incident_notified",
  "incident_closed",
] as const;
const decisionOutcomes = [
  "deny",
  "require_approval",
  "exception",
  "error",
] as const;

/** Validated overrides of config/control-plane.ts, one row per dotted path. */
export const controlPlaneOverrides = pgTable(
  "control_plane_overrides",
  {
    path: text("path").primaryKey(),
    value: jsonb("value").$type<JsonValue>().notNull(),
    updatedBy: text("updated_by").notNull(),
    reason: text("reason").notNull(),
    updatedAt: timestamp("updated_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check("control_plane_overrides_path_check", sql`${table.path} <> ''`),
    check("control_plane_overrides_reason_check", sql`${table.reason} <> ''`),
  ]
);

/** Who changed what and why. Written in the same transaction as the override. */
export const controlPlaneOverrideAudit = pgTable(
  "control_plane_override_audit",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actor: text("actor").notNull(),
    action: text("action", { enum: overrideActions }).notNull(),
    path: text("path").notNull(),
    oldValue: jsonb("old_value").$type<JsonValue>(),
    newValue: jsonb("new_value").$type<JsonValue>(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "control_plane_override_audit_action_check",
      sql`${table.action} IN ('set', 'unset', 'signoff', 'signoff_revoked', 'incident_opened', 'incident_notified', 'incident_closed')`
    ),
    check(
      "control_plane_override_audit_reason_check",
      sql`${table.reason} <> ''`
    ),
    index("control_plane_override_audit_path_idx").on(
      table.path,
      table.createdAt
    ),
  ]
);

/**
 * Each deny, approval requirement, named-exception use and adapter failure.
 * Identifiers and machine codes only: this table never holds message content.
 */
export const controlPlaneDecisions = pgTable(
  "control_plane_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    market: text("market").notNull(),
    port: text("port"),
    adapter: text("adapter"),
    rule: text("rule"),
    policyVersion: text("policy_version").notNull(),
    outcome: text("outcome", { enum: decisionOutcomes }).notNull(),
    reason: text("reason").notNull(),
    // The inbound message this decision was about, where there was one.
    traceId: text("trace_id"),
    createdAt: timestamp("created_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "control_plane_decisions_outcome_check",
      sql`${table.outcome} IN ('deny', 'require_approval', 'exception', 'error')`
    ),
    index("control_plane_decisions_market_idx").on(
      table.market,
      table.createdAt
    ),
    index("control_plane_decisions_created_idx").on(table.createdAt),
    index("control_plane_decisions_trace_idx").on(table.traceId),
  ]
);
