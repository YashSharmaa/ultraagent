/**
 * Seats by rule, the checkout's charges, and what follows a ticket order: the proof, the tickets in
 * the chat, the calendar entry, the reminder with the venue and the time, and change, transfer or
 * cancel only where the seller allows it. Made-up shows.
 */
import { describe, expect, it } from "vitest";
import { chargesOn, moneyText } from "@core/tickets/charges";
import { pickSeats, readSeatRule, seatWords } from "@core/tickets/seats";
import type { Seat } from "@core/tickets/seats";
import { afterSaleLines, sellerById, sellersFor } from "@core/tickets/sellers";
import type { TicketSeller } from "@core/tickets/sellers";
import {
  afterSaleAnswer,
  calendarEntry,
  proofOfTicketPage,
  ticketRecord,
  ticketReminders,
  ticketsInChat,
} from "@core/tickets/follow-ups";

const seller = (id: string): TicketSeller => {
  const found = sellerById(id);
  if (!found) throw new Error(id);
  return found;
};

function map(
  rows: number,
  perRow: number,
  sold: readonly string[],
  price: (row: number) => number
): Seat[] {
  const seats: Seat[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let number = 1; number <= perRow; number += 1) {
      const label = `${String.fromCharCode(65 + row)}${String(number)}`;
      seats.push({
        ref: label,
        row: String.fromCharCode(65 + row),
        number,
        label,
        available: !sold.includes(label),
        price: { amountMinor: price(row), currency: "INR" },
      });
    }
  }
  return seats;
}

describe("a seat rule in words", () => {
  it("reads the founders' example: two together, middle, under ₹800 each", () => {
    expect(readSeatRule("two together, middle, under ₹800", "INR")).toEqual({
      count: 2,
      together: true,
      position: "middle",
      maxEach: { amountMinor: 80000, currency: "INR" },
    });
  });

  it("reads a total, an aisle, the back, a count in digits, and a market's own dollar", () => {
    expect(
      readSeatRule("4 tickets on the aisle, under $100 total", "USD")
    ).toMatchObject({
      count: 4,
      position: "aisle",
      maxTotal: { amountMinor: 10000, currency: "USD" },
    });
    expect(
      readSeatRule("3 seats near the back, max $25 each", "AUD")
    ).toMatchObject({
      count: 3,
      position: "back",
      maxEach: { amountMinor: 2500, currency: "AUD" },
    });
    expect(
      readSeatRule("one ticket, wheelchair accessible", "USD")
    ).toMatchObject({
      count: 1,
      together: false,
      accessible: true,
    });
  });
});

const prices = (row: number) =>
  [40000, 50000, 60000, 60000, 60000, 90000][Math.min(row, 5)] ?? 0;

describe("picking seats", () => {
  it("picks two side by side in the middle, under the price, skipping sold seats", () => {
    const seats = map(8, 12, ["D6", "D7", "E6", "E7"], prices);
    const pick = pickSeats(
      seats,
      readSeatRule("two together, middle, under ₹800", "INR")
    );
    expect(pick.kind).toBe("picked");
    if (pick.kind !== "picked") return;
    expect(pick.seats.map((seat) => seat.label)).not.toContain("D6");
    expect(pick.seats[0]?.row).toBe(pick.seats[1]?.row);
    expect(
      Math.abs((pick.seats[0]?.number ?? 0) - (pick.seats[1]?.number ?? 0))
    ).toBe(1);
    expect(pick.total?.amountMinor).toBeLessThanOrEqual(160000);
  });

  it("never splits a pair that asked to sit together, and offers the closest instead", () => {
    // Every other seat sold: there is no pair.
    const sold = map(2, 6, [], () => 1000)
      .filter((seat) => seat.number % 2 === 0)
      .map((seat) => seat.label);
    const pick = pickSeats(
      map(2, 6, sold, () => 1000),
      readSeatRule("two together", "INR")
    );
    expect(pick).toMatchObject({ kind: "none", why: "not_together" });
    expect(pick.kind === "none" ? pick.closest : undefined).toHaveLength(2);
  });

  it("says over the price, and fails closed on a seat with no price", () => {
    expect(
      pickSeats(
        map(4, 6, [], () => 90000),
        readSeatRule("two together under ₹800", "INR")
      )
    ).toMatchObject({
      kind: "none",
      why: "over_price",
    });
    const unpriced: Seat[] = map(2, 6, [], () => 0).map((seat) => ({
      ref: seat.ref,
      row: seat.row,
      number: seat.number,
      label: seat.label,
      available: seat.available,
    }));
    expect(
      pickSeats(unpriced, readSeatRule("two under ₹800", "INR"))
    ).toMatchObject({ kind: "none" });
  });

  it("says when there are not enough seats left", () => {
    const seats = map(1, 3, ["A1", "A2"], () => 100);
    expect(pickSeats(seats, readSeatRule("two together", "INR"))).toMatchObject(
      {
        kind: "none",
        why: "not_enough",
      }
    );
    expect(seatWords(seats.slice(0, 3))).toBe("A1, A2 and A3");
  });
});

