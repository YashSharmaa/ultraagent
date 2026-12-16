/**
 * A flight search whose site shows only its error page still ends with a card (W20): where the job
 * may hand back options itself, its assignment says to read the best fares its own search listed
 * into `report_options`, each as its site showed it. A Delhi to Sydney search once got only
 * the site's error page and came back as "No qualifying flight ..." with no card. Pure.
 */
import { describe, expect, it } from "vitest";
import { startInCapCurrency } from "../job-kind";
import { flightWords } from "@tests/helpers/flight-words";

const start = {
  name: "First Flights",
  address: "https://flights.first.example/",
};

describe("a flight search's fallback to its own search listings (W20)", () => {
  it("names the listings' fares as the card when the site shows none, where report_options is granted", () => {
    const told = flightWords("Delhi to Sydney, a Friday", start, {
      listings: true,
    });
    expect(told).toContain(
      "If no site shows fares, call report_options yourself with kind flight: the best fares your own web_search listed, each copied as its listing shows it, citing that search's evidence_id, so they still get a card."
    );
    // In the first step, before the step before payment and the hand-back.
    expect(told.indexOf("If no site shows fares")).toBeLessThan(
      told.indexOf("2. Only if they asked")
    );
  });

  it("is exactly as before where the job cannot hand back options itself", () => {
    const before = flightWords("Delhi to Sydney, a Friday", start);
    expect(
      flightWords("Delhi to Sydney, a Friday", start, { listings: false })
    ).toBe(before);
    expect(before).not.toContain("If no site shows fares");
    expect(before).toContain(
      "Where few meet every limit, read the closest, so they always get a card."
    );
  });
});

/**
 * A search with a stated cap searches in the cap's currency (OJ-5): the replay's "$900" flight from
 * India searched in rupees, so the cap check could never compare a total with it and, failing
 * closed, asked at every step (phase B's known issue). Their own words decide it, never a model's.
 */
describe("a search started in the currency of their cap (OJ-5)", () => {
  const site = {
    name: "First Flights",
    address: "https://flights.first.example/search",
    marketParams: { country: "gl", language: "hl", currency: "curr" },
  };

  it("carries a dollar cap's currency from a rupee market's start", () => {
    const moved = startInCapCurrency(
      site,
      "Lisbon to Boston on 14 March, one stop at most, under $900"
    );
    expect(new URL(moved?.address ?? "").searchParams.get("curr")).toBe("USD");
    expect(moved?.name).toBe("First Flights");
  });

  it("reads a cap in another order and another script", () => {
    expect(
      new URL(
        startInCapCurrency(site, "मुंबई से सिंगापुर, max ₹45,000")?.address ?? ""
      ).searchParams.get("curr")
    ).toBe("INR");
    expect(
      new URL(
        startInCapCurrency(site, "max €650 return, Porto to Kraków in May")
          ?.address ?? ""
      ).searchParams.get("curr")
    ).toBe("EUR");
  });

  it("leaves the start as it was with no cap, a cap with no currency, or a site that reads none", () => {
    expect(startInCapCurrency(site, "cheapest Lisbon to Boston in March")).toBe(
      site
    );
    expect(startInCapCurrency(site, "Lisbon to Boston under 900")).toBe(site);
    const plain = { name: "Plain", address: "https://plain.example/" };
    expect(startInCapCurrency(plain, "under $900")).toBe(plain);
    expect(startInCapCurrency(undefined, "under $900")).toBeUndefined();
  });

  it("goes into the flight plan the worker is told to open", () => {
    const told = flightWords(
      "Lisbon to Boston, under $900",
      startInCapCurrency(site, "Lisbon to Boston, under $900")
    );
    expect(told).toContain("curr=USD");
  });
});
