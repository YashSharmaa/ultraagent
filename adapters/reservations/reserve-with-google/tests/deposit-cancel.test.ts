/**
 * A booking server that took a booking with a deposit they did not agree to, and then would not
 * cancel it. The booking may stand, so it is never "nothing was booked": the desk holds it as
 * unclear and proves it on a read (decision 3713's "nothing is called cancelled without proof";
 * cold audit 21).
 */
import { describe, expect, it } from "vitest";
import { BookingDesk } from "@core/bookings/desk";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { BookingAsk } from "@core/bookings/model";
import { routesFor } from "@core/bookings/routes";
import { createReserveWithGooglePort } from "../port";
import { fakeBookingServer } from "./fake";

const now = Date.parse("2026-11-14T10:00:00Z");
const ctl = { market: "us", signal: new AbortController().signal };
const openStarts = (day: string) =>
  day === "2026-11-20" || day === "2026-11-21"
    ? Array.from(
        { length: 12 },
        (_, index) =>
          Date.UTC(
            2026,
            10,
            20,
            22 + Math.floor(index / 2),
            index % 2 === 0 ? 0 : 30
          ) / 1000
      )
    : [];

describe("a deposit nobody agreed to, on a booking that cannot be cancelled", () => {
  it("is unclear, never 'nothing was booked'", async () => {
    const fake = fakeBookingServer({
      openStarts,
      faults: new Set(["not_cancellable"]),
      depositMicros: 25_000_000,
    });
    const { partner } = createReserveWithGooglePort({
      env: {
        BOOKING_SERVER_URL: "https://booking.provider.example",
        BOOKING_SERVER_USER: "fake-user",
        BOOKING_SERVER_PASSWORD: "fake-password",
      },
      fetch: fake.fetch,
      routeFor: () => {
        throw new Error("no model here");
      },
      now: () => now,
    });
    const desk = new BookingDesk({
      ledger: new MemoryBookingLedger(),
      now: () => now,
      newId: () => "bk1",
      reminders: () => Promise.resolve(),
      partners: [partner],
      agentName: "Agent",
      currency: "USD",
    });
    const ask: BookingAsk = {
      vertical: "table",
      venue: {
        name: "Lupa Osteria",
        partnerVenueId: "merchant-1/dining",
        timeZone: "America/New_York",
      },
      at: "2026-11-20T19:30",
      partySize: 2,
    };
    const result = await desk.book({
      ownerRef: "p1",
      ask,
      yes: {
        action: "book",
        venueName: ask.venue.name,
        at: ask.at,
        partySize: 2,
        approvalId: "y1",
      },
      guest: {
        givenName: "Standin",
        familyName: "Placeholder",
        email: "stand-in@example.com",
        phone: "+12025550100",
      },
      routes: routesFor(ask.venue, {
        partners: [{ port: partner, venueId: "merchant-1/dining" }],
        profile: undefined,
        siteAllowed: false,
        callsOn: false,
        onlineBooking: true,
        country: "US",
      }),
      ctl,
    });
    expect(
      fake.bookings.filter((one) => one.status === "CONFIRMED")
    ).toHaveLength(1);
    expect(result.kind).toBe("unclear");
  });
});
