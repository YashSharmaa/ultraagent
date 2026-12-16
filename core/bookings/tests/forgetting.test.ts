/**
 * Which ledgers "forget my bookings" takes (C2-4, decision CRT4): both the forget's terms and the
 * person's own words in this request must name a ledger whole. Made-up words only.
 */
import { describe, expect, it } from "vitest";
import { ledgersNamed } from "../forgetting";

const none = { bookings: false, appointments: false, orders: false };

describe("the ledgers a forget names", () => {
  it("takes bookings and appointments for my bookings, appointments alone, and orders only by name", () => {
    expect(
      ledgersNamed({ about: ["my bookings"], ownWords: "forget my bookings" })
    ).toEqual({ bookings: true, appointments: true, orders: false });
    expect(
      ledgersNamed({
        about: ["all my appointments"],
        ownWords: "delete all my appointments please",
      })
    ).toEqual({ bookings: false, appointments: true, orders: false });
    expect(
      ledgersNamed({ about: ["orders"], ownWords: "Forget my orders." })
    ).toEqual({ bookings: false, appointments: false, orders: true });
    expect(
      ledgersNamed({
        about: ["reservations", "orders"],
        ownWords: "forget my reservations and my orders",
      })
    ).toEqual({ bookings: true, appointments: true, orders: true });
  });

  it("takes nothing for one named booking, a model's word alone, or their word alone", () => {
    expect(
      ledgersNamed({
        about: ["Lupa booking"],
        ownWords: "forget my booking at Lupa",
      })
    ).toEqual(none);
    expect(
      ledgersNamed({ about: ["bookings"], ownWords: "forget the Goa trip" })
    ).toEqual(none);
    expect(
      ledgersNamed({ about: ["Goa"], ownWords: "forget my bookings in Goa" })
    ).toEqual(none);
    // Orders said, bookings asked: neither matches the other.
    expect(
      ledgersNamed({ about: ["bookings"], ownWords: "forget my orders" })
    ).toEqual(none);
  });
});
