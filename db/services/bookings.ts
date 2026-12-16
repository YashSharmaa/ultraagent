/**
 * The database behind the booking lifecycle (BK-2) and the travel desk (BT item 3), round two,
 * decision R2X6. A record's owner is the person's account id, so their rows go with the account by
 * cascade, and `forget` takes every one of theirs on a disconnect or "forget my bookings".
 *
 * A travel order's partner handle can hold a token-bearing link or Booking.com's pin code, so it
 * is sealed under the deployment's key, bound to the booking's id, and never kept in the body.
 */
import { createHmac } from "node:crypto";
import { arrayContains, arrayOverlaps, desc, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Attempt, BookingLedger } from "@core/bookings/ledger";
import type { BookingRecord } from "@core/bookings/model";
import type {
  TravelBooking,
  TravelBookings,
} from "@core/travel-partners/record";
import {
  bookingAttempts,
  bookingRecords,
  travelBookings,
} from "../schema/bookings";
import { openDetail, sealDetail } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

/** Records and attempts, per person. Atomic per row; an attempt is an upsert (BKR6). */
export class DbBookingLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> implements BookingLedger {
  readonly #db: Database<TQuery, TSchema>;

  constructor(database: Database<TQuery, TSchema>) {
    this.#db = database;
  }

  async record(id: string) {
    const [row] = await this.#db
      .select({ body: bookingRecords.body })
      .from(bookingRecords)
      .where(eq(bookingRecords.id, id))
      .limit(1);
    return row?.body;
  }

  async keep(record: BookingRecord) {
    const values = {
      id: record.id,
      userId: record.ownerRef,
      vertical: record.vertical,
      status: record.status,
      startsLocal: record.at,
      body: record,
      updatedAt: new Date(record.updatedAt),
    };
    await this.#db
      .insert(bookingRecords)
      .values({ ...values, createdAt: new Date(record.createdAt) })
      .onConflictDoUpdate({ target: bookingRecords.id, set: values });
  }

  async recordsOf(ownerRef: string) {
    const rows = await this.#db
      .select({ body: bookingRecords.body })
      .from(bookingRecords)
      .where(eq(bookingRecords.userId, ownerRef))
      .orderBy(desc(bookingRecords.createdAt));
    return rows.map((row) => row.body);
  }

  async attempt(key: string): Promise<Attempt | undefined> {
    const [row] = await this.#db
      .select()
      .from(bookingAttempts)
      .where(eq(bookingAttempts.key, key))
      .limit(1);
    if (!row) return undefined;
    return {
      key: row.key,
      // SAFETY: the column's check constraint holds it to the three states.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Checked by the database.
      state: row.state as Attempt["state"],
      recordId: row.recordId ?? undefined,
      at: row.at.getTime(),
    };
  }

  async keepAttempt(attempt: Attempt) {
    // An attempt's key starts with its owner's ref (`attemptKey` in `core/bookings/desk.ts`).
    const ownerRef = attempt.key.split("|")[0] ?? "";
    const values = {
      state: attempt.state,
      recordId: attempt.recordId ?? null,
      at: new Date(attempt.at),
    };
    await this.#db
      .insert(bookingAttempts)
      .values({ key: attempt.key, userId: ownerRef, ...values })
      .onConflictDoUpdate({ target: bookingAttempts.key, set: values });
  }

  async claimAttempt(attempt: Attempt) {
    const ownerRef = attempt.key.split("|")[0] ?? "";
    const made = await this.#db
      .insert(bookingAttempts)
      .values({
        key: attempt.key,
        userId: ownerRef,
        state: attempt.state,
        recordId: attempt.recordId ?? null,
        at: new Date(attempt.at),
      })
      .onConflictDoNothing({ target: bookingAttempts.key })
      .returning({ key: bookingAttempts.key });
    return made.length === 1;
  }

  async forget(ownerRef: string) {
    await this.#db
      .delete(bookingAttempts)
      .where(eq(bookingAttempts.userId, ownerRef));
    const gone = await this.#db
      .delete(bookingRecords)
      .where(eq(bookingRecords.userId, ownerRef))
      .returning({ id: bookingRecords.id });
    return gone.length;
  }
}

function handleKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("travel-order-handle-v1")
    .digest();
}

/** A partner's travel orders, their handle sealed (BT item 3). */
export class DbTravelBookings<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> implements TravelBookings {
  readonly #db: Database<TQuery, TSchema>;
  readonly #key: Buffer;

