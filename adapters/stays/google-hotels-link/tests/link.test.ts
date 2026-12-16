/**
 * Google Hotels' structured search (decision FS1): the place in `q`, and the dates and guests in
 * `ts`, the protobuf its own results pages carry, written field by field, in the market's country,
 * language and currency. Read off its own pages and opened live on 2026-11-10: Marina Bay for 12 to
 * 14 Dec with two adults, and Baga for 20 to 22 Dec with one, each showing those days in its own
 * check-in and check-out boxes.
 */
import { describe, expect, it } from "vitest";
import {
  createGoogleHotelsLinkPort,
  hotelSearchLink,
  staySearchTs,
} from "../port";

const marinaBay = {
  near: "Marina Bay, Singapore",
  checkIn: "2026-12-12",
  checkOut: "2026-12-14",
  guests: 2,
  rooms: 1,
};

describe("the structured hotel search (FS1)", () => {
  it("writes the stay and the guests as Google Hotels' own pages do", () => {
    // The `ts` the live check opened, byte for byte: one (1), two adults (2), the stay (3).
    expect(staySearchTs(marinaBay)).toBe(
      "CAESCgoCCAMKAggDEAAaGBIWEhQKBwjqDxAMGAwSBwjqDxAMGA4YAg"
    );
    // Baga's, as opened live: one adult, then 2026-12-20 (0x14) to 2026-12-22 (0x16), two nights.
    const baga = staySearchTs({
      ...marinaBay,
      near: "Baga, Goa",
      checkIn: "2026-12-20",
      checkOut: "2026-12-22",
      guests: 1,
    });
    expect(baga).toBe("CAESBgoCCAMQABoYEhYSFAoHCOoPEAwYFBIHCOoPEAwYFhgC");
    // With a currency (5, within it 1 and 7), as opened live: Marina Bay priced "SGD 568" from
    // India, where `curr=SGD` alone left it in rupees.
    expect(staySearchTs({ ...marinaBay, guests: 1 }, "SGD")).toBe(
      "CAESBgoCCAMQABoYEhYSFAoHCOoPEAwYDBIHCOoPEAwYDhgCKgcKBToDU0dE"
    );
    expect(Buffer.from(baga ?? "", "base64url").toString("hex")).toBe(
      "080112060a0208031000" +
        "1a18121612140a0708ea0f100c1814120708ea0f100c18161802"
    );
  });

  it("counts the nights across a month's end and a year's end", () => {
    const hex = (checkIn: string, checkOut: string) =>
      Buffer.from(
        staySearchTs({ ...marinaBay, checkIn, checkOut }) ?? "",
        "base64url"
      ).toString("hex");
    expect(hex("2026-12-30", "2027-01-02").endsWith("1803")).toBe(true);
    expect(hex("2027-02-27", "2027-03-01").endsWith("1802")).toBe(true);
  });

  it("writes no dates it would not take: none, a backwards stay, or one past 30 nights", () => {
    expect(
      staySearchTs({ ...marinaBay, checkOut: "2026-12-12" })
    ).toBeUndefined();
    expect(
      staySearchTs({ ...marinaBay, checkOut: "2026-12-10" })
    ).toBeUndefined();
    expect(
      staySearchTs({ ...marinaBay, checkOut: "2027-02-12" })
    ).toBeUndefined();
    expect(
      staySearchTs({ ...marinaBay, checkIn: "12/12/2026" })
    ).toBeUndefined();
    expect(
      staySearchTs({ ...marinaBay, checkIn: "2026-13-01" })
    ).toBeUndefined();
    // Without them the link still opens the place, and its own calendar picks the days.
    const undated = new URL(
      hotelSearchLink({ ...marinaBay, checkOut: "2026-12-12" }, "in")
    );
    expect(undated.searchParams.has("ts")).toBe(false);
    expect(undated.searchParams.get("q")).toBe(
      "hotels near Marina Bay, Singapore"
    );
  });

  it("is a link in the market's country, language and currency", () => {
    const india = new URL(hotelSearchLink(marinaBay, "in"));
    expect(india.origin + india.pathname).toBe(
      "https://www.google.com/travel/search"
    );
    expect(Object.fromEntries(india.searchParams)).toMatchObject({
      q: "hotels near Marina Bay, Singapore",
      hl: "en",
      gl: "IN",
      curr: "INR",
      ts: staySearchTs(marinaBay, "INR"),
    });
    expect(
      Buffer.from(india.searchParams.get("ts") ?? "", "base64url").toString(
        "hex"
      )
    ).toMatch(/2a070a053a03494e52$/u);
    expect(
      new URL(hotelSearchLink(marinaBay, "au")).searchParams.get("curr")
    ).toBe("AUD");
    // A limit given in another currency is searched in it, wherever they are.
    const inSgd = new URL(
      hotelSearchLink({ ...marinaBay, currency: "sgd" }, "in")
    );
    expect(inSgd.searchParams.get("curr")).toBe("SGD");
    expect(inSgd.searchParams.get("ts")).toBe(staySearchTs(marinaBay, "SGD"));
    expect(inSgd.searchParams.get("gl")).toBe("IN");
    expect(
      new URL(
        hotelSearchLink({ ...marinaBay, currency: "dollars" }, "in")
      ).searchParams.get("curr")
    ).toBe("INR");
    expect(new URL(hotelSearchLink(marinaBay)).searchParams.has("gl")).toBe(
      false
    );
  });

  it("hands back one link for their dates, which books nothing", async () => {
    const port = createGoogleHotelsLinkPort();
    const found = await port.search(marinaBay, {
      market: "in",
      signal: new AbortController().signal,
    });
    expect(port.books).toBe(false);
    expect(found.offers).toHaveLength(1);
    expect(found.offers[0]).toMatchObject({
      vertical: "stay",
      supplier: "Google Hotels",
      completion: "link",
      startsAt: "2026-12-12",
      endsAt: "2026-12-14",
    });
    expect(new URL(found.offers[0]?.link ?? "").searchParams.get("ts")).toBe(
      staySearchTs(marinaBay, "INR")
    );
  });
});
