/**
 * The operator API's two login roles and exactly what each may read (decision OV21; review
 * finding D3). Each is a member of no other role, has SELECT granted table by table or column by
 * column, no default privileges, and nothing on a table that holds anyone's words or on the
 * workflow's own schema. `ops_reader` serves every aggregate and reads no ref column;
 * `ops_person_reader` serves `/accounts*`, `/traces/:id` and `/cost?by=user` and reads the refs
 * those need. The round's one migration runs `opsRoleStatements()`; a password is set on each
 * role by hand, on the host, never in a migration (`docs/deployment.md`). R11 compares these
 * lists with `information_schema` on a real Postgres.
 */

/** A table, whole or by the columns named. */
export interface Grant {
  readonly table: string;
  /** Left out, the whole table. */
  readonly columns?: readonly string[] | undefined;
}

export const opsRoles = {
  aggregate: "ops_reader",
  person: "ops_person_reader",
} as const;

/** The cost ledger's columns, less every ref and identifier. */
const costLedgerAggregate = [
  "id",
  "at",
  "market",
  "port",
  "adapter",
  "kind",
  "model",
  "route",
  "attempt",
  "work",
  "population",
  "input_tokens",
  "cached_tokens",
  "cache_write_tokens",
  "output_tokens",
  "reasoning_tokens",
  "audio_seconds",
  "calls",
  "cost_micros",
  "unknown_reason",
  "cpu_seconds",
  "memory_gb_seconds",
] as const;

/** Codes, counts, sums and histograms, with nobody on them. */
const aggregateTables: readonly Grant[] = [
  { table: "telemetry_spans" },
  { table: "telemetry_points" },
  { table: "telemetry_rollups" },
  { table: "telemetry_rollups_minute" },
  { table: "telemetry_rollups_day" },
  { table: "span_rollups_minute" },
  { table: "span_rollups_hour" },
  { table: "span_rollups_day" },
  // How many accounts were behind each split of spans in an hour: a count, no account (F29, CCO5).
  { table: "span_split_accounts_hour" },
  { table: "slo_counts_minute" },
  { table: "slo_counts_hour" },
  { table: "slo_counts_day" },
  { table: "load_15m" },
  { table: "load_daily" },
  { table: "rollup_watermarks" },
  { table: "service_instances" },
  { table: "cost_ledger", columns: costLedgerAggregate },
  // The window rows' group and last call, so a floor counts the testers and public active in a
  // window and never reads whose row it is (TP-SMALL-CELLS).
  {
    table: "cost_spend_windows",
    columns: [
      "market",
      "window_start",
      "known_micros",
      "unknown_calls",
      "population",
      "updated_at",
    ],
  },
  { table: "cost_daily" },
  { table: "cost_monthly" },
  // What the deployment pays outside any call, and the bills to reconcile against (OV5, OV6).
  { table: "fixed_costs" },
  { table: "vendor_invoices" },
  { table: "kpi_daily" },
  { table: "cohort_retention" },
  { table: "turn_cost_daily" },
  { table: "ops_alert_states" },
  { table: "ops_alert_events" },
  {
    table: "compliance_incidents",
    columns: ["id", "kind", "adapter", "noticed_at", "closed_at"],
  },
  {
    table: "rights_requests",
    columns: [
      "id",
      "kind",
      "status",
      "market",
      "opened_at",
      "due_at",
      "closed_at",
    ],
  },
  { table: "control_plane_decisions" },
  // Jobs by kind, how they ended and what they spent, never what was asked (§4's dollars per
  // finished job). `label`, `request` and `assignment` are never granted.
  {
    table: "background_tasks",
    columns: ["kind", "status", "market", "spent_micros", "finished_at"],
  },
  // The invite funnel (KPI A2): when each invite moved, by market and who issued it.
  {
    table: "beta_invites",
    columns: [
      "market",
      "issued_by",
      "issued_at",
      "held_at",
      "accepted_at",
      "revoked_at",
      "expires_at",
    ],
  },
  // The ledger's codes, never a ref or a hash. `rule` is a code the database itself holds to
  // `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$` (a rule's id, a route, or a failed verify's error codes),
  // as `reason_code` is; the overview names every error the newest verify found (OPH3, OPH52).
  {
    table: "audit_events",
    columns: [
      "id",
      "chain_id",
      "seq",
      "at",
      "type",
      "tier",
      "market",
      "adapter",
      "rule",
      "reason_code",
    ],
  },
  { table: "audit_checkpoints", columns: ["seq", "at"] },
  // Which checkpoints' copies went out, where to and when, so the overview says which are not
  // sent and which went late (OPH4, OPH30, OPH52). Never the copy's key or its claim's lock.
  {
    table: "audit_checkpoint_anchors",
    columns: ["checkpoint_seq", "adapter", "anchored_at"],
  },
];

/** Everything the aggregate role has, and the refs a per-person view needs on top. */
const personTables: readonly Grant[] = [
  ...aggregateTables.filter(
    (grant) => grant.table !== "cost_ledger" && grant.table !== "beta_invites"
  ),
  { table: "cost_ledger" },
  // The funnel's columns, and who took an invite up, so a card is found by its invite's id
  // (plan 3.8, F11). Never the code's hash or who held it.
  {
    table: "beta_invites",
    columns: [
      "id",
      "market",
      "issued_by",
      "issued_at",
      "held_at",
      "accepted_by",
      "accepted_at",
      "revoked_at",
      "expires_at",
    ],
  },
  { table: "usage_accounts" },
  { table: "usage_days" },
  // A trace's timeline: delivery codes, a keyed commitment to the words and keyed source refs.
  { table: "delivered_messages" },
  { table: "message_sources" },
];

export const opsGrants: Readonly<
  Record<keyof typeof opsRoles, readonly Grant[]>
> = {
  aggregate: aggregateTables,
  person: personTables,
};

/**
 * Tables neither role may ever read: everything that holds what a person or a model wrote, keys,
 * secrets, the vault, and the workflow's payloads. A test fails if a grant names one.
 */
export const neverGranted: ReadonlySet<string> = new Set([
  "conversation_messages",
  "conversation_turns",
  "memory_documents",
  "audit_event_details",
  "audit_subject_keys",
  "audit_subjects",
  "browser_traces",
  "made_files",
  "monitors",
  "scheduled_agent_jobs",
  "invite_names",
  "channel_profiles",
  "portal_sessions",
  "live_locations",
  "presence_points",
  "vault_entries",
  "installation_secrets",
  "user",
  "account",
  "session",
  "verification",
]);

function quoted(identifier: string) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(identifier)) {
    throw new Error("Not an identifier.");
  }
  return `"${identifier}"`;
}

/**
 * The SQL that makes both roles and grants exactly the lists above, for the round's migration.
 * The roles log in, but with no password until one is set on the host, so nothing can use them
 * before that. Run as the database's owner.
 */
export function opsRoleStatements(): readonly string[] {
  const statements: string[] = [];
  for (const key of ["aggregate", "person"] as const) {
    const role = opsRoles[key];
    statements.push(
      `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${quoted(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS; END IF; END $$`,
      `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${quoted(role)}`,
      `GRANT USAGE ON SCHEMA public TO ${quoted(role)}`
    );
    for (const grant of opsGrants[key]) {
      statements.push(
        grant.columns === undefined
          ? `GRANT SELECT ON ${quoted(grant.table)} TO ${quoted(role)}`
          : `GRANT SELECT (${grant.columns.map(quoted).join(", ")}) ON ${quoted(grant.table)} TO ${quoted(role)}`
      );
    }
  }
  return statements;
}