describe("a checkout's charges", () => {
  it("names every fee and checks the parts make the total", () => {
    const charges = chargesOn(
      [
        "Seats D5, D6",
        "Tickets (2) ₹900.00",
        "Convenience fee ₹106.20",
        "Total ₹1,006.20",
      ].join("\n"),
      "INR"
    );
    expect(charges).toEqual({
      tickets: { amountMinor: 90000, currency: "INR" },
      fees: [
        {
          label: "Convenience fee",
          amount: { amountMinor: 10620, currency: "INR" },
        },
      ],
      total: { amountMinor: 100620, currency: "INR" },
      addsUp: true,
    });
    expect(moneyText({ amountMinor: 100620, currency: "INR" })).toBe(
      "₹1,006.20"
    );
    expect(chargesOn("Tickets $30.00\nTotal $34.00", "USD")?.addsUp).toBe(
      false
    );
    expect(chargesOn("Tickets $30.00", "USD")).toBeUndefined();
  });
});

describe("before the yes", () => {
  it("says what each seller lets them do afterwards, and plainly when it is nothing", () => {
    expect(afterSaleLines(seller("pvr-inox")).join(" ")).toContain("No swaps.");
    const final = seller("moshtix");
    expect(
      afterSaleLines({
        ...final,
        afterSale: { ...final.afterSale, transfer: "no" },
      }).join(" ")
    ).toContain("can't be cancelled, changed or transferred");
    expect(afterSaleLines(seller("ticketmaster")).join(" ")).toContain(
      "no refund for a change of plans"
    );
    expect(afterSaleLines(seller("hoyts")).join(" ")).toContain(
      "30 minutes before"
    );
    expect(sellersFor("in").map((one) => one.id)).toEqual([
      "bookmyshow",
      "district",
      "pvr-inox",
      "eventbrite",
    ]);
    expect(sellersFor("au", "cinema").map((one) => one.id)).toEqual([
      "event-cinemas",
      "hoyts",
      "village-cinemas",
    ]);
  });
});

