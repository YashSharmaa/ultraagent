/**
 * Sign-offs and incidents. Every function takes its database handle, as the control plane's
 * do, so `pnpm ctl` can use them without loading the application environment. Each write
 * leaves its audit row in the same transaction, so neither can exist without the other.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Signoff } from "@core/compliance/ladder";
import { complianceIncidents, complianceSignoffs } from "../schema/compliance";
import { controlPlaneOverrideAudit } from "../schema/control-plane";
import { checkpointSignatureValid, signCheckpoint } from "./audit/keys";
import type { AuditKeyring } from "./audit/keys";
import type { ControlPlaneDatabase } from "./control-plane";

/** Serializes writers on one obligation with whoever else is writing control-plane rows. */
const signoffLockKey = 7_201_115;

/**
 * What else has to stand or fall with the write, such as its row on the ledger. Throwing
 * undoes all of it, as `OverrideAfterWrite` does for a change to the plane.
 */
export type ComplianceAfterWrite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = (
  transaction: ControlPlaneDatabase<TQuery, TSchema>,
  written: { readonly id: string }
) => Promise<void>;

type SignedFields = Pick<
  typeof complianceSignoffs.$inferSelect,
  "obligation" | "signedBy" | "evidence" | "expiresOn" | "recordedBy"
>;

/** Exactly what a signature covers. A prefix of its own, so nothing else can pass as one. */
function signoffText(row: SignedFields) {
  return JSON.stringify([
    "signoff",
    1,
    row.obligation,
    row.signedBy,
    row.evidence,
    row.expiresOn,
    row.recordedBy,
  ]);
}

/** A row as `pnpm ctl signoff` writes it. Throws where there is no signing key to hand. */
export function signedSignoffRow(keyring: AuditKeyring, fields: SignedFields) {
  return { ...fields, signature: signCheckpoint(keyring, signoffText(fields)) };
}

/** Whether this row is what someone holding the ledger's signing key recorded. */
export function signoffSignatureValid(
  keyring: AuditKeyring | undefined,
  row: SignedFields & { readonly signature: string | null }
) {
  return (
    keyring !== undefined &&
    row.signature !== null &&
    checkpointSignatureValid(keyring, signoffText(row), row.signature)
  );
}

/**
 * The sign-offs nobody has withdrawn and that really were recorded, for the ladder. Expired ones
 * it ignores by itself. A sign-off is what lets a market open, so a row with no good signature
 * opens nothing, whoever put it there: a plain INSERT is not someone signing anything. With no
 * key here to check them, nothing counts, and that is the safe way round for a market.
 */
export async function listSignoffs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  keyring: AuditKeyring | undefined
): Promise<readonly Signoff[]> {
  const rows = await database
    .select()
    .from(complianceSignoffs)
    .where(isNull(complianceSignoffs.revokedAt));
  return rows
    .filter((row) => signoffSignatureValid(keyring, row))
    .map((row) => ({
      obligation: row.obligation,
      by: row.signedBy,
      evidence: row.evidence,
      expiresOn: row.expiresOn,
    }));
}

export async function recordSignoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: Signoff & {
    readonly actor: string;
    readonly reason: string;
    /** The ledger's keys. One with no signing key cannot record what opens a market. */
    readonly keyring: AuditKeyring;
  },
  afterWrite?: ComplianceAfterWrite<TQuery, TSchema>
) {
  const row = signedSignoffRow(input.keyring, {
    obligation: input.obligation,
    signedBy: input.by,
    evidence: input.evidence,
    expiresOn: input.expiresOn,
    recordedBy: input.actor,
  });
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${signoffLockKey})`
    );
    const [written] = await transaction
      .insert(complianceSignoffs)
      .values(row)
      .returning({ id: complianceSignoffs.id });
    if (!written) throw new Error("The sign-off was not stored.");
    await transaction.insert(controlPlaneOverrideAudit).values({
      actor: input.actor,
      action: "signoff",
      path: `signoffs.${input.obligation}`,
      oldValue: null,
      newValue: {
        by: input.by,
        evidence: input.evidence,
        expiresOn: input.expiresOn,
      },
      reason: input.reason,
    });
    await afterWrite?.(transaction, written);
    return written;
  });
}

/** Withdraw every sign-off on an obligation. They stay on record, marked as withdrawn. */
export async function revokeSignoffs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly obligation: string;
    readonly actor: string;
    readonly reason: string;
  },
  afterWrite?: ComplianceAfterWrite<TQuery, TSchema>
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${signoffLockKey})`
    );
    const revoked = await transaction
      .update(complianceSignoffs)
      .set({
        revokedAt: sql`now()`,
        revokedBy: input.actor,
        revokedReason: input.reason,
      })
      .where(
        and(
          eq(complianceSignoffs.obligation, input.obligation),
          isNull(complianceSignoffs.revokedAt)
        )
      )
      .returning({ id: complianceSignoffs.id });
    if (revoked.length > 0) {
      await transaction.insert(controlPlaneOverrideAudit).values({
        actor: input.actor,
        action: "signoff_revoked",
        path: `signoffs.${input.obligation}`,
        oldValue: { rows: revoked.length },
        newValue: null,
        reason: input.reason,
      });
      const [first] = revoked;
      if (first) await afterWrite?.(transaction, first);
    }
    return { revoked: revoked.length };
  });
}

