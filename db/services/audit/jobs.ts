/**
 * What the ledger's jobs ask of the database, bound to one handle, so whoever runs them holds
 * a plain object and never has to name the driver. Each is the same function a test calls.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { listIncidents, openIncident } from "../compliance";
import {
  anchorStanding,
  newestCheckpointAgeSeconds,
  writeCheckpoint,
} from "./checkpoint";
import type { AuditEventType } from "@core/audit/events";
import { newestSystemFacts } from "./ledger";
import type { AuditDatabase } from "./ledger";
import { retentionQueries } from "../retention-queries";
import { purgeExpiredRecords } from "./retention";
import type { RollupSettings } from "./retention";
import { newestVerify, verifyLedger } from "./verify";

/** Who opens the incident a failed verify opens. */
const verifyActor = "audit-verify";

/**
 * `rollups` is what the composition root checks codes against and merges by, so the nightly
 * catch-up drops exactly what the minute job drops (OV19). Left out, the pattern alone.
 */
export function ledgerQueries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  rollups: () => RollupSettings = () => ({})
) {
  return {
    writeCheckpoint: (input: Parameters<typeof writeCheckpoint>[1]) =>
      writeCheckpoint(database, input),
    verifyLedger: (input: Parameters<typeof verifyLedger>[1]) =>
      verifyLedger(database, input),
    purgeExpiredRecords: (
      now: number,
      keepTraces?: Parameters<typeof purgeExpiredRecords>[2]
    ) => purgeExpiredRecords(database, now, keepTraces, rollups()),
    retention: retentionQueries(database),
    newestSystemFacts: (types: readonly AuditEventType[]) =>
      newestSystemFacts(database, types),
    newestCheckpointAgeSeconds: (now: number) =>
      newestCheckpointAgeSeconds(database, now),
    anchorStanding: () => anchorStanding(database),
    newestVerify: () => newestVerify(database),
    /**
     * One that is still open says it already, so this opens nothing and returns nothing. With
     * `names`, an open one of verify's own that names every one of them says it too, so an error
     * gone since opens nothing new, and one it never named opens one that names them all.
     */
    openIncidentOnce: async (input: {
      readonly summary: string;
      readonly noticedAt: Date;
      readonly names?: readonly string[] | undefined;
    }) => {
      const incidents = await listIncidents(database);
      const { names } = input;
      const covers = (summary: string) => {
        const said = new Set(summary.split(/[^A-Za-z0-9_]+/u));
        return names?.every((name) => said.has(name)) === true;
      };
      if (
        incidents.some(
          (row) =>
            row.closedAt === null &&
            (row.summary === input.summary ||
              (row.openedBy === verifyActor && covers(row.summary)))
        )
      ) {
        return undefined;
      }
      return openIncident(database, {
        markets: [],
        noticedAt: input.noticedAt,
        summary: input.summary,
        actor: verifyActor,
      });
    },
  };
}

export type LedgerQueries = ReturnType<typeof ledgerQueries>;
