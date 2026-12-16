/**
 * The vendor's country list against ours, on a page built here from our own table, so no network
 * is used. A served country dropped from it holds its market; an unreadable page fails closed.
 * Decision LB4.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { countryTable } from "@config/regimes";
import {
  listedCodes,
  namesOnPage,
  runVendorCountries,
} from "../vendor-countries";

const pageOf = (names: readonly string[]) =>
  `<html><article id="mainContent" class="prose"><p>Listed below.</p><ul>${names
    .map((name) => `<li>${name}</li>`)
    .join(
      "\n"
    )}</ul></article><footer><ul><li>Not a country</li></ul></footer></html>`;
const served = countryTable
  .filter((row) => row.openaiSupported === true)
  .map((row) => row.name);
const fetchOf = (page: string) => () => Promise.resolve(new Response(page));
const atBeta = {
  markets: Object.fromEntries(
    Object.entries(controlPlane.markets).map(([id, market]) => [
      id,
      id === "au" ? { ...market, status: "beta" as const } : market,
    ])
  ),
};

async function run(page: string, plane = controlPlane) {
  const lines: string[] = [];
  const diff = await runVendorCountries(
    { fetch: fetchOf(page), print: (line) => lines.push(line) },
    plane,
    { from: undefined, json: false }
  );
  return { diff, out: lines.join("\n") };
}

describe("pnpm ctl vendor-countries", () => {
  it("reads only the article's list, and the page's own names for ours", () => {
    expect(namesOnPage(pageOf(["Albania", "Turkey"]))).toEqual([
      "Albania",
      "Turkey",
    ]);
    expect(
      listedCodes(["Turkey", "United States of America", "Atlantis"])
    ).toEqual({
      listed: ["TR", "US"],
      unmatched: ["Atlantis"],
    });
  });

  it("passes when the list names every country we serve", async () => {
    const { diff } = await run(pageOf(served));
    expect(diff).toMatchObject({ failed: false, dropped: [], hold: [] });
  });

  it("holds a market that can serve someone in a country the list dropped", async () => {
    const page = pageOf(served.filter((name) => name !== "Australia"));
    const { diff, out } = await run(page, { ...controlPlane, ...atBeta });
    expect(diff.dropped).toEqual(["AU"]);
    expect(diff.hold).toEqual([{ market: "au", countries: ["AU"] }]);
    expect(diff.failed).toBe(true);
    expect(out).toContain("HOLD au");
  });

  it("names a dropped country where nobody is served, and does not fail on it", async () => {
    const { diff } = await run(
      pageOf(served.filter((name) => name !== "Australia"))
    );
    expect(diff.dropped).toEqual(["AU"]);
    expect(diff.hold).toEqual([]);
    expect(diff.failed).toBe(false);
  });

  it("counts a market the closed beta seats from as serving, and takes it off that list (CBA7)", async () => {
    const page = pageOf(served.filter((name) => name !== "Ethiopia"));
    const { diff, out } = await run(page);
    expect(diff.dropped).toEqual(["ET"]);
    // et stands at waitlist in the file, and is on the market of places alone's list all the same.
    expect(controlPlane.markets.et?.status).toBe("waitlist");
    expect(diff.hold).toEqual([{ market: "et", countries: ["ET"] }]);
    expect(diff.unseat).toEqual([{ home: "closed-beta", market: "et" }]);
    expect(diff.failed).toBe(true);
    expect(out).toContain("UNSEAT et from closed-beta");
    // A country nobody may be seated from is still only named.
    const quiet = await run(pageOf(served.filter((name) => name !== "Japan")));
    expect(quiet.diff).toMatchObject({
      dropped: ["JP"],
      unseat: [],
      failed: false,
    });
  });

  it("fails closed on a page it cannot read", async () => {
    const runs = await Promise.all(
      ["", "<html>moved</html>", pageOf(["Albania"])].map((page) => run(page))
    );
    for (const { diff } of runs) {
      expect(diff).toMatchObject({ unreadable: true, failed: true });
    }
    const broken = await runVendorCountries(
      {
        fetch: () => Promise.reject(new Error("offline")),
        print: () => undefined,
      },
      controlPlane,
      { from: undefined, json: false }
    );
    expect(broken.failed).toBe(true);
  });
});
