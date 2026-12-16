/**
 * Round two's three books on real SQL (decision R2X6): a booking's record and its attempts, a
 * partner's travel order with its handle sealed, and payments under a mandate. Each keeps what the
 * memory book keeps, a claim is won once, a chain cannot fork, and a forget takes every row of that
 * person and none of anyone else's.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BookingRecord } from "@core/bookings/model";
import type { LedgerEntry, Mandate } from "@core/pay-mandates/types";
import type { TravelBooking } from "@core/travel-partners/record";
import { user } from "@db/schema/auth";
import {
  bookingAttempts,
  bookingRecords,
  travelBookings,
} from "@db/schema/bookings";
import { payLedger, payMandates, payRecords } from "@db/schema/pay-mandates";
import { DbBookingLedger, DbTravelBookings } from "@db/services/bookings";
import { DbPaymentBook } from "@db/services/pay-mandates";

const client = new PGlite();
const testDb = drizzle(client);
const now = Date.parse("2026-11-14T10:00:00Z");
// Made up at run time, of the length the vault's key has.
const deploymentKey = Buffer.alloc(32, 3).toString("base64");

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  // Children first: the attempts point at the records.
  await testDb.delete(bookingAttempts);
  await Promise.all(
    [bookingRecords, travelBookings, payRecords, payLedger, payMandates].map(
      (stored) => testDb.delete(stored)
    )
  );
  await testDb.delete(user);
  await testDb.insert(user).values([
    { id: "p1", name: "n", email: "p1@channel.invalid" },
    { id: "p2", name: "n", email: "p2@channel.invalid" },
  ]);
});

afterAll(async () => {
  await client.close();
});

function aTable(id: string, ownerRef = "p1"): BookingRecord {
  return {
    id,
    ownerRef,
    vertical: "table",
    venue: { name: "Lupa Osteria", timeZone: "America/New_York" },
    at: "2026-11-20T19:00",
    partySize: 2,
    status: "confirmed",
    route: "partner",
    via: "opentable-api",
    confirmationCode: "104201",
    policy: {},
    howToChange: { route: "partner", changeInPlace: true },
    receipts: [],
    history: [],
    createdAt: now,
    updatedAt: now,
  };
}

function flight(handle: string | undefined): TravelBooking {
  return {
    id: "t1",
    ownerRef: "p1",
    partner: "duffel-orders",
    vertical: "flight",
    mode: "test",
    title: "SYD to MEL",
    supplier: "Duffel Airways",
    order: { orderId: "ord_1", handle },
    status: "held",
    total: { amountMinor: 19_900, currency: "AUD" },
    rules: {
      refund: { allowed: "unknown" },
      change: { allowed: false },
      payment: "hold",
    },
    travellers: 1,
    keys: ["yes-1"],
    history: [],
    receipts: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe("the booking ledger on real SQL", () => {
  it("keeps, updates and lists a person's records, newest first, and only theirs", async () => {
    const ledger = new DbBookingLedger(testDb);
    await ledger.keep(aTable("a"));
    await ledger.keep({ ...aTable("b"), createdAt: now + 1 });
    await ledger.keep(aTable("c", "p2"));
    await ledger.keep({ ...aTable("a"), status: "cancelled" });
    expect((await ledger.record("a"))?.status).toBe("cancelled");
    expect((await ledger.recordsOf("p1")).map((one) => one.id)).toEqual([
      "b",
      "a",
    ]);
  });

  it("keeps one attempt per key, moved on in place, and reads it back", async () => {
    const ledger = new DbBookingLedger(testDb);
    await ledger.keep(aTable("a"));
    const key = "p1|book|lupa osteria|2026-11-20T19:00|2|yes-1|";
    await ledger.keepAttempt({ key, state: "started", at: now });
    await ledger.keepAttempt({ key, state: "pressed", at: now + 1 });
    await ledger.keepAttempt({
      key,
      state: "settled",
      recordId: "a",
      at: now + 2,
    });
    expect(await ledger.attempt(key)).toEqual({
      key,
      state: "settled",
      recordId: "a",
      at: now + 2,
    });
    expect(await testDb.select().from(bookingAttempts)).toHaveLength(1);
  });

  it("forgets every record and attempt of one person and nobody else's", async () => {
    const ledger = new DbBookingLedger(testDb);
    await ledger.keep(aTable("a"));
    await ledger.keep(aTable("c", "p2"));
    await ledger.keepAttempt({ key: "p1|x", state: "started", at: now });
    expect(await ledger.forget("p1")).toBe(1);
    expect(await ledger.recordsOf("p1")).toEqual([]);
    expect(await ledger.attempt("p1|x")).toBeUndefined();
    expect(await ledger.recordsOf("p2")).toHaveLength(1);
  });
});

describe("the travel orders on real SQL", () => {
  it("seals the partner's handle, so the row never holds it, and opens it on read", async () => {
    const books = new DbTravelBookings(testDb, deploymentKey);
    const handle = `pin-${"7".repeat(6)}`;
    await books.put(flight(handle));
    const [row] = await testDb.select().from(travelBookings);
    expect(JSON.stringify(row?.body)).not.toContain(handle);
    expect(row?.sealedHandle).not.toContain(handle);
    expect((await books.get("t1"))?.order?.handle).toBe(handle);
    expect((await books.byKey("yes-1"))?.id).toBe("t1");
    expect(await books.byKey("yes-2")).toBeUndefined();
    expect((await books.held()).map((one) => one.id)).toEqual(["t1"]);
  });

  it("of eight claims of one yes at once, one keeps a booking and one adds its key (R3Y1)", async () => {
    const books = new DbTravelBookings(testDb, deploymentKey);
    const won = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        books.claim({ ...flight(undefined), id: `race-${String(index)}` })
      )
    );
    expect(won.filter(Boolean)).toHaveLength(1);
    expect(await testDb.select().from(travelBookings)).toHaveLength(1);
    const [kept] = await testDb.select().from(travelBookings);
    const paid = await Promise.all(
      Array.from({ length: 8 }, () => books.claimKey(kept?.id ?? "", "yes-2"))
    );
    expect(paid.filter(Boolean)).toHaveLength(1);
    const after = await books.byKey("yes-2");
    expect(after?.id).toBe(kept?.id);
    expect(after?.keys).toEqual(["yes-1", "yes-2"]);
    // A key already held, or a booking that is not there, is never claimed.
    expect(await books.claimKey(kept?.id ?? "", "yes-1")).toBe(false);
    expect(await books.claimKey("nobody", "yes-3")).toBe(false);
    expect(await books.forget("p1")).toBe(1);
  });

  it("forgets a person's orders", async () => {
    const books = new DbTravelBookings(testDb, deploymentKey);
    await books.put(flight(undefined));
    expect(await books.forget("p1")).toBe(1);
    expect(await books.get("t1")).toBeUndefined();
  });
});

function mandate(): Mandate {
  return {
    id: "m1",
    personRef: "p1",
    status: "active",
    description: "Dinners at Lupa",
    payees: [{ id: "lupa", name: "Lupa Osteria" }],
    currency: "USD",
    perPaymentMaxMinor: 15_000,
    budgetMinor: 40_000,
    kind: "one_off",
    notBefore: "2026-11-14T00:00:00Z",
    expiresAt: "2026-12-14T00:00:00Z",
    createdAt: "2026-11-14T10:00:00Z",
    termsHash: "a".repeat(64),
  };
}

function payment(key: string): LedgerEntry {
  return {
    idempotencyKey: key,
    personRef: "p1",
    requestId: "r1",
    mandateId: "m1",
    provider: "stripe",
    payee: { id: "lupa", name: "Lupa Osteria" },
    amount: { amountMinor: 12_000, currency: "USD" },
    purpose: "Dinner",
    state: "claimed",
    refundedMinor: 0,
    createdAt: "2026-11-14T10:00:00Z",
    updatedAt: "2026-11-14T10:00:00Z",
  };
}

function signed(hash: string) {
  return {
    record: {
      v: 1 as const,
      id: hash,
      kind: "mandate_confirmed" as const,
      personRef: "p1",
      at: "2026-11-14T10:00:00Z",
      prevHash: null,
    },
    hash,
    keyId: "k",
    signature: "s",
  };
}

describe("the payment book on real SQL", () => {
  it("lets one claim win, and gives every later one the first row", async () => {
    const book = new DbPaymentBook(testDb);
    await book.putMandate(mandate());
    const claims = await Promise.all(
      Array.from({ length: 8 }, () => book.claim(payment("k1")))
    );
    expect(claims.filter((claim) => claim.created)).toHaveLength(1);
    await book.updateEntry({ ...payment("k1"), state: "succeeded" });
    expect((await book.entry("k1"))?.state).toBe("succeeded");
    expect(
      (await book.entriesUnder("m1")).map((one) => one.idempotencyKey)
    ).toEqual(["k1"]);
    // A person's rows, and only theirs: the desk reads these for a payment still in flight (R2Y2).
    expect(
      (await book.entriesOf("p1")).map((one) => one.idempotencyKey)
    ).toEqual(["k1"]);
    expect(await book.entriesOf("someone-else")).toEqual([]);
    await expect(book.updateEntry(payment("never"))).rejects.toThrow(
      "Only a claimed payment can be updated."
    );
  });

  it("refuses a card number before anything is written", async () => {
    const book = new DbPaymentBook(testDb);
    await expect(
      book.putMandate({ ...mandate(), description: "4242 4242 4242 4242" })
    ).rejects.toThrow(/card/iu);
    expect(await testDb.select().from(payMandates)).toEqual([]);
  });

  it("chains records in order, and never lets two take one place", async () => {
    const book = new DbPaymentBook(testDb);
    await book.appendRecord(signed("h1"));
    await book.appendRecord(signed("h2"));
    expect((await book.recordsOf("p1")).map((one) => one.hash)).toEqual([
      "h1",
      "h2",
    ]);
    await expect(
      testDb.insert(payRecords).values({
        hash: "h3",
        userId: "p1",
        seq: 2,
        keyId: "k",
        signature: "s",
        record: signed("h3").record,
      })
    ).rejects.toThrow(/Failed query/u);
  });

  it("keeps a record's AP2 export beside it and reads it back, and a record without one has none", async () => {
    // The memory book kept `ap2` and this one dropped it (the p6-p7 cold check): the export is
    // signed by itself, outside `record`, so it needs a column of its own to survive a restart.
    const book = new DbPaymentBook(testDb);
    const exported = "header.payload.signature~disclosure~";
    await book.appendRecord({ ...signed("h1"), ap2: exported });
    await book.appendRecord(signed("h2"));
    const [first, second] = await book.recordsOf("p1");
    expect(first?.ap2).toBe(exported);
    expect(second).toEqual(signed("h2"));
    expect(second && "ap2" in second).toBe(false);
  });

  it("forgets every mandate, payment and record of one person", async () => {
    const book = new DbPaymentBook(testDb);
    await book.putMandate(mandate());
    await book.claim(payment("k1"));
    expect(await book.forget("p1")).toBe(2);
    expect(await book.mandatesOf("p1")).toEqual([]);
  });
});
