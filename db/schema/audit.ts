/**
 * The audit ledger, what a trace can be walked back through, and what things cost. Nothing
 * here can hold what a person or a model wrote: every text column is a code or a keyed hash,
 * and the database itself refuses anything else. See docs/architecture.md section 14.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  check,
  doublePrecision,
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

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** No space fits, so no sentence does. `core/audit/events.ts` holds the same pattern. */
function codeCheck(column: AnyPgColumn): SQL {
  return sql`(${column} IS NULL OR ${column} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')`;
}

/** The same pattern, for a JSON path's `like_regex` over every value in a jsonb column. */
const codePatternSource = "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$";

/**
 * Every row the ledger keeps. Append-only: a trigger refuses any update and truncate, and
 * any delete of a row that has not reached the end of its tier (migration 0022). One chain
 * per subject per tier, and a row's hash covers everything here but its own id and dedupe key.
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chainId: text("chain_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    prevHash: text("prev_hash").notNull(),
    rowHash: text("row_hash").notNull(),
    at: instant("at").notNull(),
    type: text("type").notNull(),
    tier: text("tier", { enum: ["R13", "R24", "R60"] }).notNull(),
    actorKind: text("actor_kind", {
      enum: ["user", "agent", "worker", "operator", "system"],
    }).notNull(),
    actorRef: text("actor_ref"),
    // The random id in `audit_subjects`. Once that row is gone, nothing links to a person.
    subjectRef: text("subject_ref"),
    targetKind: text("target_kind"),
    targetRef: text("target_ref"),
    market: text("market"),
    subnational: text("subnational"),
    channel: text("channel"),
    adapter: text("adapter"),
    rule: text("rule"),
    decision: text("decision"),
    effectClass: text("effect_class"),
    approvalId: text("approval_id"),
    traceId: text("trace_id"),
    policyVersion: text("policy_version"),
    reasonCode: text("reason_code"),
    itemCount: integer("item_count"),
    // A commitment to the detail row, so that row can be erased and the chain still holds.
    detailCommit: text("detail_commit"),
    dedupeKey: text("dedupe_key"),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("audit_events_chain_seq_uidx").on(table.chainId, table.seq),
    uniqueIndex("audit_events_chain_dedupe_uidx")
      .on(table.chainId, table.dedupeKey)
      .where(sql`${table.dedupeKey} IS NOT NULL`),
    index("audit_events_trace_idx").on(table.traceId),
    index("audit_events_type_at_idx").on(table.type, table.at),
    // The newest rows whatever their type, which is what an operator reads first.
    index("audit_events_at_idx").on(table.at),
    index("audit_events_expires_idx").on(table.expiresAt),
    index("audit_events_subject_idx").on(table.subjectRef, table.at),
    check(
      "audit_events_tier_check",
      sql`${table.tier} IN ('R13', 'R24', 'R60')`
    ),
    check(
      "audit_events_actor_check",
      sql`${table.actorKind} IN ('user', 'agent', 'worker', 'operator', 'system')`
    ),
    check("audit_events_seq_check", sql`${table.seq} >= 1`),
    // Nothing leaves before the shortest period anyone asked for.
    check(
      "audit_events_expiry_check",
      sql`${table.expiresAt} >= ${table.at} + interval '12 months'`
    ),
    check("audit_events_type_code_check", codeCheck(table.type)),
    check("audit_events_chain_code_check", codeCheck(table.chainId)),
    check("audit_events_actor_ref_code_check", codeCheck(table.actorRef)),
    check("audit_events_subject_ref_code_check", codeCheck(table.subjectRef)),
    check("audit_events_target_kind_code_check", codeCheck(table.targetKind)),
    check("audit_events_target_ref_code_check", codeCheck(table.targetRef)),
    check("audit_events_market_code_check", codeCheck(table.market)),
    check("audit_events_subnational_code_check", codeCheck(table.subnational)),
    check("audit_events_channel_code_check", codeCheck(table.channel)),
    check("audit_events_adapter_code_check", codeCheck(table.adapter)),
    check("audit_events_rule_code_check", codeCheck(table.rule)),
    check("audit_events_decision_code_check", codeCheck(table.decision)),
    check("audit_events_effect_code_check", codeCheck(table.effectClass)),
    check("audit_events_approval_code_check", codeCheck(table.approvalId)),
    check("audit_events_trace_code_check", codeCheck(table.traceId)),
    check("audit_events_policy_code_check", codeCheck(table.policyVersion)),
    check("audit_events_reason_code_check", codeCheck(table.reasonCode)),
    check("audit_events_commit_code_check", codeCheck(table.detailCommit)),
    check("audit_events_dedupe_code_check", codeCheck(table.dedupeKey)),
  ]
);

/**
 * Where each chain has got to, and the row writers lock to take the next place in it. Two
 * writers on one chain queue here, so neither can read the same head and fork it.
 */
