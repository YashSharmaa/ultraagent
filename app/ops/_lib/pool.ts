/**
 * Where the operator API reads from (decision OV21; review finding D3). Every service connects
 * as one role with superuser power, and `RESET ROLE` undoes a `SET ROLE` for anyone, so a role
 * set inside that session protects nothing. The API logs in as roles of its own instead, each
 * with its own password and pool: `ops_reader` for every aggregate, with no SELECT on any ref
 * column, and `ops_person_reader` only for a per-person view. Each holds SELECT table by table
 * and nothing on a table that holds anyone's words (`db/services/observability/grants.ts`).
 *
 * Every read is one transaction, `READ ONLY`, with a statement timeout of 3 seconds. A
 * production server without the role's own address refuses to read at all; on a laptop, where
 * no role has been made, the app's own database stands in.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { databaseUrlSchema } from "@shared/environment/database-url";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";

/** Which login role a read runs as. */
export type OpsReader = "aggregate" | "person";

/** The fixed names, in `docs/architecture.md` section 11. */
const opsReaderVariables = {
  aggregate: "OPS_DATABASE_URL",
  person: "OPS_PERSON_DATABASE_URL",
} as const;

declare global {
  /** One pool per role per process, shared by every copy of this module a build loads. */
  var opsReadPools: Map<OpsReader, { url: string; pool: Pool }> | undefined;
}

/** The role's address is not set where it has to be. Nothing is read, and the answer is a 503. */
class OpsReaderUnavailableError extends Error {
  readonly code = "ops.reader_unavailable";

  constructor(reader: OpsReader) {
    super(`${opsReaderVariables[reader]} is not set.`);
    this.name = "OpsReaderUnavailableError";
  }
}

function addressOf(reader: OpsReader) {
  const own = readEnvironmentVariable(opsReaderVariables[reader]);
  if (own !== undefined) return databaseUrlSchema.parse(own);
  if (isProductionEnvironment()) throw new OpsReaderUnavailableError(reader);
  const local = readEnvironmentVariable("DATABASE_URL");
  if (local === undefined) throw new OpsReaderUnavailableError(reader);
  return databaseUrlSchema.parse(local);
}

function poolFor(reader: OpsReader) {
  const url = addressOf(reader);
  globalThis.opsReadPools ??= new Map();
  const pools = globalThis.opsReadPools;
  const held = pools.get(reader);
  if (held?.url === url) return held.pool;
  // The address changed under a running process: the old pool goes, quietly.
  void held?.pool.end().catch(() => undefined);
  const pool = new Pool({
    connectionString: url,
    max: reader === "aggregate" ? 4 : 2,
    idleTimeoutMillis: 30_000,
  });
  pools.set(reader, { url, pool });
  return pool;
}

/** What a read is handed: the transaction itself, so nothing in it can outlive it. */
export type OpsDatabase = Parameters<
  Parameters<NodePgDatabase["transaction"]>[0]
>[0];

/** One read, as the given role, in a read-only transaction with a statement timeout. */
export async function readAs<T>(
  reader: OpsReader,
  read: (database: OpsDatabase) => Promise<T>
): Promise<T> {
  const database = drizzle({ client: poolFor(reader) });
  return database.transaction(
    async (transaction) => {
      // A constant, never anything from a request: SET takes no parameters.
      await transaction.execute(sql`SET LOCAL statement_timeout = '3s'`);
      return read(transaction);
    },
    { accessMode: "read only" }
  );
}
