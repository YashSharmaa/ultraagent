/**
 * Where booking records and their attempts are kept (decision BKR6). An attempt is written before
 * anything that could book is sent, under a key that holds the person's one yes, so a retried tool
 * call, a crash or a lost answer finds it and reads the booking back instead of booking again.
 * The database table is integration request BK-2; this interface is what the lifecycle needs of
 * it, and the in-memory one serves the tests and a single process.
 */
import type { BookingRecord } from "./model";

export type AttemptState =
  /** Recorded, nothing sent that could book. */
  | "started"
  /** Sent, or about to be: it may have booked. Read back before anything else. */
  | "pressed"
  /** Finished, either way. Its record says how. */
  | "settled";

export interface Attempt {
  readonly key: string;
  readonly state: AttemptState;
  readonly recordId?: string | undefined;
  readonly at: number;
}

export interface BookingLedger {
  record(id: string): Promise<BookingRecord | undefined>;
  keep(record: BookingRecord): Promise<void>;
  /** Every record of one person, newest first. */
  recordsOf(ownerRef: string): Promise<readonly BookingRecord[]>;
  attempt(key: string): Promise<Attempt | undefined>;
  keepAttempt(attempt: Attempt): Promise<void>;
  /**
   * Writes the attempt only if no attempt has its key, atomically: true for the first caller and
   * false for every other, so one yes presses once however often it is sent (the drivers'
   * `beforePress` journal; decision ORT3).
   */
  claimAttempt(attempt: Attempt): Promise<boolean>;
  /** Everything of one person goes: a forget or a disconnect (trust and forgetting). */
  forget(ownerRef: string): Promise<number>;
}

/** One process's ledger. A shared process uses the database one. */
export class MemoryBookingLedger implements BookingLedger {
  readonly #records = new Map<string, BookingRecord>();
  readonly #attempts = new Map<string, Attempt>();

  record(id: string) {
    return Promise.resolve(this.#records.get(id));
  }

  keep(record: BookingRecord) {
    this.#records.set(record.id, record);
    return Promise.resolve();
  }

  recordsOf(ownerRef: string) {
    return Promise.resolve(
      [...this.#records.values()]
        .filter((record) => record.ownerRef === ownerRef)
        .toSorted((left, right) => right.createdAt - left.createdAt)
    );
  }

  attempt(key: string) {
    return Promise.resolve(this.#attempts.get(key));
  }

  keepAttempt(attempt: Attempt) {
    this.#attempts.set(attempt.key, attempt);
    return Promise.resolve();
  }

  claimAttempt(attempt: Attempt) {
    if (this.#attempts.has(attempt.key)) return Promise.resolve(false);
    this.#attempts.set(attempt.key, attempt);
    return Promise.resolve(true);
  }

  forget(ownerRef: string) {
    let gone = 0;
    for (const [id, record] of this.#records) {
      if (record.ownerRef !== ownerRef) continue;
      this.#records.delete(id);
      gone += 1;
      for (const [key, attempt] of this.#attempts) {
        if (attempt.recordId === id) this.#attempts.delete(key);
      }
    }
    return Promise.resolve(gone);
  }
}
