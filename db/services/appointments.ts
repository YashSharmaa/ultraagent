/**
 * The database behind the appointment desk (field round 2, builder C2, decision TAT3). A record's
 * owner is the person's account id, so their rows go with the account by cascade, and `forget`
 * takes every one of theirs on a disconnect or "forget my bookings".
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AppointmentLedger } from "@core/appointments/ledger";
import type { AppointmentRecord } from "@core/appointments/record";
import { appointmentRecords } from "../schema/appointments";
import type { AuditDatabase } from "./audit/ledger";

/** Records per person. Atomic per row; a claim is an insert that only the first caller wins. */
export class DbAppointmentLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> implements AppointmentLedger {
  readonly #db: AuditDatabase<TQuery, TSchema>;

  constructor(database: AuditDatabase<TQuery, TSchema>) {
    this.#db = database;
  }

  async record(id: string) {
    const [row] = await this.#db
      .select({ body: appointmentRecords.body })
      .from(appointmentRecords)
      .where(eq(appointmentRecords.id, id))
      .limit(1);
    return row?.body;
  }

  async keep(record: AppointmentRecord) {
    const values = {
      id: record.id,
      userId: record.ownerRef,
      category: record.category,
      status: record.status,
      startsLocal: record.at,
      body: record,
      updatedAt: new Date(),
    };
    await this.#db
      .insert(appointmentRecords)
      .values(values)
      .onConflictDoUpdate({ target: appointmentRecords.id, set: values });
  }

  async claim(record: AppointmentRecord) {
    const made = await this.#db
      .insert(appointmentRecords)
      .values({
        id: record.id,
        userId: record.ownerRef,
        category: record.category,
        status: record.status,
        startsLocal: record.at,
        body: record,
      })
      .onConflictDoNothing({ target: appointmentRecords.id })
      .returning({ id: appointmentRecords.id });
    return made.length === 1;
  }

  async claimYes(id: string, approvalId: string) {
    // One statement: the row is locked while its yes is compared and set, so one caller wins.
    const marked = await this.#db
      .update(appointmentRecords)
      .set({
        body: sql`jsonb_set(${appointmentRecords.body}, '{lastYes}', to_jsonb(${approvalId}::text))`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(appointmentRecords.id, id),
          sql`(${appointmentRecords.body} ->> 'lastYes') IS DISTINCT FROM ${approvalId}`
        )
      )
      .returning({ id: appointmentRecords.id });
    return marked.length === 1;
  }

  async drop(id: string) {
    await this.#db
      .delete(appointmentRecords)
      .where(eq(appointmentRecords.id, id));
  }

  async recordsOf(ownerRef: string) {
    const rows = await this.#db
      .select({ body: appointmentRecords.body })
      .from(appointmentRecords)
      .where(eq(appointmentRecords.userId, ownerRef))
      .orderBy(asc(appointmentRecords.startsLocal));
    return rows.map((row) => row.body);
  }

  async forget(ownerRef: string) {
    const gone = await this.#db
      .delete(appointmentRecords)
      .where(eq(appointmentRecords.userId, ownerRef))
      .returning({ id: appointmentRecords.id });
    return gone.length;
  }
}
