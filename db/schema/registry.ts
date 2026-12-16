/**
 * The prompt and tool registry's database layer (design 4, batch 0). A version is immutable once
 * written; an approval is one founder's; `prompt_active` says what serves where; and every change
 * writes its `prompt_audit` row, and its ledger row, in the same transaction, as
 * `control_plane_override_audit` is written beside an override. Product text and codes only: no
 * row here holds anything a person said. `session_words`, the ledger at the model's door (batch
 * 7b), holds digests alone, which give back no word.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { conversations } from "./messaging";
import type {
  QuestionTerms,
  Slots,
  ToolTerms,
} from "@core/control-plane/registry/types";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

const registryActions = [
  "proposed",
  "approved",
  "activated",
  "rolled_back",
  "killed",
] as const;

function artifactIdCheck(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[a-z-]+/[a-z0-9]([a-z0-9.-]{0,78}[a-z0-9])?$'`;
}

/** Every version a founder proposed. Never updated: a new wording is a new version. */
export const promptVersions = pgTable(
  "prompt_versions",
  {
    artifactId: text("artifact_id").notNull(),
    version: integer("version").notNull(),
    body: text("body").notNull(),
    slots: jsonb("slots").$type<Slots>().notNull(),
    question: jsonb("question").$type<QuestionTerms>(),
    tool: jsonb("tool").$type<ToolTerms>(),
    promise: jsonb("promise").$type<readonly string[]>().notNull(),
    class: text("class", {
      enum: ["tunable", "behaviour", "safety"],
    }).notNull(),
    digest: text("digest").notNull(),
    /** The seed it was proposed against: a deploy that changes its number or words retires it. */
    seedVersion: integer("seed_version").notNull(),
    seedDigest: text("seed_digest").notNull(),
    proposedBy: text("proposed_by").notNull(),
    reason: text("reason").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.version] }),
    check("prompt_versions_id_check", artifactIdCheck(table.artifactId)),
    check("prompt_versions_version_check", sql`${table.version} > 0`),
    check(
      "prompt_versions_seed_version_check",
      sql`${table.seedVersion} > 0 AND ${table.seedVersion} < ${table.version}`
    ),
    check(
      "prompt_versions_seed_digest_check",
      sql`${table.seedDigest} ~ '^pa-[0-9a-f]{16}$'`
    ),
    check(
      "prompt_versions_class_check",
      sql`${table.class} IN ('tunable', 'behaviour', 'safety')`
    ),
    check(
      "prompt_versions_digest_check",
      sql`${table.digest} ~ '^pa-[0-9a-f]{16}$'`
    ),
    check("prompt_versions_reason_check", sql`${table.reason} <> ''`),
  ]
);

/** One founder's approval of one version (the registry design's D3). `solo` is approving one's own alone. */
export const promptApprovals = pgTable(
  "prompt_approvals",
  {
    artifactId: text("artifact_id").notNull(),
    version: integer("version").notNull(),
    approvedBy: text("approved_by").notNull(),
    solo: boolean("solo").default(false).notNull(),
    reason: text("reason").notNull(),
    at: instant("at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.artifactId, table.version, table.approvedBy],
    }),
    check("prompt_approvals_reason_check", sql`${table.reason} <> ''`),
  ]
);

/**
 * What serves where (the registry design's D5). `mode` `seed` is a roll back to the seed or a kill, with no
 * version; a kill at `all` holds over every narrower scope until a founder activates again there.
 */
export const promptActive = pgTable(
  "prompt_active",
  {
    artifactId: text("artifact_id").notNull(),
    scope: text("scope").notNull(),
    mode: text("mode", { enum: ["version", "seed"] }).notNull(),
    version: integer("version"),
    killed: boolean("killed").default(false).notNull(),
    updatedBy: text("updated_by").notNull(),
    reason: text("reason").notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.scope] }),
    check("prompt_active_id_check", artifactIdCheck(table.artifactId)),
    check(
      "prompt_active_scope_check",
      sql`${table.scope} ~ '^(all|population:(founder|tester|public|synthetic)|market:[a-z][a-z0-9-]{1,30})$'`
    ),
    check(
      "prompt_active_mode_check",
      sql`(${table.mode} = 'version' AND ${table.version} IS NOT NULL AND NOT ${table.killed}) OR (${table.mode} = 'seed' AND ${table.version} IS NULL)`
    ),
    check("prompt_active_reason_check", sql`${table.reason} <> ''`),
  ]
);

/** Who did what to which artifact, and why. Written in the same transaction as the change. */
export const promptAudit = pgTable(
  "prompt_audit",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actor: text("actor").notNull(),
    action: text("action", { enum: registryActions }).notNull(),
    artifactId: text("artifact_id").notNull(),
    version: integer("version"),
    scope: text("scope"),
    reason: text("reason").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "prompt_audit_action_check",
      sql`${table.action} IN ('proposed', 'approved', 'activated', 'rolled_back', 'killed')`
    ),
    check("prompt_audit_reason_check", sql`${table.reason} <> ''`),
    index("prompt_audit_artifact_idx").on(table.artifactId, table.createdAt),
  ]
);

/**
 * Which `id@version` list a version set code stands for (design 7), so a cost row's or a span's
 * `artifact_set` can be read back as the words it used. Written once per set.
 */
export const promptSets = pgTable(
  "prompt_sets",
  {
    set: text("set").primaryKey(),
    members: jsonb("members").$type<readonly string[]>().notNull(),
    firstSeenAt: instant("first_seen_at").defaultNow().notNull(),
  },
  (table) => [
    check("prompt_sets_set_check", sql`${table.set} ~ '^ps-[0-9a-f]{16}$'`),
  ]
);

/**
 * The ledger at the model's door (registry batch 7b, design 3.6; decisions PRG246, PRG257, PRG261
 * and PRG266): the keyed digest of each paragraph the door handed a session, a person's own or one
 * no person writes into (`sessionWordsDigest`: HMAC-SHA-256 under the ledger's own key, derived from
 * `SUBJECT_HASH_KEY`, which lives outside the database), never the words, so the gate can tell a
 * text that came through the door from one a forged type carried. With its conversation, so a
 * conversation's deletion, and with it an erasure, takes it, and a stretch's forget takes each one
 * handed in that stretch; none where the session belongs to no conversation. One row per
 * conversation and digest, which the door writes again as the same row when it hands a paragraph
 * again (a recalled memory's, each turn); `seen_at` is when the door last handed it or the gate
 * last found it on a call, and the retention job takes a row `sessionLedger.keptDays` (40) after
 * that, so a session that still carries a turn keeps its digest.
 */
export const sessionWords = pgTable(
  "session_words",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "cascade",
    }),
    digest: text("digest").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    seenAt: instant("seen_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "session_words_digest_check",
      sql`${table.digest} ~ '^swk-[0-9a-f]{64}$'`
    ),
    unique("session_words_conversation_digest_key")
      .on(table.conversationId, table.digest)
      .nullsNotDistinct(),
    index("session_words_seen_idx").on(table.seenAt),
  ]
);
