import { describe, expect, it } from "vitest";
import type { Offer } from "../../ports/booking/offers";
import {
  extremesLine,
  extremesOf,
  optionsCardSvg,
  optionsText,
} from "../options";

const flight = (
  id: string,
  amountMinor: number,
  durationMinutes: number,
  stops: number
): Offer => ({
  id,
  vertical: "flight",
  title: `Sample Air ${id}`,
  supplier: "Sample Air",
  price: { amountMinor, currency: "USD" },
  startsAt: "2026-12-04T08:00:00",
  endsAt: "2026-12-04T11:05:00",
  durationMinutes,
  stops,
  completion: "api",
});

describe("cheapest and shortest", () => {
  it("are worked out from the numbers, and a tie is said as a tie", () => {
    const offers = [
      flight("1", 20_000, 185, 1),
      flight("2", 18_000, 240, 2),
      flight("3", 18_000, 150, 0),
    ];
    expect(extremesOf(offers)).toEqual({ cheapest: [2, 3], shortest: [3] });
    expect(extremesLine(offers)).toBe("2 and 3 tie on price, 3 is shortest");
  });

  it("says nothing about price across currencies, or with one option", () => {
    expect(
      extremesOf([
        flight("1", 1, 1, 0),
        { ...flight("2", 2, 2, 0), price: { amountMinor: 2, currency: "EUR" } },
      ]).cheapest
    ).toEqual([]);
    expect(extremesLine([flight("1", 1, 1, 0)])).toBeUndefined();
  });
});

describe("a total with fees in it", () => {
  it("compares on what they would really pay, and says the fees and the free cancellation", () => {
    const stays = [
      {
        ...flight("1", 21_000, 0, 0),
        title: "Harbour Hotel",
        durationMinutes: undefined,
        stops: undefined,
        fees: [
          {
            label: "resort fee, paid at the hotel",
            amount: { amountMinor: 4500, currency: "USD" },
          },
        ],
        cancelBy: "2026-12-01T23:59:00Z",
      },
      {
        ...flight("2", 19_500, 0, 0),
        title: "Quay Inn",
        durationMinutes: undefined,
        stops: undefined,
      },
    ];
    const text = optionsText({
      heading: "hotels",
      offers: stays,
      partial: false,
    });
    expect(text).toContain(
      "1. Harbour Hotel · $210.00 incl. fees · 08:00–11:05 · free cancellation until 2026-12-01"
    );
    expect(text).toContain("2 is cheapest of the options found");
    expect(
      optionsCardSvg({ heading: "hotels", offers: stays, partial: false })
    ).toContain("cheapest found");
  });
});

describe("the card and its words", () => {
  const offers = [flight("1", 20_000, 185, 1), flight("2", 18_000, 240, 2)];

  it("numbers each option with its price, times, length and stops, and names the one taken forward", () => {
    const text = optionsText({
      heading: "JFK to ORD",
      offers,
      partial: true,
      attribution: "from Duffel",
    });
    expect(text).toContain(
      "1. Sample Air 1 · $200.00 · 08:00–11:05 · 3h 5m · 1 stop"
    );
    expect(text).toContain("2 is cheapest of the options found, 1 is shortest");
    expect(text).toContain("not every seller answered in time");
    const svg = optionsCardSvg({
      heading: "JFK to ORD",
      offers,
      pick: 2,
      pickWhy: "cheapest",
      partial: false,
    });
    expect(svg).toContain("going with 2, Sample Air 2: cheapest");
    expect(svg).toContain("$180.00");
  });

  it("draws a vendor's words as text, never as markup that reaches anywhere", () => {
    const svg = optionsCardSvg({
      heading: "x",
      offers: [
        {
          ...flight("1", 1, 1, 0),
          title: '<image href="https://evil.example/x"/>',
        },
      ],
      partial: false,
    });
    expect(svg).not.toContain("<image");
    expect(svg).toContain("&lt;image");
  });
});