  constructor(
    database: Database<TQuery, TSchema>,
    secretEncryptionKey: string
  ) {
    this.#db = database;
    this.#key = handleKey(secretEncryptionKey);
  }

  #opened(row: {
    readonly id: string;
    readonly body: TravelBooking;
    readonly sealedHandle: string | null;
  }): TravelBooking {
    const { order } = row.body;
    if (order === undefined || row.sealedHandle === null) return row.body;
    return {
      ...row.body,
      order: {
        ...order,
        handle: openDetail(this.#key, row.id, row.sealedHandle),
      },
    };
  }

  async get(id: string) {
    const [row] = await this.#db
      .select()
      .from(travelBookings)
      .where(eq(travelBookings.id, id))
      .limit(1);
    return row ? this.#opened(row) : undefined;
  }

  async byKey(idempotencyKey: string) {
    const [row] = await this.#db
      .select()
      .from(travelBookings)
      .where(arrayContains(travelBookings.keys, [idempotencyKey]))
      .limit(1);
    return row ? this.#opened(row) : undefined;
  }

  #values(booking: TravelBooking) {
    const handle = booking.order?.handle;
    const body: TravelBooking =
      booking.order === undefined
        ? booking
        : { ...booking, order: { orderId: booking.order.orderId } };
    return {
      userId: booking.ownerRef,
      partner: booking.partner,
      status: booking.status,
      body,
      sealedHandle:
        handle === undefined ? null : sealDetail(this.#key, booking.id, handle),
      keys: [...booking.keys],
      updatedAt: new Date(booking.updatedAt),
    };
  }

  async put(booking: TravelBooking) {
    const values = this.#values(booking);
    await this.#db
      .insert(travelBookings)
      .values({
        id: booking.id,
        ...values,
        createdAt: new Date(booking.createdAt),
      })
      .onConflictDoUpdate({ target: travelBookings.id, set: values });
  }

  /**
   * The first booking of a yes, kept only where no row holds any of its keys (R3Y1). The keys sit
   * in an array no unique index can hold, so each key's lock is taken for the transaction, in one
   * order, and the look and the insert happen under it: of eight runs at once, one inserts.
   */
  async claim(booking: TravelBooking) {
    if (booking.keys.length === 0) return false;
    return this.#db.transaction(async (tx) => {
      /* oxlint-disable eslint/no-await-in-loop -- Locks in one order, so two claims never deadlock. */
      for (const key of booking.keys.toSorted()) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`travel-key:${key}`}, 0))`
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
      const [held] = await tx
        .select({ id: travelBookings.id })
        .from(travelBookings)
        .where(arrayOverlaps(travelBookings.keys, [...booking.keys]))
        .limit(1);
      if (held !== undefined) return false;
      const made = await tx
        .insert(travelBookings)
        .values({
          id: booking.id,
          ...this.#values(booking),
          createdAt: new Date(booking.createdAt),
        })
        .onConflictDoNothing({ target: travelBookings.id })
        .returning({ id: travelBookings.id });
      return made.length > 0;
    });
  }

  /** One yes's key on a standing booking, added only where no row holds it, under its lock (R3Y1). */
  async claimKey(bookingId: string, idempotencyKey: string) {
    return this.#db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`travel-key:${idempotencyKey}`}, 0))`
      );
      const [held] = await tx
        .select({ id: travelBookings.id })
        .from(travelBookings)
        .where(arrayContains(travelBookings.keys, [idempotencyKey]))
        .limit(1);
      if (held !== undefined) return false;
      const added = await tx
        .update(travelBookings)
        .set({
          keys: sql`array_append(${travelBookings.keys}, ${idempotencyKey}::text)`,
          body: sql`jsonb_set(${travelBookings.body}, '{keys}', coalesce(${travelBookings.body} -> 'keys', '[]'::jsonb) || to_jsonb(${idempotencyKey}::text))`,
        })
        .where(eq(travelBookings.id, bookingId))
        .returning({ id: travelBookings.id });
      return added.length > 0;
    });
  }

  async held() {
    const rows = await this.#db
      .select()
      .from(travelBookings)
      .where(eq(travelBookings.status, "held"));
    return rows.map((row) => this.#opened(row));
  }

  async forget(ownerRef: string) {
    const gone = await this.#db
      .delete(travelBookings)
      .where(eq(travelBookings.userId, ownerRef))
      .returning({ id: travelBookings.id });
    return gone.length;
  }
}
