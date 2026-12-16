/**
 * The rows in `schema/money.ts` (9B; decisions MO1 to MO12). A money row is kept once however often
 * it comes in, by a hash of what makes it the same row; a weekly card is claimed for its week, so two
 * replicas or a retry never send it twice; an invoice's number is taken from their own sequence in
 * one statement, so two invoices made at once never share one. Nothing here holds a card, an account
 * number or a PIN.
 */
import { createHash } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { MoneyDeskConfig } from "@core/control-plane/money";
import { forgetMatch } from "@core/memory/edits";
import type { DeskForgotten } from "@core/memory/edits";
import { expiryOf } from "@core/money/model";
import type {
  MoneyCurrency,
  MoneyItemKind,
  MoneyItemStatus,
  MoneyItemView,
  MoneySource,
} from "@core/money/model";
import { dedupeMaterial } from "@core/money/model";
import type { InvoiceLine, InvoiceTaxLine } from "@core/money/invoice";
import type { InvoiceStatus, InvoiceView } from "@core/money/week";
import { db } from "@db";
import { invoices, moneyDesks, moneyItems } from "@db/schema/money";
import type {
  MoneyCardShown,
  MoneyClient,
  MoneySeller,
} from "@db/schema/money";

const dayMs = 86_400_000;

export type MoneyDeskRow = typeof moneyDesks.$inferSelect;
export type MoneyItemRow = typeof moneyItems.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;

/** The row as the card and the tools read it. */
export function itemView(row: MoneyItemRow): MoneyItemView {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    title: row.title,
    amountMinor: row.amountMinor,
    currency: row.currency,
    previousMinor: row.previousMinor ?? undefined,
    day: row.day ?? undefined,
    everyDay: row.everyDay ?? undefined,
    upi: row.upi ?? undefined,
    paidDay: row.paidDay ?? undefined,
    source: row.source,
  };
}

export function invoiceView(row: InvoiceRow): InvoiceView {
  return {
    id: row.id,
    number: row.number,
    client: row.client.name,
    totalMinor: row.totalMinor,
    currency: row.currency,
    issuedOn: row.issuedOn,
    dueOn: row.dueOn,
    status: row.status,
  };
}

// The desk ------------------------------------------------------------------------------------

export async function moneyDeskOf(userId: string) {
  const [row] = await db
    .select()
    .from(moneyDesks)
    .where(eq(moneyDesks.userId, userId))
    .limit(1);
  return row;
}

/** Turns the desk on in their own chat, or keeps it on there; their details are kept as they were. */
export async function turnOnMoneyDesk(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
}) {
  const [row] = await db
    .insert(moneyDesks)
    .values({ ...input, on: true })
    .onConflictDoUpdate({
      target: moneyDesks.userId,
      set: {
        on: true,
        conversationId: input.conversationId,
        market: input.market,
        subjectHash: input.subjectHash,
        updatedAt: new Date(),
      },
    })
    .returning();
  return row;
}

/**
 * Their desk's row, made off where there is none: their invoices' numbering and details live on
 * it, and making an invoice does not start a weekly card nobody asked for.
 */
export async function ensureMoneyDesk(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
}) {
  await db
    .insert(moneyDesks)
    .values({ ...input, on: false })
    .onConflictDoNothing({ target: moneyDesks.userId });
  return moneyDeskOf(input.userId);
}

export async function turnOffMoneyDesk(userId: string) {
  await db
    .update(moneyDesks)
    .set({ on: false, updatedAt: new Date() })
    .where(eq(moneyDesks.userId, userId));
}

/** The card just shown, so a tap on it redraws that card in place. */
export async function noteCardShown(userId: string, card: MoneyCardShown) {
  await db
    .update(moneyDesks)
    .set({ card, updatedAt: new Date() })
    .where(eq(moneyDesks.userId, userId));
}

export async function setSeller(userId: string, seller: MoneySeller) {
  await db
    .update(moneyDesks)
    .set({ seller, updatedAt: new Date() })
    .where(eq(moneyDesks.userId, userId));
}