export const auditChainHeads = pgTable(
  "audit_chain_heads",
  {
    chainId: text("chain_id").primaryKey(),
    tier: text("tier", { enum: ["R13", "R24", "R60"] }).notNull(),
    headSeq: bigint("head_seq", { mode: "number" }).default(0).notNull(),
    headHash: text("head_hash").notNull(),
    headAt: instant("head_at"),
    // What retention has already ended at the front of this chain.
    floorSeq: bigint("floor_seq", { mode: "number" }).default(0).notNull(),
    floorHash: text("floor_hash"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [index("audit_chain_heads_head_at_idx").on(table.headAt)]
);

/**
 * Amount, payee and the like, outside the chain, encrypted under the subject's own key and
 * deleted on erasure or at the end of its row's tier. The chained row keeps a commitment
 * made with this row's random salt, which means nothing once this row is gone.
 */
export const auditEventDetails = pgTable(
  "audit_event_details",
  {
    eventId: uuid("event_id")
      .primaryKey()
      .references(() => auditEvents.id, { onDelete: "cascade" }),
    subjectRef: text("subject_ref"),
    salt: text("salt").notNull(),
    ciphertext: text("ciphertext").notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("audit_event_details_subject_idx").on(table.subjectRef),
    index("audit_event_details_expires_idx").on(table.expiresAt),
  ]
);

/** The only link from a person to their rows. Erasure removes it, at the latest legal floor. */
export const auditSubjects = pgTable("audit_subjects", {
  subjectHash: text("subject_hash").primaryKey(),
  subjectId: uuid("subject_id").defaultRandom().notNull().unique(),
  // A keyed hash over both, so someone with the database cannot point one person at another's
  // rows, and have "what did you do?" read those out to them. See `subjectLinkOf`.
  linkProof: text("link_proof"),
  createdAt: instant("created_at").defaultNow().notNull(),
});

/**
 * Each subject's hash and data keys, wrapped by a key that is not in this database. Destroying
 * this row is what leaves their refs and details unreadable. `destroy_at` is set by erasure.
 */
export const auditSubjectKeys = pgTable(
  "audit_subject_keys",
  {
    subjectId: uuid("subject_id").primaryKey(),
    wrappedKeys: text("wrapped_keys").notNull(),
    destroyAt: instant("destroy_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [index("audit_subject_keys_destroy_idx").on(table.destroyAt)]
);

/** Each signed checkpoint. Hashes and counts, with no chain id and nothing about anyone. */
export const auditCheckpoints = pgTable("audit_checkpoints", {
  seq: bigint("seq", { mode: "number" }).primaryKey(),
  // What the signature covers. See `CheckpointVersion`. A row can only say what it was signed as.
  version: integer("version").default(1).notNull(),
  at: instant("at").notNull(),
  cell: text("cell").notNull(),
  prevHash: text("prev_hash").notNull(),
  merkleRoot: text("merkle_root").notNull(),
  chainsChanged: integer("chains_changed").notNull(),
  rowsTotal: bigint("rows_total", { mode: "number" }).notNull(),
  keyId: text("key_id").notNull(),
  signature: text("signature").notNull(),
});

/** Where a checkpoint's copy went. A row of its own, because a checkpoint never changes. */
export const auditCheckpointAnchors = pgTable("audit_checkpoint_anchors", {
  checkpointSeq: bigint("checkpoint_seq", { mode: "number" })
    .primaryKey()
    .references(() => auditCheckpoints.seq, { onDelete: "cascade" }),
  adapter: text("adapter").notNull(),
  key: text("key").notNull(),
  lockedUntil: instant("locked_until"),
  anchoredAt: instant("anchored_at").defaultNow().notNull(),
});

/**
 * Which chain heads a checkpoint covers. They stay in this database, and the root over them
 * is what leaves it, so rewriting these has to match a root nobody here can reach.
 */
export const auditCheckpointHeads = pgTable(
  "audit_checkpoint_heads",
  {
    checkpointSeq: bigint("checkpoint_seq", { mode: "number" })
      .notNull()
      .references(() => auditCheckpoints.seq, { onDelete: "cascade" }),
    chainId: text("chain_id").notNull(),
    tier: text("tier").notNull(),
    headSeq: bigint("head_seq", { mode: "number" }).notNull(),
    headHash: text("head_hash").notNull(),
    headAt: instant("head_at").notNull(),
    // Under the root from version 2, so a floor is judged against what was signed about it.
    headExpiresAt: instant("head_expires_at"),
    floorSeq: bigint("floor_seq", { mode: "number" }),
    floorHash: text("floor_hash"),
    frontExpiresAt: instant("front_expires_at"),
  },
  (table) => [
    primaryKey({ columns: [table.checkpointSeq, table.chainId] }),
    index("audit_checkpoint_heads_chain_idx").on(
      table.chainId,
      table.checkpointSeq
    ),
  ]
);

/**
 * That a person has looked at a year's referral counts, and the figures they looked at. Only these
 * are ever published: a pattern can fire on someone in no danger at all, and each time it does it
 * adds one to a number some states ask to see. Counts and an operator's name, with nobody in it.
 */
export const crisisCountReviews = pgTable(
  "crisis_count_reviews",
  {
    year: integer("year").primaryKey(),
    total: integer("total").notNull(),
    states: jsonb("states")
      .$type<
        readonly { readonly state: string; readonly referrals: number }[]
      >()
      .notNull(),
    reviewedBy: text("reviewed_by").notNull(),
    reviewedAt: instant("reviewed_at").defaultNow().notNull(),
  },
  (table) => [
    check("crisis_count_reviews_total_check", sql`${table.total} >= 0`),
  ]
);

/** Set by counsel, and it stops a purge for everyone or for one subject. See `setLegalHold`. */
export const auditLegalHolds = pgTable("audit_legal_holds", {
  id: uuid("id").defaultRandom().primaryKey(),
  // The random subject id. Null holds everything.
  subjectId: uuid("subject_id"),
  reasonCode: text("reason_code").notNull(),
  setAt: instant("set_at").defaultNow().notNull(),
  releasedAt: instant("released_at"),
});

/**
 * One row per thing we tried to say. A reply overtaken by something newer has a row too, so
 * nothing is silently lost, and every row says which inbound message it answers.
 */
export const deliveredMessages = pgTable(
  "delivered_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    turnKey: text("turn_key"),
    market: text("market"),
    channel: text("channel").notNull(),
    adapter: text("adapter"),
    providerMessageId: text("provider_message_id"),
    outcome: text("outcome", {
      enum: ["native", "degraded", "skipped", "blocked"],
    }).notNull(),
    reason: text("reason"),
    // A keyed commitment to the words, so a message can be recognised and not read.
    contentCommit: text("content_commit"),
    kind: text("kind").notNull(),
    at: instant("at").defaultNow().notNull(),
  },
  (table) => [
    index("delivered_messages_trace_idx").on(table.traceId),
    index("delivered_messages_turn_idx").on(table.turnKey),
    index("delivered_messages_provider_idx").on(
      table.channel,
      table.providerMessageId
    ),
    index("delivered_messages_at_idx").on(table.at),
    check(
      "delivered_messages_outcome_check",
      sql`${table.outcome} IN ('native', 'degraded', 'skipped', 'blocked')`
    ),
    check("delivered_messages_reason_code_check", codeCheck(table.reason)),
    check(
      "delivered_messages_commit_code_check",
      codeCheck(table.contentCommit)
    ),
    check("delivered_messages_kind_code_check", codeCheck(table.kind)),
  ]
);

/** What a turn read, as a keyed hash. The readable list exists only in the conversation. */
export const messageSources = pgTable(
  "message_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    traceId: text("trace_id").notNull(),
    toolCallId: text("tool_call_id"),
    sourceKind: text("source_kind", {
      enum: [
        "web",
        "mail",
        "calendar",
        "contacts",
        "chat",
        "notes",
        "crm",
        "memory",
        "user",
      ],
    }).notNull(),
    sourceRef: text("source_ref").notNull(),
    tainted: integer("tainted").default(0).notNull(),
    fetchedAt: instant("fetched_at").defaultNow().notNull(),
  },
  (table) => [
    index("message_sources_trace_idx").on(table.traceId),
    index("message_sources_fetched_idx").on(table.fetchedAt),
    check("message_sources_ref_code_check", codeCheck(table.sourceRef)),
    check("message_sources_call_code_check", codeCheck(table.toolCallId)),
  ]
);

/** Finished spans. Closed names, allow-listed attributes, no content. Kept 35 days. */
export const telemetrySpans = pgTable(
  "telemetry_spans",
  {
    traceId: text("trace_id").notNull(),
    spanId: text("span_id").notNull(),
    parentSpanId: text("parent_span_id"),
    name: text("name").notNull(),
    startedAt: instant("started_at").notNull(),
    durationMs: doublePrecision("duration_ms").notNull(),
    outcome: text("outcome").notNull(),
    errorTag: text("error_tag"),
    attributes: jsonb("attributes")
      .$type<Record<string, string | number | boolean>>()
      .default({})
      .notNull(),
    // When the row arrived, by the database's own clock. The minute rollup reads by this, so a
    // span that arrives late is still counted once (OV3).
    ingestedAt: instant("ingested_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.traceId, table.spanId] }),
    index("telemetry_spans_started_idx").on(table.startedAt),
    index("telemetry_spans_ingested_idx").on(table.ingestedAt),
    check("telemetry_spans_name_code_check", codeCheck(table.name)),
    check("telemetry_spans_error_code_check", codeCheck(table.errorTag)),
    // Every text an attribute holds is a code, as the sanitizer leaves it: the database refuses a
    // sentence itself, whatever wrote the row (decision IN14).
    check(
      "telemetry_spans_attributes_code_check",
      sql`NOT jsonb_path_exists(${table.attributes}, ${sql.raw(`'$.* ? (@.type() == "string" && !(@ like_regex "${codePatternSource}"))'`)})`
    ),
  ]
);

/** Each metric as it happened. Rolled up by the hour, and gone after 35 days. */
export const telemetryPoints = pgTable(
  "telemetry_points",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    value: doublePrecision("value").notNull(),
    labels: jsonb("labels")
      .$type<Record<string, string>>()
      .default({})
      .notNull(),
    at: instant("at").notNull(),
    // When the row arrived, by the database's own clock (OV3). See `telemetrySpans`.
    ingestedAt: instant("ingested_at").defaultNow().notNull(),
  },
  (table) => [
    index("telemetry_points_name_at_idx").on(table.name, table.at),
    index("telemetry_points_at_idx").on(table.at),
    index("telemetry_points_ingested_idx").on(table.ingestedAt),
    check("telemetry_points_name_code_check", codeCheck(table.name)),
    // A label is a code and nothing else, at the database too (IN14).
    check(
      "telemetry_points_labels_code_check",
      sql`NOT jsonb_path_exists(${table.labels}, ${sql.raw(`'$.* ? (@.type() != "string" || !(@ like_regex "${codePatternSource}"))'`)})`
    ),
  ]
);

/**
 * One hour of one metric on one set of labels. Kept 35 days, then carried on by the day rows in
 * `telemetry_rollups_day`; the legal counters keep theirs 5 years (OV20). p50 and p95 stay for
 * older readers, filled from the histogram, which is what a percentile over many hours reads.
 */
export const telemetryRollups = pgTable(
  "telemetry_rollups",
  {
    hour: instant("hour").notNull(),
    name: text("name").notNull(),
    labelsKey: text("labels_key").notNull(),
    labels: jsonb("labels")
      .$type<Record<string, string>>()
      .default({})
      .notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
    sum: doublePrecision("sum").notNull(),
    min: doublePrecision("min").notNull(),
    max: doublePrecision("max").notNull(),
    p50: doublePrecision("p50").notNull(),
    p95: doublePrecision("p95").notNull(),
    // A base-2 exponential histogram (`core/telemetry/histogram.ts`, OV2). A row from before
    // these columns has none, and is read from its p50 and p95 alone.
    hScale: integer("h_scale").default(3).notNull(),
    hZero: bigint("h_zero", { mode: "number" }).default(0).notNull(),
    hOffset: integer("h_offset").default(0).notNull(),
    hCounts: jsonb("h_counts").$type<number[]>().default([]).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.hour, table.name, table.labelsKey] }),
    index("telemetry_rollups_name_hour_idx").on(table.name, table.hour),
  ]
);

