/**
 * Overrides and decision rows. Every function takes its database handle, so the
 * CLI, which must not load the application environment, and the app share them.
 */
import { asc, desc, eq, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { configChangeEvents } from "@core/audit/config";
import type { OverrideEntry } from "@core/control-plane/overrides";
import type { DecisionRow, JsonValue } from "@core/control-plane/types";
import {
  controlPlaneDecisions,
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "../schema/control-plane";
import { appendAuditEvent } from "./audit/ledger";

export type ControlPlaneDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

/** Serializes writers so a validation can never race another operator's change. */
const overrideLockKey = 7_201_114;

export interface OverrideChange {
  readonly actor: string;
  readonly reason: string;
  readonly path: string;
}

/**
 * Called inside the write transaction with the rows that would result. Throwing
 * rejects the change: nothing is written, and neither is the audit row.
 */
export type OverrideValidator = (
  entries: readonly OverrideEntry[],
  existing: readonly OverrideEntry[]
) => void | Promise<void>;

/**
 * Called inside the write transaction once the change and its row are written, for a record
 * that has to stand or fall with the change. Throwing undoes all of it.
 */
export type OverrideAfterWrite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = (
  transaction: ControlPlaneDatabase<TQuery, TSchema>,
  written: { readonly previous: JsonValue | undefined }
) => Promise<void>;

/**
 * A stored override is on the ledger whoever wrote it (decision DOP1). `pnpm ctl` writes its own
 * rows as the operator; a write with none of its own (the browser holding a site that refused it,
 * a beta invite's allowlist) gets the same `config.override_set` or `_unset` rows as the system,
 * in the same transaction. Before, those two left a stored row with no ledger row, so every
 * nightly verify read it as an override put in behind the ledger's back (`override_unrecorded`)
 * and opened an incident (`openIncidentOnce`, actor `audit-verify`, no markets).
 */
function onTheLedgerAsSystem<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(change: {
  readonly path: string;
  readonly value?: JsonValue | undefined;
}): OverrideAfterWrite<TQuery, TSchema> {
  return async (transaction, { previous }) => {
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (const event of configChangeEvents({ ...change, previous })) {
      await appendAuditEvent(
        transaction,
        { ...event, actor: { kind: "system" } },
        { keyring: undefined, now: Date.now }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
}

export async function listControlPlaneOverrides<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>) {
  const rows = await database
    .select({
      path: controlPlaneOverrides.path,
      value: controlPlaneOverrides.value,
    })
    .from(controlPlaneOverrides)
    .orderBy(asc(controlPlaneOverrides.path));
  return rows satisfies readonly OverrideEntry[];
}

export async function setControlPlaneOverride<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  change: OverrideChange & { readonly value: JsonValue },
  validate: OverrideValidator,
  afterWrite?: OverrideAfterWrite<TQuery, TSchema>
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${overrideLockKey})`
    );
    const existing = await listControlPlaneOverrides(transaction);
    const previous = existing.find((entry) => entry.path === change.path);
    await validate(
      [
        ...existing.filter((entry) => entry.path !== change.path),
        { path: change.path, value: change.value },
      ],
      existing
    );

    await transaction
      .insert(controlPlaneOverrides)
      .values({
        path: change.path,
        value: change.value,
        updatedBy: change.actor,
        reason: change.reason,
      })
      .onConflictDoUpdate({
        target: controlPlaneOverrides.path,
        set: {
          value: change.value,
          updatedBy: change.actor,
          reason: change.reason,
          updatedAt: sql`now()`,
        },
      });
    await transaction.insert(controlPlaneOverrideAudit).values({
      actor: change.actor,
      action: "set",
      path: change.path,
      oldValue: previous?.value ?? null,
      newValue: change.value,
      reason: change.reason,
    });
    await (
      afterWrite ??
      onTheLedgerAsSystem<TQuery, TSchema>({
        path: change.path,
        value: change.value,
      })
    )(transaction, { previous: previous?.value });
    return { previous: previous?.value };
  });
}

export async function unsetControlPlaneOverride<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  change: OverrideChange,
  validate: OverrideValidator,
  afterWrite?: OverrideAfterWrite<TQuery, TSchema>
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${overrideLockKey})`
    );
    const existing = await listControlPlaneOverrides(transaction);
    const previous = existing.find((entry) => entry.path === change.path);
    if (!previous) return { removed: false };
    await validate(
      existing.filter((entry) => entry.path !== change.path),
      existing
    );

    await transaction
      .delete(controlPlaneOverrides)
      .where(eq(controlPlaneOverrides.path, change.path));
    await transaction.insert(controlPlaneOverrideAudit).values({
      actor: change.actor,
      action: "unset",
      path: change.path,
      oldValue: previous.value,
      newValue: null,
      reason: change.reason,
    });
    await (
      afterWrite ?? onTheLedgerAsSystem<TQuery, TSchema>({ path: change.path })
    )(transaction, { previous: previous.value });
    return { removed: true };
  });
}

export async function listControlPlaneAudit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>, limit = 50) {
  return database
    .select()
    .from(controlPlaneOverrideAudit)
    .orderBy(desc(controlPlaneOverrideAudit.createdAt))
    .limit(limit);
}

export async function insertControlPlaneDecisions<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  rows: readonly DecisionRow[]
) {
  if (rows.length === 0) return;
  await database.insert(controlPlaneDecisions).values(
    rows.map((row) => ({
      market: row.market,
      port: row.port,
      adapter: row.adapter,
      rule: row.rule,
      policyVersion: row.policyVersion,
      outcome: row.outcome,
      reason: row.reason,
      traceId: row.traceId,
      createdAt: row.at,
    }))
  );
}
