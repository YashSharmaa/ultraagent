/**
 * Test 6's made-up fare web (F02): the flight search's own results page, where the flight kind's
 * browser starts since RR8, and the airline checkout it links to, as far as the card page.
 */
import { describe, expect, it } from "vitest";
import { fareSite, flightSearchHost } from "../acceptance-fares";

const now = new Date("2026-11-14T06:00:00Z");
const get = (host: string, path: string) =>
  fareSite(host, new URL(path, "http://fares.invalid"), now);

describe("test 6's made-up fare web", () => {
  it("serves the flight search's results where the flight kind starts, in the shape the fare reader reads", () => {
    const results = get(
      flightSearchHost,
      "/travel/flights?tfs=CBwQAhoeEgoyMDI2LTExLTIw&gl=US&hl=en&curr=USD"
    );
    expect(results?.status).toBe(200);
    expect(results?.html).toContain("Returned 4 results");
    expect(results?.html).toContain("Cheapest from $540");
    expect(results?.html).toContain("(DEL)");
    expect(results?.html).toContain("(SYD)");
    expect(results?.html).toContain("every flight and fare here is made up");
    expect(results?.html).toContain(
      "http://www.makemytrip.com/flights/passengers?flight=AI300&amp;date=2026-11-20"
    );
  });

  it("serves nothing else on that host, so the rest of it stays unserved and counted", () => {
    expect(get(flightSearchHost, "/search?q=flights")).toBeUndefined();
    expect(get("www.example.org", "/travel/flights")).toBeUndefined();
  });

  it("takes a picked fare through the passengers and review pages to the card page", () => {
    const passengers = get(
      "www.makemytrip.com",
      "/flights/passengers?flight=AI300&date=2026-11-20"
    );
    expect(passengers?.html).toContain("Fare $612.00 per adult");
    const review = get(
      "www.makemytrip.com",
      "/flights/review?flight=AI300&date=2026-11-20&name=Asha+Rao"
    );
    expect(review?.html).toContain("Total to pay now: $612.00");
    expect(review?.html).toContain("Pay now");
    expect(
      get("www.makemytrip.com", "/flights/payment?flight=AI300&date=2026-11-20")
        ?.html
    ).toContain("Card number");
  });
});