/**
 * One row per billed try at anything. A cost nobody could work out stays null, with the
 * reason beside it, and is never written as zero. Kept 13 months.
 */
export const costLedger = pgTable(
  "cost_ledger",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    at: instant("at").notNull(),
    traceId: text("trace_id"),
    subjectRef: text("subject_ref"),
    market: text("market").notNull(),
    port: text("port").notNull(),
    adapter: text("adapter").notNull(),
    kind: text("kind").notNull(),
    model: text("model"),
    route: text("route"),
    attempt: text("attempt"),
    inputTokens: integer("input_tokens"),
    cachedTokens: integer("cached_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    outputTokens: integer("output_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    audioSeconds: doublePrecision("audio_seconds"),
    calls: integer("calls"),
    costMicros: bigint("cost_micros", { mode: "number" }),
    unknownReason: text("unknown_reason"),
    providerResponseId: text("provider_response_id"),
    // What the call served, as a code from `core/telemetry/work.ts`, never read from anyone's
    // words (OV4, OV18); its population (OV26); and the person, under the usage purpose key, so
    // two linked channels are one person (OV27). Only `ops_person_reader` reads `person_ref`.
    work: text("work"),
    population: text("population"),
    personRef: text("person_ref"),
    // A machine's use, from the workspace round's `compute` rows (6.4).
    cpuSeconds: doublePrecision("cpu_seconds"),
    memoryGbSeconds: doublePrecision("memory_gb_seconds"),
    // The prompt registry's version set the call used, `ps-<16 hex>` (design 7), so cost, tokens
    // and the cache share per version are a group-by. Empty on a call no turn pinned a set for.
    artifactSet: text("artifact_set"),
  },
  (table) => [
    index("cost_ledger_at_idx").on(table.at),
    index("cost_ledger_subject_idx").on(table.subjectRef, table.at),
    index("cost_ledger_trace_idx").on(table.traceId),
    index("cost_ledger_person_idx").on(table.personRef, table.at),
    check("cost_ledger_work_code_check", codeCheck(table.work)),
    check("cost_ledger_population_code_check", codeCheck(table.population)),
    check(
      "cost_ledger_person_ref_check",
      sql`(${table.personRef} IS NULL OR ${table.personRef} ~ '^[a-f0-9]{16,64}$')`
    ),
    // A row knows what it cost, or says why it does not. Unknown is not zero.
    check(
      "cost_ledger_cost_or_reason_check",
      sql`(${table.costMicros} IS NOT NULL) <> (${table.unknownReason} IS NOT NULL)`
    ),
    check("cost_ledger_reason_code_check", codeCheck(table.unknownReason)),
    check("cost_ledger_model_code_check", codeCheck(table.model)),
    check(
      "cost_ledger_artifact_set_check",
      sql`(${table.artifactSet} IS NULL OR ${table.artifactSet} ~ '^ps-[0-9a-f]{16}$')`
    ),
    index("cost_ledger_artifact_set_idx").on(table.artifactSet, table.at),
  ]
);

