/**
 * How many accounts were behind each split of spans the operator API shows, an hour at a time
 * (F29, decision CCO5; known issue OV27): spans name nobody, so a row of 20 calls of one tool could
 * be one person's. The rollup counts the distinct accounts behind each split's testers' and public
 * spans, by market, and nothing else: no account, no trace and no word is kept, only the count.
 * Kept 35 days, as the spans it is read beside.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const spanSplitAccountsHour = pgTable(
  "span_split_accounts_hour",
  {
    bucket: timestamp("bucket", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }).notNull(),
    /** A span's name: a code. */
    name: text("name").notNull(),
    /** Which split: the dimensions it is broken down by, joined with commas. */
    split: text("split").notNull(),
    /** The split's values, joined with `|`, as the breakdown's own key reads them. */
    key: text("key").notNull(),
    /** The spans' market, or `none`. */
    market: text("market").notNull(),
    /** Distinct accounts behind the testers' and public spans of this split in this hour. */
    accounts: integer("accounts").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.bucket, table.name, table.split, table.key, table.market],
    }),
    index("span_split_accounts_hour_name_idx").on(table.name, table.bucket),
    check(
      "span_split_accounts_hour_codes_check",
      sql`${table.name} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND ${table.split} ~ '^[a-z_,]{1,120}$' AND ${table.market} ~ '^[A-Za-z0-9_-]{1,40}$' AND ${table.key} ~ '^[A-Za-z0-9_.:|/-]*$' AND char_length(${table.key}) <= 400`
    ),
    check(
      "span_split_accounts_hour_accounts_check",
      sql`${table.accounts} > 0`
    ),
  ]
);
