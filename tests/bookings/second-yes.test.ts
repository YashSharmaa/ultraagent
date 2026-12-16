/**
 * QA test of the booking desk's own safeguard (R2Y1): a second yes for the same table never books
 * a second time while the first may have booked. The tool gives every call its own approval id, so
 * a model that tries again after "unclear", with the person's fresh yes, reaches the desk under a
 * new attempt key. The desk must read the first one back, not press again.
 */
import { describe, expect, it } from "vitest";
import { BookingDesk } from "@core/bookings/desk";
import type { BookingYes } from "@core/bookings/desk";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { BookingAsk } from "@core/bookings/model";
import { routesFor } from "@core/bookings/routes";
import type { Ctl } from "@core/ports/common";
import { createTheForkPort } from "@adapters/reservations/thefork-api/port";
import { fakeTheFork } from "@adapters/reservations/thefork-api/tests/fake";

const ctl: Ctl = { market: "fr", signal: new AbortController().signal };
const now = Date.parse("2026-11-14T10:00:00Z");
const venueId = "c564869f-225a-4cb6-b124-2214a6216ec1";
const guest = {
  givenName: "Standin",
  familyName: "Placeholder",
  email: "stand-in@example.com",
  phone: "+12025550100",
};
const evening = Array.from(
  { length: 12 },
  (_, index) =>
    `${String(17 + Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`
);

function harness(faults: readonly string[]) {
  const fake = fakeTheFork({ open: evening, faults: new Set(faults) });
  // Every press that could book, counted on the wire: the partner's own double-booking check must
  // never be what stops a second one.
  const presses = { count: 0, moves: 0, cancels: 0 };
  const counted: typeof fetch = (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (
      request.method === "POST" &&
      /\/restaurants\/[^/]+\/reservations$/u.test(path)
    )
      presses.count += 1;
    if (request.method === "PATCH" && /\/reservations\/[^/]+$/u.test(path))
      presses.moves += 1;
    if (request.method === "PATCH" && path.endsWith("/cancel"))
      presses.cancels += 1;
    return fake.fetch(request);
  };
  const { partner } = createTheForkPort({
    env: { THEFORK_CLIENT_ID: "fake-id", THEFORK_CLIENT_SECRET: "fake-secret" },
    fetch: counted,
    routeFor: () => {
      throw new Error("no model here");
    },
    now: () => now,
  });
  let serial = 0;
  const desk = new BookingDesk({
    ledger: new MemoryBookingLedger(),
    now: () => now,
    newId: () => `bk${String((serial += 1))}`,
    reminders: () => Promise.resolve(),
    partners: [partner],
    agentName: "Agent",
    currency: "EUR",
  });
  const ask: BookingAsk = {
    vertical: "table",
    venue: {
      name: "Lupa Osteria",
      partnerVenueId: venueId,
      timeZone: "Europe/Paris",
    },
    at: "2026-11-20T19:30",
    partySize: 2,
  };
  const routes = routesFor(ask.venue, {
    partners: [{ port: partner, venueId }],
    profile: undefined,
    siteAllowed: false,
    callsOn: false,
    onlineBooking: true,
    country: "FR",
  });
  let yeses = 0;
  const yes = (over: Partial<BookingYes> = {}): BookingYes => ({
    action: "book",
    venueName: ask.venue.name,
    at: ask.at,
    partySize: 2,
    approvalId: `call-${String((yeses += 1))}`,
    ...over,
  });
  const book = (given: BookingYes, over: Partial<BookingAsk> = {}) =>
    desk.book({
      ownerRef: "p1",
      ask: { ...ask, ...over },
      yes: given,
      guest,
      routes,
      ctl,
    });
  return { fake, desk, book, yes, presses };
}