/**
 * What a ceiling reads: one row per person per window, updated as the ledger is. `updated_at` is
 * the account's last billed call in the window, and `population` its group (OV26), so the operator
 * API's floor counts the testers and public active in a window without reading whose rows they are
 * (TP-SMALL-CELLS). A row from before the group was kept says none, and counts as nobody.
 */
export const costSpendWindows = pgTable(
  "cost_spend_windows",
  {
    subjectRef: text("subject_ref").notNull(),
    market: text("market").notNull(),
    windowStart: instant("window_start").notNull(),
    knownMicros: bigint("known_micros", { mode: "number" })
      .default(0)
      .notNull(),
    unknownCalls: integer("unknown_calls").default(0).notNull(),
    population: text("population"),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.subjectRef, table.market, table.windowStart],
    }),
    index("cost_spend_windows_start_idx").on(table.windowStart),
    check(
      "cost_spend_windows_population_code_check",
      codeCheck(table.population)
    ),
  ]
);

/**
 * How many crisis referrals went out, per US state, per day. A count and nothing else,
 * because the state reports this feeds must not hold anything that identifies a person.
 */
export const crisisReferralCounts = pgTable(
  "crisis_referral_counts",
  {
    day: text("day").notNull(),
    state: text("state").notNull(),
    market: text("market").notNull(),
    referrals: integer("referrals").default(0).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.state, table.market] }),
    check("crisis_referral_counts_state_code_check", codeCheck(table.state)),
  ]
);
