/**
 * The database book for payments under a mandate (PY-4; decisions PM4, PM6, PM12, R2X6). A
 * person's ref is their account id, so every row goes with the account by cascade. `claim` is the
 * idempotency point: one row per key, the first writer wins and every later claim gets that row
 * back, so a retry charges nothing (PM6). A record takes the next place in its person's chain
 * under a unique index, so two writers cannot fork it (PM4). Every write passes the card check
 * first, as the memory book does (PM9).
 */
import { asc, eq, inArray, max } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { refuseCardData } from "@core/pay-mandates/card-check";
import type { PaymentBook } from "@core/pay-mandates/ledger";
import type {
  LedgerEntry,
  Mandate,
  SignedRecord,
} from "@core/pay-mandates/types";
import { payLedger, payMandates, payRecords } from "../schema/pay-mandates";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

const ledgerRow = (entry: LedgerEntry) => ({
  userId: entry.personRef,
  mandateId: entry.mandateId ?? null,
  refundOf: entry.refundOf ?? null,
  state: entry.state,
  body: entry,
  updatedAt: new Date(entry.updatedAt),
});

export class DbPaymentBook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> implements PaymentBook {
  readonly #db: Database<TQuery, TSchema>;

  constructor(database: Database<TQuery, TSchema>) {
    this.#db = database;
  }

  async putMandate(mandate: Mandate) {
    refuseCardData(mandate, "mandate");
    const values = {
      userId: mandate.personRef,
      status: mandate.status,
      termsHash: mandate.termsHash,
      body: mandate,
      updatedAt: new Date(),
    };
    await this.#db
      .insert(payMandates)
      .values({
        id: mandate.id,
        ...values,
        createdAt: new Date(mandate.createdAt),
      })
      .onConflictDoUpdate({ target: payMandates.id, set: values });
  }

  async mandate(id: string) {
    const [row] = await this.#db
      .select({ body: payMandates.body })
      .from(payMandates)
      .where(eq(payMandates.id, id))
      .limit(1);
    return row?.body;
  }

  async mandatesOf(personRef: string) {
    const rows = await this.#db
      .select({ body: payMandates.body })
      .from(payMandates)
      .where(eq(payMandates.userId, personRef))
      .orderBy(asc(payMandates.createdAt));
    return rows.map((row) => row.body);
  }

  async claim(entry: LedgerEntry) {
    refuseCardData(entry, "ledger");
    const made = await this.#db
      .insert(payLedger)
      .values({
        idempotencyKey: entry.idempotencyKey,
        ...ledgerRow(entry),
        createdAt: new Date(entry.createdAt),
      })
      .onConflictDoNothing({ target: payLedger.idempotencyKey })
      .returning({ body: payLedger.body });
    if (made.length > 0) return { created: true, entry };
    const existing = await this.entry(entry.idempotencyKey);
    if (!existing) throw new Error("A claimed payment could not be read back.");
    return { created: false, entry: existing };
  }

  async updateEntry(entry: LedgerEntry) {
    refuseCardData(entry, "ledger");
    const updated = await this.#db
      .update(payLedger)
      .set(ledgerRow(entry))
      .where(eq(payLedger.idempotencyKey, entry.idempotencyKey))
      .returning({ key: payLedger.idempotencyKey });
    if (updated.length === 0) {
      throw new Error("Only a claimed payment can be updated.");
    }
  }

  async entry(idempotencyKey: string) {
    const [row] = await this.#db
      .select({ body: payLedger.body })
      .from(payLedger)
      .where(eq(payLedger.idempotencyKey, idempotencyKey))
      .limit(1);
    return row?.body;
  }

  async entriesUnder(mandateId: string) {
    const rows = await this.#db
      .select({ body: payLedger.body })
      .from(payLedger)
      .where(eq(payLedger.mandateId, mandateId))
      .orderBy(asc(payLedger.createdAt));
    return rows.map((row) => row.body);
  }

  async entriesOf(personRef: string) {
    const rows = await this.#db
      .select({ body: payLedger.body })
      .from(payLedger)
      .where(eq(payLedger.userId, personRef))
      .orderBy(asc(payLedger.createdAt));
    return rows.map((row) => row.body);
  }

  async appendRecord(signed: SignedRecord) {
    refuseCardData(signed, "record");
    const personRef = signed.record.personRef;
    const [last] = await this.#db
      .select({ seq: max(payRecords.seq) })
      .from(payRecords)
      .where(eq(payRecords.userId, personRef));
    // Two writers that read the same last place collide on the unique index, and the second fails
    // rather than forking the chain; the desk's retry reads the chain again.
    await this.#db.insert(payRecords).values({
      hash: signed.hash,
      userId: personRef,
      seq: (last?.seq ?? 0) + 1,
      keyId: signed.keyId,
      signature: signed.signature,
      record: signed.record,
      // AP2's own form of the same approval, signed by itself, kept beside the record (P6).
      ap2: signed.ap2 ?? null,
    });
  }

  async recordsOf(personRef: string) {
    const rows = await this.#db
      .select()
      .from(payRecords)
      .where(eq(payRecords.userId, personRef))
      .orderBy(asc(payRecords.seq));
    return rows.map((row): SignedRecord => {
      const signed = {
        record: row.record,
        hash: row.hash,
        keyId: row.keyId,
        signature: row.signature,
      };
      // A record from before P6, or with no AP2 form, carries none, as the memory book's does.
      if (row.ap2 === null) return signed;
      return Object.assign(signed, { ap2: row.ap2 });
    });
  }

  async forget(personRef: string) {
    const counts = await Promise.all([
      this.#db
        .delete(payRecords)
        .where(eq(payRecords.userId, personRef))
        .returning({ id: payRecords.hash }),
      this.#db
        .delete(payLedger)
        .where(eq(payLedger.userId, personRef))
        .returning({ id: payLedger.idempotencyKey }),
      this.#db
        .delete(payMandates)
        .where(eq(payMandates.userId, personRef))
        .returning({ id: payMandates.id }),
    ]);
    return counts.reduce((sum, rows) => sum + rows.length, 0);
  }
}

/**
 * Payments not final yet, oldest first, for the settle schedule (PY-9; decision WTP9): an Indian
 * debit that goes a day later, a card waiting on 3-D Secure, a charge whose answer was lost. Not a
 * refund's row: a refund settles through its own call.
 */
export async function unsettledPayments<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit = 200) {
  const rows = await database
    .select({ body: payLedger.body, refundOf: payLedger.refundOf })
    .from(payLedger)
    .where(
      inArray(payLedger.state, [
        "claimed",
        "scheduled",
        "pending",
        "requires_action",
      ])
    )
    .orderBy(asc(payLedger.updatedAt))
    .limit(limit);
  return rows.filter((row) => row.refundOf === null).map((row) => row.body);
}
