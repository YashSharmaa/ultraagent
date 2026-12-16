/**
 * Tock's webhook reservation, read in its published model, proves a booking the person made on
 * Tock (decision BKR1), and a cancelled one reads as cancelled.
 */
import { describe, expect, it } from "vitest";
import { proofOfPartner } from "@core/bookings/proof";
import {
  createTockPort,
  reservationFromTock,
  tockReservationSchema,
} from "../port";

const read = (body: string) => {
  const parsed = tockReservationSchema.safeParse(JSON.parse(body));
  return parsed.success ? reservationFromTock(parsed.data) : undefined;
};

const sent = {
  id: 48_213_377,
  confirmationCode: "TK8Q2P4",
  dateTime: "2026-11-21T01:30:00Z",
  partySize: 4,
  partyState: "BOOKED",
  isCancelled: false,
  business: {
    id: 1203,
    timeZone: "America/New_York",
    name: "Made-up Tasting Room",
  },
};

describe("a Tock reservation", () => {
  it("is read on the place's own clock and proves the booking asked", () => {
    const booking = read(JSON.stringify(sent));
    expect(booking).toMatchObject({
      bookingId: "48213377",
      confirmationCode: "TK8Q2P4",
      at: "2026-11-20T20:30",
      partySize: 4,
      status: "confirmed",
    });
    if (!booking) return;
    expect(
      proofOfPartner({ at: "2026-11-20T20:30", partySize: 4 }, booking)
    ).toEqual({ kind: "proved", code: "TK8Q2P4" });
    expect(
      proofOfPartner({ at: "2026-11-20T20:00", partySize: 4 }, booking).kind
    ).toBe("mismatch");
  });

  it("reads a cancelled one as cancelled, and anything else as nothing", () => {
    expect(read(JSON.stringify({ ...sent, isCancelled: true }))?.status).toBe(
      "cancelled"
    );
    expect(read(JSON.stringify({ id: 1 }))).toBeUndefined();
  });

  it("books nothing itself, and hands over Tock's own page", async () => {
    const port = createTockPort();
    expect(port.partner.can.book).toBe(false);
    const list = await port.search(
      { name: "Made-up Tasting Room", partySize: 2, at: "2026-11-20T19:30" },
      { market: "us", signal: new AbortController().signal }
    );
    expect(list.offers[0]?.completion).toBe("link");
    const request = {
      slot: {
        venueId: "1203",
        at: "2026-11-20T19:30",
        partySize: 2,
        policy: {},
      },
      guest: { givenName: "Standin", familyName: "Placeholder" },
      idempotencyKey: "bk-test",
    };
    await expect(
      port.partner.book(request, {
        market: "us",
        signal: new AbortController().signal,
      })
    ).rejects.toThrow(/does not support/u);
  });
});
