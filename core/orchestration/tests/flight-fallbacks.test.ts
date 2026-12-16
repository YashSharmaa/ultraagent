/**
 * The flight search is an ordered list (W26, ruling R9; decision SBR5): where the first site shows
 * its own error page again after its one reload, the worker's assignment names the next site to
 * search the same on, before other days. With no fallbacks the assignment is exactly as before.
 * Made-up sites.
 */
import { describe, expect, it } from "vitest";
import { flightWords } from "@tests/helpers/flight-words";

const first = { name: "First", address: "https://first.example/" };

describe("a flight search's next site (W26)", () => {
  it("names the next site after the first one's error page, before other days", () => {
    const told = flightWords("Delhi to Sydney, 18 Dec", {
      ...first,
      fallbacks: [{ name: "Second", address: "https://second.example/" }],
    });
    expect(told).toContain(
      "If First shows its own error page again after its one reload, open Second (https://second.example/) instead and search the same there, before trying other days."
    );
  });

  it("is exactly as before with no fallbacks", () => {
    const told = flightWords("Delhi to Sydney, 18 Dec", first);
    expect(told).not.toContain("its own error page");
    expect(told).toContain(
      "try the next cheapest day that fits, up to three. Where few meet every limit"
    );
  });
});
