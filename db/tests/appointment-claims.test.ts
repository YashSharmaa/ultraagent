/**
 * The appointment ledger's two claims on real SQL (F2Y7d, decision CRT1): a first record is
 * written by one caller of eight at once, and one yes is marked on a standing record by one caller
 * of eight at once. A record kept the ordinary way is still an upsert, and a forget takes them all.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppointmentRecord } from "@core/appointments/record";
import { appointmentRecords } from "@db/schema/appointments";
import { user } from "@db/schema/auth";
import { DbAppointmentLedger } from "@db/services/appointments";

const client = new PGlite();
const testDb = drizzle(client);
const ledger = new DbAppointmentLedger(testDb);

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await testDb.delete(appointmentRecords);
  await testDb.delete(user);
  await testDb
    .insert(user)
    .values([{ id: "p1", name: "n", email: "p1@channel.invalid" }]);
});

afterAll(async () => {
  await client.close();
});

const draft = (over: Partial<AppointmentRecord> = {}): AppointmentRecord => ({
  id: "appt:call-1",
  ownerRef: "p1",
  category: "beauty",
  via: "fake-clinic",
  route: "partner",
  placeName: "Sample Physio",
  service: "Standard consult",
  at: "2026-12-03T10:30",
  timeZone: "America/New_York",
  policy: {},
  status: "unclear",
  ...over,
});

const eight = <T>(run: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 8 }, (_unused, index) => run(index)));

describe("the appointment ledger's claims on real SQL", () => {
  it("lets one of eight first writes win, and keeps the winner's record", async () => {
    const won = await eight((index) =>
      ledger.claim(draft({ placeName: `Place ${String(index)}` }))
    );
    expect(won.filter(Boolean)).toHaveLength(1);
    const kept = await ledger.record("appt:call-1");
    expect(kept?.placeName).toBe(`Place ${String(won.indexOf(true))}`);
  });

  it("marks one yes once of eight, never on a missing record, and a new yes again", async () => {
    await ledger.keep(draft({ status: "confirmed" }));
    const won = await eight(() => ledger.claimYes("appt:call-1", "call-2"));
    expect(won.filter(Boolean)).toHaveLength(1);
    expect((await ledger.record("appt:call-1"))?.lastYes).toBe("call-2");
    expect(await ledger.claimYes("appt:call-1", "call-2")).toBe(false);
    expect(await ledger.claimYes("appt:call-1", "call-3")).toBe(true);
    expect(await ledger.claimYes("appt:none", "call-4")).toBe(false);
    expect(await ledger.forget("p1")).toBe(1);
  });
});