describe("after the order", () => {
  const ask = { title: "Sample Film", at: "2026-12-05T19:30", count: 2 };
  const confirmation = [
    "Booking confirmed",
    "Order number TKT4202X7",
    "Sample Film",
    "Sat 5 Dec 2026, 7:30 PM",
    "2 tickets",
  ].join("\n");
  const rules = {
    code: /order number[:\s#]*([A-Z0-9-]{5,20})/iu,
    done: /booking confirmed/iu,
  };

  it("proves the order only on its own code, day, time, count and title", () => {
    expect(proofOfTicketPage(ask, confirmation, rules)).toEqual({
      kind: "proved",
      code: "TKT4202X7",
    });
    expect(
      proofOfTicketPage({ ...ask, count: 3 }, confirmation, rules)
    ).toMatchObject({
      kind: "mismatch",
      differs: ["party"],
    });
    expect(
      proofOfTicketPage(
        ask,
        confirmation.replace("Booking confirmed", "Processing"),
        rules
      )
    ).toMatchObject({
      kind: "unproved",
    });
    expect(
      proofOfTicketPage(
        ask,
        "Sorry, those seats are no longer available.",
        rules
      )
    ).toMatchObject({
      kind: "refuted",
    });
  });

  function made(id: string, now = Date.UTC(2026, 11, 1)) {
    return ticketRecord({
      id: "b1",
      ownerRef: "owner-ref",
      seller: seller(id),
      via: id,
      route: "site",
      proof: { kind: "proved", code: "TKT4202X7" },
      ask,
      venue: {
        name: "Sample Hall",
        timeZone: "Australia/Sydney",
        address: "1 Sample St, Sydney",
      },
      seats: [
        { ref: "x", row: "D", number: 5, label: "D5", available: true },
        { ref: "y", row: "D", number: 6, label: "D6", available: true },
      ],
      total: { amountMinor: 4038, currency: "AUD" },
      orderPage: "https://hoyts.tickets.example/order",
      durationMinutes: 130,
      now,
    });
  }

  it("puts the tickets in the chat, with where they are", () => {
    const { record, details } = made("hoyts");
    expect(record).toMatchObject({
      vertical: "event",
      status: "confirmed",
      partySize: 2,
      confirmationCode: "TKT4202X7",
    });
    const lines = ticketsInChat(record, details, seller("hoyts"));
    expect(lines.join(" ")).toContain("Seats D5, D6.");
    expect(lines.join(" ")).toContain("QR code is on the order page");
    expect(lines.at(-1)).toBe("https://hoyts.tickets.example/order");
    const app = ticketsInChat(
      record,
      { ...details, delivery: { kind: "app" } },
      seller("ticketmaster")
    );
    expect(app.join(" ")).toContain("in the Ticketmaster app");
  });

  it("makes the calendar entry in the venue's own time, invites no one, and ends when the film does", () => {
    const { record, details } = made("hoyts");
    const entry = calendarEntry(record, details, seller("hoyts"));
    expect(entry).toMatchObject({
      summary: "Sample Film",
      start: "2026-12-05T19:30:00",
      end: "2026-12-05T21:40:00",
      timeZone: "Australia/Sydney",
      location: "Sample Hall, 1 Sample St, Sydney",
      attendees: [],
    });
    expect(entry?.description).toContain("Seats D5, D6.");
  });

  it("reminds before the show with the venue, the time, the seats and the tickets", () => {
    const { record, details } = made("hoyts");
    const reminders = ticketReminders(
      record,
      details,
      seller("hoyts"),
      Date.UTC(2026, 11, 1)
    );
    const before = reminders.find((one) => one.kind === "before");
    expect(before?.lines).toEqual([
      "Reminder: Sample Film at 7:30 pm, Sat 5 Dec.",
      "Sample Hall, 1 Sample St, Sydney.",
      "Seats D5, D6.",
      "Tickets: https://hoyts.tickets.example/order",
    ]);
    // Four hours before the show, on the venue's clock.
    expect(before?.dueAt).toBe(Date.parse("2026-12-05T15:30:00+11:00"));
  });

  it("answers change, transfer and cancel by what the seller allows, before and after its cutoff", () => {
    const { record, details } = made("hoyts");
    const cancel = afterSaleAnswer({
      record,
      details,
      seller: seller("hoyts"),
      intent: "cancel",
      now: Date.UTC(2026, 11, 1),
      canCancelHere: true,
    });
    expect(cancel).toMatchObject({ can: true, route: "here" });
    expect(cancel.lines.join(" ")).toContain("booking fee isn't refunded");
    const late = afterSaleAnswer({
      record,
      details,
      seller: seller("hoyts"),
      intent: "cancel",
      now: Date.parse("2026-12-05T19:10:00+11:00"),
      canCancelHere: true,
    });
    expect(late).toMatchObject({ can: false });
    expect(late.lines[0]).toContain("30 minutes before");
    const transfer = afterSaleAnswer({
      record,
      details,
      seller: seller("hoyts"),
      intent: "transfer",
      now: 0,
      canCancelHere: false,
    });
    expect(transfer).toMatchObject({ can: false, route: "none" });
    const tm = made("ticketmaster");
    const tmCancel = afterSaleAnswer({
      ...tm,
      seller: seller("ticketmaster"),
      intent: "cancel",
      now: 0,
      canCancelHere: false,
    });
    expect(tmCancel.can).toBe(false);
    expect(tmCancel.lines).toContain(
      "You could transfer them to someone who can go."
    );
    const varies = afterSaleAnswer({
      ...made("district"),
      seller: seller("district"),
      intent: "cancel",
      now: 0,
      canCancelHere: false,
    });
    expect(varies).toMatchObject({ can: true, route: "link" });
    expect(varies.lines[0]).toContain("up to the organiser");
  });
});