/** Their next invoice number in their sequence, taken in one statement. */
export async function takeInvoiceSequence(userId: string) {
  const [row] = await db
    .update(moneyDesks)
    .set({
      nextInvoice: sql`${moneyDesks.nextInvoice} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(moneyDesks.userId, userId))
    .returning({ taken: sql<number>`${moneyDesks.nextInvoice} - 1` });
  return row?.taken;
}

/**
 * Desks that are on and whose card has not gone for this Monday: the sweep's candidates, every
 * one of them, a page at a time. One page alone let a few desks whose Monday had not come where
 * they are hold the rest back (finding 134).
 */
export async function desksWithCardDue(monday: string, page = 500) {
  const found: (typeof moneyDesks.$inferSelect)[] = [];
  for (;;) {
    const last = found.at(-1);
    // oxlint-disable-next-line eslint/no-await-in-loop -- Pages follow one another by their key.
    const rows = await db
      .select()
      .from(moneyDesks)
      .where(
        and(
          eq(moneyDesks.on, true),
          or(
            sql`${moneyDesks.cardWeek} IS NULL`,
            lt(moneyDesks.cardWeek, monday)
          ),
          last === undefined
            ? undefined
            : sql`(${moneyDesks.updatedAt}, ${moneyDesks.userId}) > (${last.updatedAt}, ${last.userId})`
        )
      )
      .orderBy(asc(moneyDesks.updatedAt), asc(moneyDesks.userId))
      .limit(page);
    found.push(...rows);
    if (rows.length < page) return found;
  }
}

/** Claims this week's card for a desk: true once, for one caller, however many try. */
export async function claimCardWeek(userId: string, monday: string) {
  const claimed = await db
    .update(moneyDesks)
    .set({ cardWeek: monday })
    .where(
      and(
        eq(moneyDesks.userId, userId),
        or(sql`${moneyDesks.cardWeek} IS NULL`, lt(moneyDesks.cardWeek, monday))
      )
    )
    .returning({ userId: moneyDesks.userId });
  return claimed.length === 1;
}

/** Gives a claimed week back, when its card could not go. */
export async function releaseCardWeek(
  userId: string,
  monday: string,
  before: string | null
) {
  await db
    .update(moneyDesks)
    .set({ cardWeek: before })
    .where(and(eq(moneyDesks.userId, userId), eq(moneyDesks.cardWeek, monday)));
}

// Money rows ----------------------------------------------------------------------------------

/** How long each kind of row is kept, from the config's `keepDays`. */
export type MoneyKeepDays = MoneyDeskConfig["keepDays"];

function dedupeKeyOf(userId: string, material: string) {
  return createHash("sha256")
    .update(`${userId}\u0000${material}`)
    .digest("hex");
}

export interface NewMoneyItem {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly kind: MoneyItemKind;
  readonly title: string;
  readonly amountMinor: number;
  readonly currency: MoneyCurrency;
  readonly previousMinor?: number | undefined;
  readonly day?: string | undefined;
  readonly everyDay?: number | undefined;
  readonly upi?: string | undefined;
  readonly source: MoneySource;
  readonly taskId?: string | undefined;
}

/**
 * Keeps a row once: the same bank alert forwarded twice, or a statement read again, is the row it
 * was. A payee set again takes the new amount, day and UPI ID; a subscription seen again keeps its
 * newest charge. Returns the row and whether it was new.
 */
export async function keepMoneyItem(
  input: NewMoneyItem,
  keep: MoneyKeepDays,
  now = Date.now()
) {
  const dedupeKey = dedupeKeyOf(input.userId, dedupeMaterial(input));
  const values = {
    userId: input.userId,
    conversationId: input.conversationId,
    market: input.market,
    subjectHash: input.subjectHash,
    kind: input.kind,
    status: "open" as const,
    title: input.title.slice(0, 120),
    amountMinor: input.amountMinor,
    currency: input.currency,
    previousMinor: input.previousMinor ?? null,
    day: input.day ?? null,
    everyDay: input.everyDay ?? null,
    upi: input.upi ?? null,
    source: input.source,
    dedupeKey,
    taskId: input.taskId ?? null,
    expiresAt: expiryOf(
      { kind: input.kind, status: "open", day: input.day, now },
      keep
    ),
  };
  const [inserted] = await db
    .insert(moneyItems)
    .values(values)
    .onConflictDoNothing({ target: [moneyItems.userId, moneyItems.dedupeKey] })
    .returning();
  if (inserted) return { row: inserted, kept: true as const };
  const [existing] = await db
    .select()
    .from(moneyItems)
    .where(
      and(
        eq(moneyItems.userId, input.userId),
        eq(moneyItems.dedupeKey, dedupeKey)
      )
    )
    .limit(1);
  if (!existing) return undefined;
  // A payee or a subscription moves on with what it says now; anything else stays as it came.
  if (input.kind === "payee" || input.kind === "subscription") {
    const [moved] = await db
      .update(moneyItems)
      .set({
        amountMinor: input.amountMinor,
        day: input.day ?? existing.day,
        everyDay: input.everyDay ?? existing.everyDay,
        upi: input.upi ?? existing.upi,
        source: input.source,
        status:
          existing.status === "stopped" || existing.status === "cancelled"
            ? "open"
            : existing.status,
        updatedAt: new Date(now),
        expiresAt: values.expiresAt,
      })
      .where(eq(moneyItems.id, existing.id))
      .returning();
    return { row: moved ?? existing, kept: false as const };
  }
  return { row: existing, kept: false as const };
}

export async function moneyItemOf(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(moneyItems)
    .where(and(eq(moneyItems.userId, userId), eq(moneyItems.id, id)))
    .limit(1);
  return row;
}

/** What went out or came in: a card shows only those of its own week. */
const flowKinds: readonly MoneyItemKind[] = ["spent", "received"];

/**
 * Their rows not let go, newest first, every one (decision XJ3). Given a card's window, the spends
 * and payments in come only from its days, with each bill, payee, subscription and price change:
 * exactly what the card can show, with no cap. The newest 500 were read before, so a week of 520
 * spends drew a card ₹21.90 below its ledger.
 */
export async function moneyItemsOf(
  userId: string,
  now = Date.now(),
  window?: { readonly from: string; readonly to: string }
) {
  const live = and(
    eq(moneyItems.userId, userId),
    sql`${moneyItems.expiresAt} > ${new Date(now)}`
  );
  return db
    .select()
    .from(moneyItems)
    .where(
      window === undefined
        ? live
        : and(
            live,
            or(
              notInArray(moneyItems.kind, [...flowKinds]),
              and(
                gte(moneyItems.day, window.from),
                lte(moneyItems.day, window.to)
              )
            )
          )
    )
    .orderBy(desc(moneyItems.createdAt));
}

/** Their rows of these kinds not let go, newest first: a subscription to cancel, by its name. */
export async function moneyItemsOfKinds(
  userId: string,
  kinds: readonly MoneyItemKind[],
  now = Date.now()
) {
  return db
    .select()
    .from(moneyItems)
    .where(
      and(
        eq(moneyItems.userId, userId),
        inArray(moneyItems.kind, [...kinds]),
        sql`${moneyItems.expiresAt} > ${new Date(now)}`
      )
    )
    .orderBy(desc(moneyItems.createdAt));
}

/** A row's new standing: paid on a day, dismissed, stopped, a cancel under way or done. */
export async function setMoneyItemStatus(
  userId: string,
  id: string,
  change: {
    readonly status: MoneyItemStatus;
    readonly paidDay?: string | undefined;
    readonly taskId?: string | undefined;
  },
  keep: MoneyKeepDays,
  now = Date.now()
) {
  const row = await moneyItemOf(userId, id);
  if (!row) return undefined;
  // A payee paid this month stays open for the next; anything else takes the new standing.
  const status =
    row.kind === "payee" && change.status === "paid" ? "open" : change.status;
  const [changed] = await db
    .update(moneyItems)
    .set({
      status,
      paidDay: change.paidDay ?? row.paidDay,
      taskId: change.taskId ?? row.taskId,
      updatedAt: new Date(now),
      expiresAt: expiryOf(
        { kind: row.kind, status, day: row.day ?? undefined, now },
        keep
      ),
    })
    .where(and(eq(moneyItems.userId, userId), eq(moneyItems.id, id)))
    .returning();
  return changed;
}

/** Every money row that matches, a page at a time by (updatedAt, id), so none is left past a page. */
async function everyItem(where: SQL | undefined, page: number) {
  const found: (typeof moneyItems.$inferSelect)[] = [];
  for (;;) {
    const last = found.at(-1);
    // oxlint-disable-next-line eslint/no-await-in-loop -- Pages follow one another by their key.
    const rows = await db
      .select()
      .from(moneyItems)
      .where(
        and(
          where,
          last === undefined
            ? undefined
            : sql`(${moneyItems.updatedAt}, ${moneyItems.id}) > (${last.updatedAt}, ${last.id})`
        )
      )
      .orderBy(asc(moneyItems.updatedAt), asc(moneyItems.id))
      .limit(page);
    found.push(...rows);
    if (rows.length < page) return found;
  }
}

/**
 * Open payees whose day it may be, across everyone: the sweep reads each person's clock. Every
 * one, a page at a time: the 501st payee is reminded too (finding 134).
 */
export async function openPayees(page = 500) {
  return everyItem(
    and(
      eq(moneyItems.kind, "payee"),
      eq(moneyItems.status, "open"),
      isNotNull(moneyItems.everyDay)
    ),
    page
  );
}

/**
 * Subscriptions whose cancel a browser job has under way: every one, or only those of these jobs
 * (finding 134: a cancel past the first hundred was never noted pressed).
 */
export async function cancelsUnderWay(taskIds?: readonly string[], page = 500) {
  if (taskIds?.length === 0) return [];
  return everyItem(
    and(
      eq(moneyItems.status, "cancel_asked"),
      taskIds === undefined
        ? isNotNull(moneyItems.taskId)
        : inArray(moneyItems.taskId, [...taskIds])
    ),
    page
  );
}

// Invoices ------------------------------------------------------------------------------------

export interface NewInvoice {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly number: string;
  readonly currency: MoneyCurrency;
  readonly client: MoneyClient;
  readonly seller: MoneySeller;
  readonly lines: readonly InvoiceLine[];
  readonly taxes: readonly InvoiceTaxLine[];
  readonly subtotalMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
  readonly issuedOn: string;
  readonly dueOn: string;
  readonly madeFileId?: string | undefined;
  readonly fileSha256?: string | undefined;
  readonly nextChaseAt?: Date | undefined;
}

export async function keepInvoice(
  input: NewInvoice,
  keep: MoneyKeepDays,
  now = Date.now()
) {
  const [row] = await db
    .insert(invoices)
    .values({
      ...input,
      madeFileId: input.madeFileId ?? null,
      fileSha256: input.fileSha256 ?? null,
      nextChaseAt: input.nextChaseAt ?? null,
      expiresAt: new Date(now + keep.invoice * dayMs),
    })
    .onConflictDoNothing({ target: [invoices.userId, invoices.number] })
    .returning();
  return row;
}

export async function invoiceOf(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.userId, userId), eq(invoices.id, id)))
    .limit(1);
  return row;
}

export async function invoiceByNumber(userId: string, number: string) {
  const [row] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.userId, userId), eq(invoices.number, number)))
    .limit(1);
  return row;
}

export async function invoicesOf(userId: string, now = Date.now()) {
  return db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.userId, userId),
        sql`${invoices.expiresAt} > ${new Date(now)}`
      )
    )
    .orderBy(desc(invoices.issuedOn), desc(invoices.number))
    .limit(200);
}

export async function setInvoiceStatus(
  userId: string,
  id: string,
  change: {
    readonly status: InvoiceStatus;
    readonly paidOn?: string | undefined;
  }
) {
  const set: Partial<typeof invoices.$inferInsert> = {
    status: change.status,
    paidOn: change.paidOn ?? null,
    updatedAt: new Date(),
  };
  // Paid or cancelled, it is chased no more.
  if (change.status === "paid" || change.status === "cancelled") {
    set.nextChaseAt = null;
  }
  const [row] = await db
    .update(invoices)
    .set(set)
    .where(and(eq(invoices.userId, userId), eq(invoices.id, id)))
    .returning();
  return row;
}

/** Invoices whose chaser is due, across everyone, oldest first. */
export async function invoicesToChase(now: number, limit = 50) {
  return db
    .select()
    .from(invoices)
    .where(
      and(
        inArray(invoices.status, ["made", "sent"]),
        isNotNull(invoices.nextChaseAt),
        lte(invoices.nextChaseAt, new Date(now))
      )
    )
    .orderBy(asc(invoices.nextChaseAt))
    .limit(limit);
}

/**
 * Takes a due chaser for one caller: moves its moment on (or ends it) in one statement only where
 * it is still the one that was due, so a retry or another replica never shows it twice.
 */
export async function claimChase(
  id: string,
  due: Date,
  next: Date | undefined,
  chased: number
) {
  const claimed = await db
    .update(invoices)
    .set({ chased, nextChaseAt: next ?? null, updatedAt: new Date() })
    .where(and(eq(invoices.id, id), eq(invoices.nextChaseAt, due)))
    .returning({ id: invoices.id });
  return claimed.length === 1;
}

/** A [Later] tap: the next chaser on that day instead. */
export async function snoozeChase(userId: string, id: string, at: Date) {
  await db
    .update(invoices)
    .set({ nextChaseAt: at, updatedAt: new Date() })
    .where(and(eq(invoices.userId, userId), eq(invoices.id, id)));
}

// Rights: forgetting, export, retention -------------------------------------------------------

/** "Forget X": every row and invoice that names X, in its title, its source or its client. */
export async function forgetInMoneyDesk(
  userId: string,
  words: readonly string[]
): Promise<DeskForgotten> {
  if (words.length === 0) return { deleted: 0, substringOnly: 0 };
  // A row goes when it names it as a word: "forget Sam" never takes the Samsung EMI (ON-FORGET-STORES).
  let substringOnly = 0;
  const names = (...texts: (string | null | undefined)[]) => {
    const match = forgetMatch(texts, words);
    if (match === "substring") substringOnly += 1;
    return match === "word";
  };
  const rows = await db
    .select({
      id: moneyItems.id,
      title: moneyItems.title,
      upi: moneyItems.upi,
      source: moneyItems.source,
    })
    .from(moneyItems)
    .where(eq(moneyItems.userId, userId));
  const doomedRows = rows
    .filter((row) =>
      names(row.title, row.upi, row.source.text, row.source.file)
    )
    .map((row) => row.id);
  const bills = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      client: invoices.client,
      lines: invoices.lines,
    })
    .from(invoices)
    .where(eq(invoices.userId, userId));
  const doomedInvoices = bills
    .filter((bill) =>
      names(
        bill.number,
        bill.client.name,
        bill.client.email,
        ...bill.lines.map((line) => line.description)
      )
    )
    .map((bill) => bill.id);
  if (doomedRows.length > 0) {
    await db.delete(moneyItems).where(inArray(moneyItems.id, doomedRows));
  }
  if (doomedInvoices.length > 0) {
    await db.delete(invoices).where(inArray(invoices.id, doomedInvoices));
  }
  return {
    deleted: doomedRows.length + doomedInvoices.length,
    substringOnly,
  };
}

/** Everything the money desk holds of theirs, for "download everything". */
export async function moneyDeskForExport(userId: string) {
  const desk = await moneyDeskOf(userId);
  const rows = await db
    .select()
    .from(moneyItems)
    .where(eq(moneyItems.userId, userId))
    .orderBy(asc(moneyItems.createdAt));
  const bills = await db
    .select()
    .from(invoices)
    .where(eq(invoices.userId, userId))
    .orderBy(asc(invoices.issuedOn));
  return {
    desk:
      desk === undefined
        ? null
        : {
            on: desk.on,
            lastCardWeek: desk.cardWeek,
            invoiceDetails: desk.seller,
            nextInvoiceNumber: desk.nextInvoice,
          },
    items: rows.map((row) => ({
      kind: row.kind,
      status: row.status,
      title: row.title,
      amountMinor: row.amountMinor,
      currency: row.currency,
      previousMinor: row.previousMinor,
      day: row.day,
      everyDay: row.everyDay,
      upi: row.upi,
      paidDay: row.paidDay,
      source: row.source,
      keptUntil: row.expiresAt.toISOString(),
    })),
    invoices: bills.map((bill) => ({
      number: bill.number,
      status: bill.status,
      client: bill.client,
      currency: bill.currency,
      lines: bill.lines,
      taxes: bill.taxes,
      subtotalMinor: bill.subtotalMinor,
      taxMinor: bill.taxMinor,
      totalMinor: bill.totalMinor,
      issuedOn: bill.issuedOn,
      dueOn: bill.dueOn,
      paidOn: bill.paidOn,
      chasersShown: bill.chased,
      keptUntil: bill.expiresAt.toISOString(),
    })),
  };
}
