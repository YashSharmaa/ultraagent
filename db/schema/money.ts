/**
 * The money desk's own rows (wave 9, 9B; GAP-51; decisions MO1 to MO12). Nothing here is a copy of
 * a bank account, a statement or a mailbox: a money row is one thing with an amount that they
 * forwarded, sent, said or a statement of theirs showed, with where it came from; an invoice is one
 * they asked us to make, with its figures and its chasers. No card, no account number and no PIN is
 * ever kept, and nothing here moves money. Each names how it is forgotten (rule 8):
 * - all three go with their person (`user`), and money rows and invoices with their conversation;
 * - "forget X" takes the rows and invoices that name X (`forgetInMoneyDesk`);
 * - each row has an `expires_at` the retention batch honours: money that moved and price changes
 *   120 days after their day (a quarter's cards), a bill 30 days after it was paid or dismissed, a
 *   payee or subscription 30 days after it stopped, an invoice 400 days after it was made (a
 *   financial year and a month, for its number and its chasers; the PDF itself is theirs);
 * - all three are in "download everything" as `moneyDesk`.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { InvoiceLine, InvoiceTaxLine } from "@core/money/invoice";
import {
  moneyCurrencies,
  moneyItemKinds,
  moneyItemStatuses,
} from "@core/money/model";
import type { MoneySource } from "@core/money/model";
import { invoiceStatuses } from "@core/money/week";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

const listed = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

/** What an invoice of theirs says about them: as they gave it, for the next invoice too. */
export interface MoneySeller {
  readonly name: string;
  /** A GSTIN or an ABN, checked when it was given. */
  readonly taxId?: string | undefined;
  readonly address?: readonly string[] | undefined;
  readonly email?: string | undefined;
  /** Their own UPI ID, for the QR code their clients scan. */
  readonly upi?: string | undefined;
}

/** The newest money card in their chat: its message's key, and the day and mode it was drawn for. */
export interface MoneyCardShown {
  readonly key: string;
  readonly mode: "weekly" | "now";
  readonly today: string;
}

/** Who an invoice is for, as they named them. */
export interface MoneyClient {
  readonly name: string;
  readonly email?: string | undefined;
  readonly taxId?: string | undefined;
  readonly stateCode?: string | undefined;
}

/** Their money desk: on or off, where its card goes, and the details their invoices carry. */
export const moneyDesks = pgTable("money_desks", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** Their own chat, never a group's: the card and the reminders go here. */
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => conversations.id, { onDelete: "cascade" }),
  market: text("market").notNull(),
  subjectHash: text("subject_hash").notNull(),
  on: boolean("on").notNull().default(true),
  /** The Monday of the week whose card last went, so a card goes once a week. */
  cardWeek: date("card_week"),
  /** The newest card's message key and what it was drawn for, so a tap redraws it in place. */
  card: jsonb("card").$type<MoneyCardShown>(),
  seller: jsonb("seller").$type<MoneySeller>(),
  /** The next invoice's number in their sequence. */
  nextInvoice: integer("next_invoice").notNull().default(1),
  createdAt: instant("created_at").defaultNow().notNull(),
  updatedAt: instant("updated_at").defaultNow().notNull(),
});

/** One thing of theirs with an amount (`core/money/model.ts`). */
export const moneyItems = pgTable(
  "money_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    subjectHash: text("subject_hash").notNull(),
    kind: text("kind", { enum: moneyItemKinds }).notNull(),
    status: text("status", { enum: moneyItemStatuses })
      .notNull()
      .default("open"),
    title: text("title").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency", { enum: moneyCurrencies }).notNull(),
    previousMinor: bigint("previous_minor", { mode: "number" }),
    day: date("day"),
    everyDay: integer("every_day"),
    upi: text("upi"),
    paidDay: date("paid_day"),
    source: jsonb("source").$type<MoneySource>().notNull(),
    /** A keyed hash of what makes it the same row (`dedupeMaterial`), never words. */
    dedupeKey: text("dedupe_key").notNull(),
    /** The job that is cancelling a subscription, or that read the statement it came from. */
    taskId: text("task_id"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("money_items_user_dedupe_idx").on(
      table.userId,
      table.dedupeKey
    ),
    index("money_items_user_kind_idx").on(
      table.userId,
      table.kind,
      table.status
    ),
    index("money_items_expires_idx").on(table.expiresAt),
    check(
      "money_items_kind_check",
      sql`${table.kind} IN (${listed(moneyItemKinds)})`
    ),
    check(
      "money_items_status_check",
      sql`${table.status} IN (${listed(moneyItemStatuses)})`
    ),
    check("money_items_amount_check", sql`${table.amountMinor} >= 0`),
    check("money_items_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "money_items_every_day_check",
      sql`${table.everyDay} IS NULL OR ${table.everyDay} BETWEEN 1 AND 31`
    ),
  ]
);

/** An invoice they asked us to make: its figures, its file and its chasers. */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    subjectHash: text("subject_hash").notNull(),
    number: text("number").notNull(),
    status: text("status", { enum: invoiceStatuses }).notNull().default("made"),
    currency: text("currency", { enum: moneyCurrencies }).notNull(),
    client: jsonb("client").$type<MoneyClient>().notNull(),
    seller: jsonb("seller").$type<MoneySeller>().notNull(),
    lines: jsonb("lines").$type<readonly InvoiceLine[]>().notNull(),
    taxes: jsonb("taxes").$type<readonly InvoiceTaxLine[]>().notNull(),
    subtotalMinor: bigint("subtotal_minor", { mode: "number" }).notNull(),
    taxMinor: bigint("tax_minor", { mode: "number" }).notNull(),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
    issuedOn: date("issued_on").notNull(),
    dueOn: date("due_on").notNull(),
    paidOn: date("paid_on"),
    /** The made file it went to them as, and its bytes' sha256. */
    madeFileId: text("made_file_id"),
    fileSha256: text("file_sha256"),
    /** Chasers shown so far, the next one's moment, and a [Later] that moved it. */
    chased: integer("chased").notNull().default(0),
    nextChaseAt: instant("next_chase_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("invoices_user_number_idx").on(table.userId, table.number),
    index("invoices_user_status_idx").on(
      table.userId,
      table.status,
      table.dueOn
    ),
    index("invoices_next_chase_idx")
      .on(table.nextChaseAt)
      .where(sql`${table.nextChaseAt} IS NOT NULL`),
    index("invoices_expires_idx").on(table.expiresAt),
    check(
      "invoices_status_check",
      sql`${table.status} IN (${listed(invoiceStatuses)})`
    ),
    check("invoices_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "invoices_total_check",
      sql`${table.totalMinor} = ${table.subtotalMinor} + ${table.taxMinor}`
    ),
  ]
);
