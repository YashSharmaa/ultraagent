/**
 * STY1: a browser job's one site (BW4) and the sites the person's own message gave. A hotel ask
 * gave two hotels by their own pages; the job opened on the hotel search (ours, google.com) and
 * was then refused one hotel's own site: "This job stays on google.com. kaihotels.example is
 * another site". A site whose address the person wrote in the message that
 * started the job is the job's too, as a seller's site a covered press hands it on to is (QB1);
 * any other site is still another job's, and every gate on a page still holds. Made-up sites.
 */
import { describe, expect, it } from "vitest";
import { awayFrom, newRun, sitesTheyGave } from "../steps";

const ask =
  "Which of these should I book for two nights in early March? https://www.lagoonstay-sty.example/goa/cove or https://harbourpoint-sty.example/goa/overview. Pick one.";

describe("the sites a person's own message gave are the job's (STY1)", () => {
  it("reads each site of their links once, by its registrable site", () => {
    expect(sitesTheyGave(ask)).toEqual([
      "lagoonstay-sty.example",
      "harbourpoint-sty.example",
    ]);
    expect(sitesTheyGave("Find me a hotel in Goa for early March.")).toEqual(
      []
    );
  });

  it("lets a run on the search go to a site they gave, and to no other", () => {
    const run = { ...newRun(0), site: "search-sty.example" };
    const theirs = sitesTheyGave(ask);
    expect(awayFrom(run, "www.lagoonstay-sty.example", theirs)).toBeUndefined();
    expect(
      awayFrom(run, "book.harbourpoint-sty.example", theirs)
    ).toBeUndefined();
    expect(awayFrom(run, "elsewhere-sty.example", theirs)).toBe(
      "search-sty.example"
    );
    // A run's own site stays its own, given or not.
    expect(awayFrom(run, "www.search-sty.example", [])).toBeUndefined();
  });
});
