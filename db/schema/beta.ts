/**
 * Beta invites. A row holds a hash of the code and never the code, the market it is bound to,
 * who made it and until when, and, once spent, the keyed subject hash of whoever spent it. That
 * hash is also what the market's allowlist holds, so revoking the invite can take them off it.
 * Since BG-4 it also holds a cohort's code and a window's days, and when the window's two lines
 * went (decisions TV3 to TV5). Nothing about the tester beyond that hash is here. See decision LB2.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const betaInvites = pgTable(
  "beta_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    market: text("market").notNull(),
    codeHash: text("code_hash").notNull().unique(),
    /** An operator's name from `pnpm ctl`, or `founder:<subject hash>` from `/invite`. */
    issuedBy: text("issued_by").notNull(),
    issuedAt: instant("issued_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
    /** Someone opened the link before their number was known. Only a hash, and only theirs. */
    heldBy: text("held_by"),
    heldAt: instant("held_at"),
    acceptedBy: text("accepted_by"),
    acceptedAt: instant("accepted_at"),
    revokedAt: instant("revoked_at"),
    revokedBy: text("revoked_by"),
    /** A content-free label, so counts and wording can follow it (P2; TV3): `betaCohorts`, or none. */
    cohort: text("cohort"),
    /** Days of access from the day it is spent (P3; TV4), or none for access with no end. */
    windowDays: integer("window_days"),
    /** When the window's heads-up and its last day's line went, so each goes once (TV5). */
    noticedSoonAt: instant("noticed_soon_at"),
    noticedLastAt: instant("noticed_last_at"),
    /**
     * A place the founders gave a waitlist entry (FD2, CBT7): the waitlist's own keyed hash of the
     * number, so the person's own message proving that number spends it, and no code is ever
     * handed out. NULL on an invite made by code.
     */
    numberHash: text("number_hash"),
    /**
     * A place in the market of places alone (CBA1): the market the person's own number places them
     * in, which their seat names once it is spent, so the gate can turn them away when that market
     * comes off the list or is held (CBA3), and the ledger says where they are from. NULL for a
     * place in their own market and for an invite by code.
     */
    seatedFrom: text("seated_from"),
    /**
     * Each place's own terms (decision CBA12), set by `pnpm ctl beta accept --as founder` and
     * `pnpm ctl beta set`, copied into the market's `beta.terms` as it is spent: `founder` spends the
     * market's effective day and has no window, never an operator's powers; a day of its own in
     * micro-dollars, never above the market's; features off for this tester alone; and paused.
     */
    level: text("level").notNull().default("tester"),
    dayMicros: integer("day_micros"),
    featuresOff: text("features_off").array(),
    pausedAt: instant("paused_at"),
  },
  (table) => [
    index("beta_invites_market_idx").on(table.market),
    index("beta_invites_held_idx").on(table.heldBy),
    index("beta_invites_number_idx").on(table.numberHash),
    check(
      "beta_invites_code_hash_check",
      sql`${table.codeHash} ~ '^[a-f0-9]{64}$'`
    ),
    check(
      "beta_invites_subject_check",
      sql`(${table.heldBy} is null or ${table.heldBy} ~ '^[a-f0-9]{16,64}$') and (${table.acceptedBy} is null or ${table.acceptedBy} ~ '^[a-f0-9]{16,64}$')`
    ),
    check(
      "beta_invites_expiry_check",
      sql`${table.expiresAt} > ${table.issuedAt}`
    ),
    // A code from a closed list, never a word about anyone (OV18).
    check(
      "beta_invites_cohort_check",
      sql`${table.cohort} is null or ${table.cohort} in ('investor', 'business', 'everyday')`
    ),
    check(
      "beta_invites_number_check",
      sql`${table.numberHash} is null or ${table.numberHash} ~ '^[a-f0-9]{32,64}$'`
    ),
    check(
      "beta_invites_level_check",
      sql`${table.level} in ('tester', 'founder')`
    ),
    check(
      "beta_invites_day_check",
      sql`${table.dayMicros} is null or ${table.dayMicros} between 100000 and 100000000`
    ),
    check(
      "beta_invites_seated_from_check",
      sql`${table.seatedFrom} is null or ${table.seatedFrom} ~ '^[a-z][a-z0-9-]*$'`
    ),
    check(
      "beta_invites_window_check",
      sql`${table.windowDays} is null or ${table.windowDays} between 1 and 90`
    ),
  ]
);
