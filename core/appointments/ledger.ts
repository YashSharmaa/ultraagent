/**
 * Where appointment records are kept (decision TAT3). A record is written as `unclear` before a
 * write that could book is sent, under an id that holds the person's one yes, so a retried call, a
 * crash or a lost answer finds it and reads it back instead of booking again (as BKR6 does for a
 * table). The database table is `db/schema/appointments.ts`; this interface is what the desk needs
 * of it, and the in-memory one serves the tests and a single process.
 */
import type { AppointmentRecord } from "./record";

export interface AppointmentLedger {
  record(id: string): Promise<AppointmentRecord | undefined>;
  keep(record: AppointmentRecord): Promise<void>;
  /**
   * Writes a first record only if no record has its id, atomically: true for the first caller and
   * false for every other, so one yes's draft is held by one run however often it is sent (F2Y7d).
   */
  claim(record: AppointmentRecord): Promise<boolean>;
  /**
   * Marks one yes on a standing record, atomically: true only for the first caller with that yes,
   * and false where the record is gone or already holds it, so a move or a cancel presses once.
   */
  claimYes(id: string, approvalId: string): Promise<boolean>;
  /** A record whose write was never sent: a refusal before the provider heard of it. */
  drop(id: string): Promise<void>;
  /** Every record of one person, soonest first. */
  recordsOf(ownerRef: string): Promise<readonly AppointmentRecord[]>;
  /** Everything of one person goes: a forget or a disconnect (trust and forgetting). */
  forget(ownerRef: string): Promise<number>;
}

/** One process's ledger. A shared process uses the database one. */
export class MemoryAppointmentLedger implements AppointmentLedger {
  readonly #records = new Map<string, AppointmentRecord>();

  record(id: string) {
    return Promise.resolve(this.#records.get(id));
  }

  keep(record: AppointmentRecord) {
    this.#records.set(record.id, record);
    return Promise.resolve();
  }

  claim(record: AppointmentRecord) {
    if (this.#records.has(record.id)) return Promise.resolve(false);
    this.#records.set(record.id, record);
    return Promise.resolve(true);
  }

  claimYes(id: string, approvalId: string) {
    const record = this.#records.get(id);
    if (record === undefined || record.lastYes === approvalId)
      return Promise.resolve(false);
    this.#records.set(id, { ...record, lastYes: approvalId });
    return Promise.resolve(true);
  }

  drop(id: string) {
    this.#records.delete(id);
    return Promise.resolve();
  }

  recordsOf(ownerRef: string) {
    return Promise.resolve(
      [...this.#records.values()]
        .filter((record) => record.ownerRef === ownerRef)
        .toSorted((left, right) => left.at.localeCompare(right.at))
    );
  }

  forget(ownerRef: string) {
    let gone = 0;
    for (const [id, record] of this.#records) {
      if (record.ownerRef !== ownerRef) continue;
      this.#records.delete(id);
      gone += 1;
    }
    return Promise.resolve(gone);
  }
}
