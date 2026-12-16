import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

/**
 * A database connection for a short-lived process. `db/index.ts` validates the
 * whole application environment at import, which a CLI like `pnpm ctl` must not
 * need, so the caller passes the URL and closes the pool when it is done.
 */
export function connectDatabase(connectionString: string) {
  const pool = new Pool({ connectionString, max: 2 });
  return {
    database: drizzle({ client: pool }),
    close: () => pool.end(),
  };
}
