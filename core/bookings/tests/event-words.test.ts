/** An event's booking says tickets, where a table's says people (round 2b, TX-6). */
import { describe, expect, it } from "vitest";
import { recordOf } from "@tests/helpers/market-booking";
import { bookingLine } from "../find";
import { partiesIn } from "../reading";

const table = recordOf({
  via: "district-tickets-link",
  route: "site",
  venueName: "PVR Lakeview",
  timeZone: "Asia/Kolkata",
  at: "2026-12-05T19:30",
  partySize: 2,
  code: "TKT4202X7",
  changeInPlace: false,
});

describe("an event's words", () => {
  it("names tickets for an event, and people for a table", () => {
    expect(bookingLine({ ...table, vertical: "event" })).toMatch(/2 tickets$/u);
    expect(bookingLine({ ...table, vertical: "event", partySize: 1 })).toMatch(
      /1 ticket$/u
    );
    expect(bookingLine(table)).toMatch(/2 people$/u);
  });

  it("reads a count of tickets from a page", () => {
    expect([...partiesIn("Order summary: 3 tickets, Row F")]).toEqual([3]);
  });
});
