/**
 * Where mandates, payments and signed records are kept: an interface the database implements (the
 * table hunk is in the integration request), and an in-memory one on an instance for tests and the
 * evals. Every write passes the card check first, so nothing here can hold a card number.
 *
 * `claim` is the idempotency point: one row per key, created once. A second claim with the same
 * key gets the first row back and charges nothing (decision PM6).
 */
import { refuseCardData } from "./card-check";
import type { LedgerEntry, Mandate, SignedRecord } from "./types";

export interface PaymentBook {
  putMandate(mandate: Mandate): Promise<void>;
  mandate(id: string): Promise<Mandate | undefined>;
  mandatesOf(personRef: string): Promise<readonly Mandate[]>;
  /** Creates the row, or returns the one already there: `created` says which. */
  claim(
    entry: LedgerEntry
  ): Promise<{ readonly created: boolean; readonly entry: LedgerEntry }>;
  updateEntry(entry: LedgerEntry): Promise<void>;
  entry(idempotencyKey: string): Promise<LedgerEntry | undefined>;
  entriesUnder(mandateId: string): Promise<readonly LedgerEntry[]>;
  /** Every payment and refund row of one person, so a new payment can see one still in flight. */
  entriesOf(personRef: string): Promise<readonly LedgerEntry[]>;
  appendRecord(signed: SignedRecord): Promise<void>;
  recordsOf(personRef: string): Promise<readonly SignedRecord[]>;
  /** The person asked us to forget: their mandates, payments and records go (rights, PM12). */
  forget(personRef: string): Promise<number>;
}

/** The in-memory book. One per composition, never module-level. */
export class MemoryPaymentBook implements PaymentBook {
  readonly #mandates = new Map<string, Mandate>();
  readonly #entries = new Map<string, LedgerEntry>();
  readonly #records: SignedRecord[] = [];

  async putMandate(mandate: Mandate) {
    refuseCardData(mandate, "mandate");
    this.#mandates.set(mandate.id, mandate);
  }

  async mandate(id: string) {
    return this.#mandates.get(id);
  }

  async mandatesOf(personRef: string) {
    return [...this.#mandates.values()].filter(
      (mandate) => mandate.personRef === personRef
    );
  }

  async claim(entry: LedgerEntry) {
    refuseCardData(entry, "ledger");
    // Synchronous between the read and the write, so two claims in one process cannot both win.
    const existing = this.#entries.get(entry.idempotencyKey);
    if (existing) return { created: false, entry: existing };
    this.#entries.set(entry.idempotencyKey, entry);
    return { created: true, entry };
  }

  async updateEntry(entry: LedgerEntry) {
    refuseCardData(entry, "ledger");
    if (!this.#entries.has(entry.idempotencyKey)) {
      throw new Error("Only a claimed payment can be updated.");
    }
    this.#entries.set(entry.idempotencyKey, entry);
  }

  async entry(idempotencyKey: string) {
    return this.#entries.get(idempotencyKey);
  }

  async entriesUnder(mandateId: string) {
    return [...this.#entries.values()].filter(
      (entry) => entry.mandateId === mandateId
    );
  }

  async entriesOf(personRef: string) {
    return [...this.#entries.values()].filter(
      (entry) => entry.personRef === personRef
    );
  }

  async appendRecord(signed: SignedRecord) {
    refuseCardData(signed, "record");
    this.#records.push(signed);
  }

  async recordsOf(personRef: string) {
    return this.#records.filter(({ record }) => record.personRef === personRef);
  }

  async forget(personRef: string) {
    let count = 0;
    for (const [id, mandate] of this.#mandates) {
      if (mandate.personRef === personRef) {
        this.#mandates.delete(id);
        count += 1;
      }
    }
    for (const [key, entry] of this.#entries) {
      if (entry.personRef === personRef) {
        this.#entries.delete(key);
        count += 1;
      }
    }
    for (let index = this.#records.length - 1; index >= 0; index -= 1) {
      if (this.#records[index]?.record.personRef === personRef) {
        this.#records.splice(index, 1);
        count += 1;
      }
    }
    return count;
  }

  /** Everything held, as one value, for a test that scans it for card data. */
  dump() {
    return {
      mandates: [...this.#mandates.values()],
      entries: [...this.#entries.values()],
      records: [...this.#records],
    };
  }
}
