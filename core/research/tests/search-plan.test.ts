import { describe, expect, it } from "vitest";
import {
  planQueries,
  planTaskSearches,
  queryKey,
  searchCaps,
  searchStoppedKey,
  taskSearchCap,
  withSiteOperator,
} from "../search-plan";

describe("the search planner", () => {
  it("sends each query once, however it is spaced or cased", () => {
    expect(
      planQueries({
        queries: ["Oslo fares  ", "oslo   FARES", "bergen fares"],
        sentBefore: [],
        left: 6,
      })
    ).toEqual({
      send: ["Oslo fares", "bergen fares"],
      skipped: [{ query: "oslo FARES", why: "repeated" }],
    });
  });

  it("leaves out what the turn already sent, and holds a call to its cap", () => {
    const plan = planQueries({
      queries: ["a", "b", "c", "d", "e"],
      sentBefore: [queryKey("A")],
      left: 6,
    });
    expect(plan.send).toEqual(["b", "c", "d"]);
    expect(plan.send).toHaveLength(searchCaps.perCall);
    expect(plan.skipped).toEqual([
      { query: "a", why: "repeated" },
      { query: "e", why: "over_cap" },
    ]);
  });

  it("sends nothing once the turn's cap is spent", () => {
    expect(
      planQueries({ queries: ["new one"], sentBefore: [], left: 0 })
    ).toEqual({ send: [], skipped: [{ query: "new one", why: "over_cap" }] });
    expect(
      planQueries({ queries: ["x", "y"], sentBefore: [], left: 1 }).send
    ).toEqual(["x"]);
  });

  it("ignores an empty query", () => {
    expect(planQueries({ queries: ["  "], sentBefore: [], left: 6 })).toEqual({
      send: [],
      skipped: [],
    });
  });

  it("writes site.<host> as the site: operator it meant (RC6)", () => {
    expect(
      withSiteOperator(
        "site.axisbank.com current account inward remittance charges"
      )
    ).toBe("site:axisbank.com current account inward remittance charges");
    expect(withSiteOperator("site.dbs.com/in sme current account")).toBe(
      "site:dbs.com/in sme current account"
    );
    expect(withSiteOperator("fees (site.wise.com OR site.payoneer.com)")).toBe(
      "fees (site:wise.com OR site:payoneer.com)"
    );
    // Left as written: the operator already, a host with one label, a word that only ends in it.
    expect(withSiteOperator("site:wise.com fees")).toBe("site:wise.com fees");
    expect(withSiteOperator("site.com builder review")).toBe(
      "site.com builder review"
    );
    expect(withSiteOperator("mysite.example.com pricing")).toBe(
      "mysite.example.com pricing"
    );
    expect(
      planQueries({
        queries: ["site.hdfcbank.com  forex markup"],
        sentBefore: [],
        left: 6,
      }).send
    ).toEqual(["site:hdfcbank.com forex markup"]);
  });
});

describe("site. followed by punctuation (decision RS6)", () => {
  it("rewrites a host that ends a clause, and leaves what is not a host alone", () => {
    expect(withSiteOperator("site.wise.com, fees")).toBe("site:wise.com, fees");
    expect(withSiteOperator("fees on site.wise.com.")).toBe(
      "fees on site:wise.com."
    );
    expect(withSiteOperator("site.wise.com? fees")).toBe("site:wise.com? fees");
    expect(withSiteOperator("site.wise.com; site.payoneer.com")).toBe(
      "site:wise.com; site:payoneer.com"
    );
    expect(withSiteOperator('"site.wise.com" fees')).toBe(
      '"site:wise.com" fees'
    );
    expect(withSiteOperator("[site.wise.com]")).toBe("[site:wise.com]");
    expect(withSiteOperator("site.wise.com.au fees")).toBe(
      "site:wise.com.au fees"
    );
    expect(withSiteOperator("site.com, builder")).toBe("site.com, builder");
    expect(withSiteOperator("mysite.wise.com, fees")).toBe(
      "mysite.wise.com, fees"
    );
  });
});

describe("a background job's capped search planner (decision RS3)", () => {
  it("sends each query once, within the call's and the job's caps", () => {
    const first = planTaskSearches({
      queries: ["a", "b", "c", "d"],
      servedBefore: [],
    });
    expect(first).toMatchObject({ kind: "send", send: ["a", "b", "c"] });
    const late = planTaskSearches({
      queries: ["x", "y", "z"],
      servedBefore: ["1", "2", "3", "4", "5", "6", "7"],
    });
    expect(late).toMatchObject({ kind: "send", send: ["x"] });
  });

  it("ends a job's searching once it only asks for what it was served", () => {
    expect(
      planTaskSearches({ queries: ["A ", "b"], servedBefore: ["a", "b"] })
    ).toEqual({
      kind: "stop_repeated",
      skipped: [
        { query: "A", why: "repeated" },
        { query: "b", why: "repeated" },
      ],
    });
    // One new query among repeats still goes.
    expect(
      planTaskSearches({ queries: ["a", "c"], servedBefore: ["a"] })
    ).toMatchObject({ kind: "send", send: ["c"] });
  });

  it("gives a closing turn at the cap and once stopped, and asks nothing", () => {
    const spent = Array.from({ length: searchCaps.perTask }, (_, index) =>
      String(index)
    );
    expect(planTaskSearches({ queries: ["new"], servedBefore: spent })).toEqual(
      { kind: "closing" }
    );
    expect(
      planTaskSearches({ queries: ["new"], servedBefore: [searchStoppedKey] })
    ).toEqual({ kind: "closing" });
  });
});

/** As many searches spent as asked, each its own query. */
function spentQueries(count: number) {
  return Array.from({ length: count }, (_, index) => `q${String(index)}`);
}

describe("a job's own cap on searches (OWN9)", () => {
  it("is 8 for a plain job, 16 for an analysis, and 4 more once a retry was taken", () => {
    expect(taskSearchCap({ analysis: false, retried: false })).toBe(8);
    expect(taskSearchCap({ analysis: true, retried: false })).toBe(16);
    expect(taskSearchCap({ analysis: false, retried: true })).toBe(12);
    expect(taskSearchCap({ analysis: true, retried: true })).toBe(20);
  });

  it("sends past 8 only where the job's cap allows it", () => {
    const eight = spentQueries(8);
    expect(
      planTaskSearches({ queries: ["fresh"], servedBefore: eight })
    ).toEqual({ kind: "closing" });
    expect(
      planTaskSearches({ queries: ["fresh"], servedBefore: eight, cap: 16 })
    ).toMatchObject({ kind: "send", send: ["fresh"] });
    expect(
      planTaskSearches({
        queries: ["fresh"],
        servedBefore: spentQueries(16),
        cap: 16,
      })
    ).toEqual({ kind: "closing" });
    expect(
      planTaskSearches({
        queries: ["fresh"],
        servedBefore: spentQueries(16),
        cap: 20,
      })
    ).toMatchObject({ kind: "send" });
  });
});
