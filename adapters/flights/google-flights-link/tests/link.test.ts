/**
 * Google Flights' structured search (decision RR8): the `tfs` protobuf its own results pages carry,
 * written field by field, in the market's country, language and currency. Opened live on
 * 2026-11-09 through our egress guard and through Chrome's own network: results both ways.
 */
import { describe, expect, it } from "vitest";
import { flightSearchLink, flightSearchTfs } from "../port";

describe("the structured flight search (RR8)", () => {
  it("writes one leg, one adult, economy and one way, as Google's own pages do", () => {
    const tfs = flightSearchTfs({
      from: "blr",
      to: "SIN",
      departOn: "2026-12-12",
      adults: 1,
    });
    expect(Buffer.from(tfs, "base64url").toString("hex")).toBe(
      // legs (3): date (2), from (13), to (14); traveller (8); cabin (9); one way (19)
      "1a1a120a323032362d31322d31326a051203424c527205120353494e40014801980102"
    );
  });

  it("writes a return leg, the stops and every traveller, and the cabin", () => {
    const bytes = Buffer.from(
      flightSearchTfs({
        from: "SYD",
        to: "DEL",
        departOn: "2026-12-11",
        returnOn: "2026-12-20",
        adults: 2,
        cabin: "business",
        maxStops: 1,
      }),
      "base64url"
    ).toString("hex");
    // Two legs, the second from DEL back to SYD, each with at most one stop (field 5).
    expect(bytes.match(/1a1c/gu)).toHaveLength(2);
    expect(bytes).toContain("2801");
    expect(bytes).toContain("6a0512034445"); // from DEL on the way back
    // Two adults, business (3), a round trip (1).
    expect(bytes.endsWith("400140014803980101")).toBe(true);
  });

  it("is a link in the market's country, language and currency", () => {
    const query = { from: "BLR", to: "SIN", departOn: "2026-12-12", adults: 1 };
    const india = new URL(flightSearchLink(query, "in"));
    expect(india.origin + india.pathname).toBe(
      "https://www.google.com/travel/flights/search"
    );
    expect(Object.fromEntries(india.searchParams)).toMatchObject({
      hl: "en",
      gl: "IN",
      curr: "INR",
    });
    expect(
      new URL(flightSearchLink(query, "au")).searchParams.get("curr")
    ).toBe("AUD");
    expect(new URL(flightSearchLink(query)).searchParams.has("gl")).toBe(false);
    // The free-text form that errored for a browser is gone.
    expect(india.searchParams.has("q")).toBe(false);
  });
});
