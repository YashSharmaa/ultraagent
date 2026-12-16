/**
 * Payments under a mandate (round two; decisions PM1 to PM14, R2X6). A mandate is what the person
 * allowed, kept as they confirmed it; a ledger row is one payment or refund, claimed once by its
 * idempotency key so a retry never charges twice (PM6); a record is a signed, chained approval
 * record, one chain per person (PM4). Every write passes the card check first, so no column here
 * can hold a card number (PM9).
 *
 * How each is forgotten: all three go with the person's account by cascade, and "forget my
 * payments" calls the book's `forget` (PM12). A payment is money that moved, kept as its record,
 * as `purchases` is.
 */
import {
  bigint,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  LedgerEntry,
  Mandate,
  SignedRecord,
} from "@core/pay-mandates/types";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const payMandates = pgTable(
  "pay_mandates",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    termsHash: text("terms_hash").notNull(),
    body: jsonb("body").$type<Mandate>().notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [index("pay_mandates_user_idx").on(table.userId)]
);

export const payLedger = pgTable(
  "pay_ledger",
  {
    idempotencyKey: text("idempotency_key").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    mandateId: text("mandate_id"),
    refundOf: text("refund_of"),
    state: text("state").notNull(),
    body: jsonb("body").$type<LedgerEntry>().notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("pay_ledger_mandate_idx").on(table.mandateId, table.createdAt),
    index("pay_ledger_user_idx").on(table.userId),
  ]
);

export const payRecords = pgTable(
  "pay_records",
  {
    hash: text("hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Its place in the person's chain; unique, so two writers cannot fork it. */
    seq: bigint("seq", { mode: "number" }).notNull(),
    keyId: text("key_id").notNull(),
    signature: text("signature").notNull(),
    record: jsonb("record").$type<SignedRecord["record"]>().notNull(),
    /**
     * The same approval in AP2's own form, an SD-JWT signed by itself (P6): kept beside the record,
     * not inside it, so the record's hash and signature stay what they were. Empty on a record from
     * before P6, and on one with no AP2 form.
     */
    ap2: text("ap2"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("pay_records_user_seq_idx").on(table.userId, table.seq),
  ]
);