describe("a second yes for the same table (R2Y1)", () => {
  it("after an unclear answer reads the first back and never presses again", async () => {
    const run = harness(["answer_lost"]);
    const first = await run.book(run.yes());
    expect(first.kind).toBe("unclear");
    expect(run.fake.reservations).toHaveLength(1);
    // The model asks again and the person says yes again: a new call, a new approval id.
    const second = await run.book(run.yes());
    expect(run.presses.count).toBe(1);
    expect(run.fake.reservations).toHaveLength(1);
    expect(second.kind).toBe("unclear");
    if (!("record" in second) || !("record" in first)) {
      throw new Error(`expected a record, got ${second.kind}`);
    }
    expect(second.record.id).toBe(first.record.id);
  });

  it("after it booked gives the same booking back, with one reservation", async () => {
    const run = harness([]);
    const first = await run.book(run.yes());
    expect(first.kind).toBe("booked");
    const second = await run.book(run.yes({ venueName: " lupa osteria " }), {
      venue: {
        name: " lupa osteria ",
        partnerVenueId: venueId,
        timeZone: "Europe/Paris",
      },
    });
    expect(second.kind).toBe("booked");
    expect(run.presses.count).toBe(1);
    expect(run.fake.reservations).toHaveLength(1);
  });

  it("still books another time, another party, or again once the first is cancelled", async () => {
    const run = harness([]);
    const first = await run.book(run.yes());
    if (first.kind !== "booked") throw new Error(first.kind);
    const later = await run.book(run.yes({ at: "2026-11-20T21:00" }), {
      at: "2026-11-20T21:00",
    });
    expect(later.kind).toBe("booked");
    const bigger = await run.book(
      run.yes({ at: "2026-11-21T20:00", partySize: 4 }),
      { at: "2026-11-21T20:00", partySize: 4 }
    );
    expect(bigger.kind).toBe("booked");
    expect(run.fake.reservations).toHaveLength(3);
    const cancelled = await run.desk.cancel({
      record: first.record,
      yes: run.yes({ action: "cancel", bookingId: first.record.id }),
      guest,
      ctl,
    });
    expect(cancelled.kind).toBe("cancelled");
    const again = await run.book(run.yes());
    expect(again.kind).toBe("booked");
    expect(run.fake.reservations).toHaveLength(4);
  });
});

/** Eight runs of one call at once, as a replayed step or a doubled delivery would start them. */
const eight = <T>(run: () => Promise<T>) =>
  Promise.all(Array.from({ length: 8 }, run));

describe("one table yes run eight times at once presses once (F2Y7d, CRT1)", () => {
  it("books once, and every other run is unclear or the first's booking", async () => {
    const run = harness([]);
    const yes = run.yes();
    const results = await eight(() => run.book(yes));
    expect(run.presses.count).toBe(1);
    expect(run.fake.reservations).toHaveLength(1);
    expect(results.filter((one) => one.kind === "booked")).toHaveLength(1);
    expect(
      results.every((one) => one.kind === "booked" || one.kind === "unclear")
    ).toBe(true);
    const ids = new Set(
      results.map((one) => ("record" in one ? one.record.id : ""))
    );
    expect([...ids]).toHaveLength(1);
  });

  it("moves once", async () => {
    const run = harness([]);
    const first = await run.book(run.yes());
    if (first.kind !== "booked") throw new Error(first.kind);
    const move = run.yes({
      action: "change",
      bookingId: first.record.id,
      at: "2026-11-20T21:00",
    });
    const moves = await eight(() =>
      run.desk.change({
        record: first.record,
        to: { at: "2026-11-20T21:00", partySize: 2 },
        yes: move,
        guest,
        ctl,
      })
    );
    expect(run.presses.moves).toBe(1);
    expect(moves.filter((one) => one.kind === "changed")).toHaveLength(1);
  });

  it("cancels once", async () => {
    const run = harness([]);
    const first = await run.book(run.yes());
    if (first.kind !== "booked") throw new Error(first.kind);
    const cancel = run.yes({ action: "cancel", bookingId: first.record.id });
    const cancels = await eight(() =>
      run.desk.cancel({ record: first.record, yes: cancel, guest, ctl })
    );
    expect(run.presses.cancels).toBe(1);
    expect(cancels.filter((one) => one.kind === "cancelled")).toHaveLength(1);
    expect(cancels.filter((one) => one.kind === "unclear")).toHaveLength(7);
  });
});
