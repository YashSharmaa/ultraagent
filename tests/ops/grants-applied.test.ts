/**
 * The operator views' two login roles hold, on a database the migrations built, exactly what
 * `db/services/observability/grants.ts` says they may read: every table and column on the lists,
 * and nothing else (decision HKB1). The lists alone were never enough: round 3c put
 * `span_split_accounts_hour` on them (CCO5) but its migration, `0066_round_3c`, granted nothing,
 * so on every database `/ops/dashboard` answered 500 and three API views 503 ("permission denied").
 * This applies the migrations from nothing on PGlite and asks Postgres itself, so the next
 * rollup table a view reads cannot reach main without its grant.
 */
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { getTableName, isTable } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import * as schema from "@db/schema";
import { opsGrants, opsRoles } from "@db/services/observability/grants";

const pglite = new PGlite();
const database = drizzle(pglite);

const privilegeRows = z.array(
  z.object({ table_name: z.string(), column_name: z.string().nullable() })
);

/** What a role holds, as `table` for a whole table and `table.column` for one column. */
async function heldBy(role: string) {
  const whole = privilegeRows.parse(
    (
      await pglite.query(
        `SELECT table_name, NULL AS column_name FROM information_schema.role_table_grants
          WHERE grantee = $1 AND table_schema = 'public' AND privilege_type = 'SELECT'`,
        [role]
      )
    ).rows
  );
  const wholeTables = new Set(whole.map((row) => row.table_name));
  const columns = privilegeRows
    .parse(
      (
        await pglite.query(
          `SELECT table_name, column_name FROM information_schema.column_privileges
            WHERE grantee = $1 AND table_schema = 'public' AND privilege_type = 'SELECT'`,
          [role]
        )
      ).rows
    )
    .filter((row) => !wholeTables.has(row.table_name));
  return new Set([
    ...wholeTables,
    ...columns.map((row) => `${row.table_name}.${row.column_name ?? ""}`),
  ]);
}

/** Anything but SELECT, on any table, for the role. */
async function otherPrivileges(role: string) {
  return (
    await pglite.query(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = $1 AND privilege_type <> 'SELECT'`,
      [role]
    )
  ).rows;
}

function listed(key: keyof typeof opsRoles) {
  return new Set(
    opsGrants[key].flatMap((grant) =>
      grant.columns === undefined
        ? [grant.table]
        : grant.columns.map((column) => `${grant.table}.${column}`)
    )
  );
}

const sorted = (values: Iterable<string>) =>
  [...values].toSorted((left, right) => left.localeCompare(right));

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);

afterAll(async () => {
  await pglite.close();
});

describe("the operator roles on a database the migrations built", () => {
  for (const key of ["aggregate", "person"] as const) {
    const role = opsRoles[key];

    it(`gives ${role} SELECT on every table and column its list names`, async () => {
      const held = await heldBy(role);
      expect(
        sorted([...listed(key)].filter((name) => !held.has(name)))
      ).toEqual([]);
    });

    it(`gives ${role} nothing its list does not name, and nothing but SELECT`, async () => {
      const allowed = listed(key);
      expect(
        sorted([...(await heldBy(role))].filter((name) => !allowed.has(name)))
      ).toEqual([]);
      expect(await otherPrivileges(role)).toEqual([]);
    });
  }
});

/**
 * The read services the views call name their tables through the schema's own objects; each such
 * table is on a role's list, so a view cannot be built on a table no grant reaches. A writer's
 * table imported only for a type would show here too, and belongs on a list or out of the file.
 */
describe("the operator read services", () => {
  const schemaImport =
    /import\s*\{([^}]*)\}\s*from\s*"(?:@db\/schema\/|\.\.\/\.\.\/schema\/)([a-z0-9-/]+)"/gu;

  it("read only tables a role's list names", () => {
    // Every table the schema exports, by the name it is exported under.
    const tables = new Map(
      Object.entries(schema).flatMap(([name, value]) =>
        isTable(value) ? [[name, getTableName(value)] as const] : []
      )
    );
    const files = readdirSync("db/services/observability").filter((name) =>
      name.endsWith(".ts")
    );
    const granted = new Set([
      ...opsGrants.aggregate.map((grant) => grant.table),
      ...opsGrants.person.map((grant) => grant.table),
    ]);
    const read = new Set<string>();
    for (const file of files) {
      const source = readFileSync(`db/services/observability/${file}`, "utf8");
      for (const [, names = ""] of source.matchAll(schemaImport)) {
        for (const name of names.split(",")) {
          const binding = name
            .trim()
            .replace(/^type\s+/u, "")
            .split(/\s+as\s+/u)[0];
          const table = binding === undefined ? undefined : tables.get(binding);
          if (table !== undefined) read.add(table);
        }
      }
    }
    // The scan has found the tables it is about, so an empty answer below means something.
    expect(read.has("span_split_accounts_hour")).toBe(true);
    expect(sorted([...read].filter((table) => !granted.has(table)))).toEqual(
      []
    );
  });
});