export async function openIncident<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly markets: readonly string[];
    readonly noticedAt: Date;
    readonly summary: string;
    readonly actor: string;
  },
  afterWrite?: ComplianceAfterWrite<TQuery, TSchema>
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .insert(complianceIncidents)
      .values({
        markets: input.markets,
        noticedAt: input.noticedAt,
        summary: input.summary,
        openedBy: input.actor,
      })
      .returning();
    if (!row) throw new Error("The incident was not stored.");
    await transaction.insert(controlPlaneOverrideAudit).values({
      actor: input.actor,
      action: "incident_opened",
      path: `incidents.${row.id}`,
      oldValue: null,
      newValue: {
        markets: [...input.markets],
        noticedAt: input.noticedAt.toISOString(),
      },
      reason: input.summary,
    });
    await afterWrite?.(transaction, row);
    return row;
  });
}

/**
 * A vendor says this account has run out of credit, or that its key no longer works. Every model
 * on that account is down, so an operator has to hear about it at once and nobody's data is
 * involved, so no regime's clock runs. One open per adapter, and only the first says anything.
 */
export async function openVendorAccountIncident<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly adapter: string;
    readonly market: string;
    readonly noticedAt: Date;
  }
) {
  const [row] = await database
    .insert(complianceIncidents)
    .values({
      kind: "vendor_account",
      adapter: input.adapter,
      markets: [input.market],
      noticedAt: input.noticedAt,
      summary: `${input.adapter} refused this account: its credit has run out or its key no longer works. Nothing on it can answer until that is fixed. Failover goes to another vendor only where a market allows one.`,
      openedBy: "system",
    })
    .onConflictDoNothing()
    .returning({ id: complianceIncidents.id });
  return row?.id;
}

/** What `pnpm ctl doctor` has to say out loud until someone closes them. */
export async function openVendorAccountIncidents<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>) {
  return database
    .select({
      id: complianceIncidents.id,
      adapter: complianceIncidents.adapter,
      noticedAt: complianceIncidents.noticedAt,
    })
    .from(complianceIncidents)
    .where(
      and(
        eq(complianceIncidents.kind, "vendor_account"),
        isNull(complianceIncidents.closedAt)
      )
    );
}

export async function closeIncident<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly actor: string;
    readonly reason: string;
  },
  afterWrite?: ComplianceAfterWrite<TQuery, TSchema>
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .update(complianceIncidents)
      .set({
        closedAt: sql`now()`,
        closedBy: input.actor,
        closedReason: input.reason,
      })
      .where(
        and(
          eq(complianceIncidents.id, input.id),
          isNull(complianceIncidents.closedAt)
        )
      )
      .returning();
    if (!row) return undefined;
    await transaction.insert(controlPlaneOverrideAudit).values({
      actor: input.actor,
      action: "incident_closed",
      path: `incidents.${row.id}`,
      oldValue: null,
      newValue: null,
      reason: input.reason,
    });
    await afterWrite?.(transaction, row);
    return row;
  });
}

/** Someone on an incident's list was told, by a person. Nothing goes from here. */
export async function noteIncidentNotified<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly actor: string;
    readonly to: string;
    readonly reason: string;
  },
  afterWrite?: ComplianceAfterWrite<TQuery, TSchema>
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(complianceIncidents)
      .where(
        and(
          eq(complianceIncidents.id, input.id),
          isNull(complianceIncidents.closedAt)
        )
      )
      .limit(1);
    if (!row) return undefined;
    await transaction.insert(controlPlaneOverrideAudit).values({
      actor: input.actor,
      action: "incident_notified",
      path: `incidents.${row.id}`,
      oldValue: null,
      newValue: { to: input.to },
      reason: input.reason,
    });
    await afterWrite?.(transaction, row);
    return row;
  });
}

export async function listIncidents<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>) {
  return database
    .select()
    .from(complianceIncidents)
    .orderBy(desc(complianceIncidents.openedAt));
}
