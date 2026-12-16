/**
 * The operators' alerts (decision OV13): each rule's state in each scope, what changed and when,
 * the one row that says which replica evaluated last, and the acknowledgements operators gave.
 * A scope is a code such as `market:in` or `adapter:openai`, never a person, and a value is a
 * number. Nothing here holds anything anyone wrote, and the database checks every text column
 * itself. Events and acknowledgements are kept 13 months.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** A founder's reading of one alert event: it was a fault, it was not, or they cannot tell. */
export const alertVerdicts = ["real", "false", "unsure"] as const;

/** Each rule in each scope that is firing, or is on its way to firing. A quiet one has no row. */
export const opsAlertStates = pgTable(
  "ops_alert_states",
  {
    rule: text("rule").notNull(),
    scope: text("scope").notNull(),
    firing: text("firing", { enum: ["page", "ticket"] }),
    since: instant("since"),
    pageHeldSince: instant("page_held_since"),
    ticketHeldSince: instant("ticket_held_since"),
    clearSince: instant("clear_since"),
    lastPagedAt: instant("last_paged_at"),
    value: doublePrecision("value"),
    evaluatedAt: instant("evaluated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.rule, table.scope] }),
    check(
      "ops_alert_states_rule_check",
      sql`${table.rule} ~ '^AL([1-9]|1[0-9]|2[0-2])$'`
    ),
    check(
      "ops_alert_states_scope_check",
      sql`${table.scope} ~ '^(cell|(market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$'`
    ),
    check(
      "ops_alert_states_firing_check",
      sql`${table.firing} IS NULL OR ${table.firing} IN ('page', 'ticket')`
    ),
  ]
);

/**
 * What changed: a rule fired, rose from a ticket to a page, paged again after six hours, or
 * cleared. A page's line goes to the confirmed alert list once (`mail_sent_at`); `chat_sent_at`
 * is no longer written, since pages stay out of the founders' chat (W13, ruling R6). Trace ids are random and may go in a line (the named
 * exception); nothing else that could point at anyone is here. A founder's verdict on it (real,
 * false or unsure), set by `pnpm ctl alerts verdict` on the ledger, is each rule's precision
 * (TP-VERDICT-COLUMN, decision AA2). Nothing else writes it.
 */
export const opsAlertEvents = pgTable(
  "ops_alert_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    rule: text("rule").notNull(),
    scope: text("scope").notNull(),
    kind: text("kind", {
      enum: ["fired", "escalated", "repeated", "cleared"],
    }).notNull(),
    severity: text("severity", { enum: ["page", "ticket"] }).notNull(),
    at: instant("at").notNull(),
    value: doublePrecision("value"),
    // Which percentile `value` is, for a rule that quotes more than one (AL7; OPS3-6).
    quoted: text("quoted", { enum: ["p50", "p95"] }),
    traces: jsonb("traces").$type<string[]>().default([]).notNull(),
    inhibited: boolean("inhibited").default(false).notNull(),
    chatSentAt: instant("chat_sent_at"),
    mailSentAt: instant("mail_sent_at"),
    verdict: text("verdict", { enum: alertVerdicts }),
  },
  (table) => [
    index("ops_alert_events_at_idx").on(table.at),
    index("ops_alert_events_rule_idx").on(table.rule, table.at),
    check(
      "ops_alert_events_verdict_check",
      sql`${table.verdict} IS NULL OR ${table.verdict} IN ('real', 'false', 'unsure')`
    ),
    check(
      "ops_alert_events_quoted_check",
      sql`${table.quoted} IS NULL OR ${table.quoted} IN ('p50', 'p95')`
    ),
    check(
      "ops_alert_events_rule_check",
      sql`${table.rule} ~ '^AL([1-9]|1[0-9]|2[0-2])$'`
    ),
    check(
      "ops_alert_events_scope_check",
      sql`${table.scope} ~ '^(cell|(market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$'`
    ),
    check(
      "ops_alert_events_kind_check",
      sql`${table.kind} IN ('fired', 'escalated', 'repeated', 'cleared')`
    ),
    check(
      "ops_alert_events_severity_check",
      sql`${table.severity} IN ('page', 'ticket')`
    ),
    // At most three random trace ids of 32 hex characters each: nothing else fits.
    check(
      "ops_alert_events_traces_check",
      sql`jsonb_typeof(${table.traces}) = 'array' AND jsonb_array_length(${table.traces}) <= 3 AND ${table.traces}::text ~ '^\\[("[a-f0-9]{32}"(, )?)*\\]$'`
    ),
  ]
);

/**
 * An operator's acknowledgement of one firing page (decision SQ7): which rule, in which scope,
 * which firing of it (the state's `since`), why as a code, and until when. While it holds, that
 * firing is not said again; the rule stays on. Given only by `pnpm ctl alerts ack` after its
 * `operator.alert_ack` row is on the ledger, and taken back early only by `alerts unack`, on the
 * ledger too. The actor is on the ledger, not here.
 */
export const opsAlertAcks = pgTable(
  "ops_alert_acks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    rule: text("rule").notNull(),
    scope: text("scope").notNull(),
    firingSince: instant("firing_since").notNull(),
    reason: text("reason").notNull(),
    at: instant("at").notNull(),
    until: instant("until").notNull(),
    liftedAt: instant("lifted_at"),
  },
  (table) => [
    index("ops_alert_acks_rule_idx").on(table.rule, table.scope, table.until),
    check(
      "ops_alert_acks_rule_check",
      sql`${table.rule} ~ '^AL([1-9]|1[0-9]|2[0-2])$'`
    ),
    check(
      "ops_alert_acks_scope_check",
      sql`${table.scope} ~ '^(cell|(market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$'`
    ),
    // A code, as the ledger's own reason codes are: no space fits, so no sentence does.
    check(
      "ops_alert_acks_reason_check",
      sql`${table.reason} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'`
    ),
    // An acknowledgement ends, after it starts, and within a week (`pnpm ctl alerts ack --for`).
    check(
      "ops_alert_acks_until_check",
      sql`${table.until} > ${table.at} AND ${table.until} <= ${table.at} + interval '7 days'`
    ),
  ]
);

/**
 * Which minute was last evaluated, so many replicas evaluate each minute once between them; and,
 * for the vendor account alarm, when each vendor's last "out" and "back" mails were claimed
 * (`account-out:<vendor>`, `account-back:<vendor>`, decision RAP4), so many replicas, or one
 * restarted, send each once. A vendor's code is all a row names.
 */
export const opsAlertRuns = pgTable(
  "ops_alert_runs",
  {
    job: text("job").primaryKey(),
    ranAt: instant("ran_at").notNull(),
    purgedAt: instant("purged_at"),
  },
  (table) => [
    check(
      "ops_alert_runs_job_check",
      sql`${table.job} = 'alerts' OR ${table.job} ~ '^account-(out|back):[a-z0-9][a-z0-9_.-]{0,63}$'`
    ),
  ]
);
