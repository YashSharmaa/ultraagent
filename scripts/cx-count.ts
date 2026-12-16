/**
 * `pnpm telemetry:cx-count --url <postgres url> [--days 7]`: CX-COUNT's estimators over a cell's
 * last days of ledger and span rows (decision IN13), in a read-only transaction, printed as counts
 * against our own codes. It writes nothing and selects no text column's contents, so it may read
 * a deployment's own database; give it the URL, since none is assumed.
 */
import { Client } from "pg";
import { z } from "zod";
import { cxCountQueries } from "./lib/cx-count.ts";

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const url = flag("--url");
const days = Number(flag("--days") ?? "7");
if (url === undefined) {
  throw new Error("Give the database: --url postgres://...");
}

const client = new Client({
  connectionString: url,
  options: "-c default_transaction_read_only=on",
});
await client.connect();
try {
  await client.query("BEGIN READ ONLY");
  for (const [name, sql] of Object.entries(cxCountQueries(days))) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One query at a time, in one transaction.
    const result = await client.query(sql);
    console.log(`\n${name}`);
    // Each row is one of our codes and its counts, nothing else.
    for (const row of z
      .array(z.record(z.string(), z.json()))
      .parse(result.rows)) {
      console.log(Object.values(row).map(String).join(" | "));
    }
  }
  await client.query("ROLLBACK");
} finally {
  await client.end();
}
