/**
 * The prompt registry's reads (design 4 and 7): the rows the cached source builds a snapshot from,
 * one artifact's changes on record, and calls per version set. `/ops` imports this module and no
 * other of the registry's, so the console reads and never writes (AGENTS.md; decision PRG13,
 * `tests/ops/read-only.test.ts`). The changes themselves are `./registry`'s, for `pnpm ctl prompt`.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type {
  ActiveRow,
  ApprovalRow,
  RegistryRows,
  VersionRow,
} from "@core/control-plane/registry/types";
import { costLedger } from "../schema/audit";
import {
  promptActive,
  promptApprovals,
  promptAudit,
  promptSets,
  promptVersions,
} from "../schema/registry";
import type { ControlPlaneDatabase } from "./control-plane";

export async function readRegistryRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>): Promise<RegistryRows> {
  const [versions, approvals, active] = await Promise.all([
    database
      .select()
      .from(promptVersions)
      .orderBy(asc(promptVersions.artifactId), asc(promptVersions.version)),
    database.select().from(promptApprovals),
    database.select().from(promptActive),
  ]);
  return {
    versions: versions.map((row): VersionRow => ({
      artifactId: row.artifactId,
      version: row.version,
      body: row.body,
      slots: row.slots,
      question: row.question ?? undefined,
      tool: row.tool ?? undefined,
      promise: row.promise,
      class: row.class,
      digest: row.digest,
      seedVersion: row.seedVersion,
      seedDigest: row.seedDigest,
      proposedBy: row.proposedBy,
      reason: row.reason,
      createdAt: row.createdAt.getTime(),
    })),
    approvals: approvals.map((row): ApprovalRow => ({
      artifactId: row.artifactId,
      version: row.version,
      approvedBy: row.approvedBy,
      solo: row.solo,
      reason: row.reason,
      at: row.at.getTime(),
    })),
    active: active.map((row): ActiveRow => ({
      artifactId: row.artifactId,
      scope: row.scope,
      mode: row.mode,
      version: row.version ?? undefined,
      killed: row.killed,
      updatedBy: row.updatedBy,
      reason: row.reason,
      updatedAt: row.updatedAt.getTime(),
    })),
  };
}

/** The changes to what serves: each is written with its `prompt_audit` row (`setPromptActive`). */
export const servingActions = ["activated", "rolled_back", "killed"] as const;

/**
 * How many changes to what serves for one artifact are on record: its activations, roll backs and
 * kills, each audited in the transaction that made it, under the writers' lock. Nothing in the
 * product updates or deletes a `prompt_audit` row, so the count only grows, and with the rows it
 * labels where in the artifact's history a page was drawn (`servingStateOf`; decisions PRG120 and
 * PRG127): a kill lifted and made again has rows that read as they did, and a count that does not.
 */
export async function servingChangesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>, artifactId: string) {
  const [row] = await database
    .select({ changes: count() })
    .from(promptAudit)
    .where(
      and(
        eq(promptAudit.artifactId, artifactId),
        inArray(promptAudit.action, [...servingActions])
      )
    );
  return row?.changes ?? 0;
}

/** Every change on record for one artifact, newest first, for `ctl prompt show` and `/ops`. */
export async function listPromptAudit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>, artifactId: string) {
  return database
    .select()
    .from(promptAudit)
    .where(eq(promptAudit.artifactId, artifactId))
    .orderBy(desc(promptAudit.createdAt))
    .limit(200);
}

/** Whose calls the per-set figures count: our own, never a tester's or the public's. */
const ownPopulations = ["founder", "synthetic"];

/**
 * Calls, tokens and what they cost per version set since a time, from the cost ledger's own rows
 * (design 7), of the founders' and synthetic calls only. Counts and sums, never words; the page
 * says "too few to compare" under 30 calls.
 */
export async function promptSetUse<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>, since: Date) {
  const rows = await database
    .select({
      set: costLedger.artifactSet,
      members: promptSets.members,
      calls: sql<string>`count(*)`,
      costMicros: sql<string | null>`sum(${costLedger.costMicros})`,
      inputTokens: sql<string | null>`sum(${costLedger.inputTokens})`,
      cachedTokens: sql<string | null>`sum(${costLedger.cachedTokens})`,
    })
    .from(costLedger)
    .leftJoin(promptSets, eq(promptSets.set, costLedger.artifactSet))
    .where(
      and(
        isNotNull(costLedger.artifactSet),
        gte(costLedger.at, since),
        // The founders' own calls and synthetic ones: no figure about a tester or the public reaches
        // a page before the operator floor covers this read (TP-SMALL-CELLS, F29).
        inArray(costLedger.population, ownPopulations)
      )
    )
    .groupBy(costLedger.artifactSet, promptSets.members)
    .orderBy(desc(sql`count(*)`))
    .limit(50);
  return rows.map((row) => ({
    set: row.set ?? "",
    members: row.members ?? [],
    calls: Number(row.calls),
    costMicros: row.costMicros === null ? undefined : Number(row.costMicros),
    inputTokens: row.inputTokens === null ? undefined : Number(row.inputTokens),
    cachedTokens:
      row.cachedTokens === null ? undefined : Number(row.cachedTokens),
  }));
}
