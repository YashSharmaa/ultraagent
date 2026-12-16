/** The rules the real-site dry run keeps, with no browser and no network. */
import { describe, expect, it } from "vitest";
import {
  benchUserAgent,
  failureCauses,
  founderListSchema,
  mayOpen,
  median,
  nextOpening,
  perSiteGapMs,
  refusalStatus,
  robotsAllows,
} from "../real-sites";

describe("which sites the dry run may open", () => {
  const founder = new Set(["shop.example"]);

  it("needs the founder's list and an allow entry of the site's own", () => {
    expect(
      mayOpen(
        "https://shop.example/search?q=tea",
        founder,
        { "shop.example": "allow" },
        []
      )
    ).toBeUndefined();
    expect(mayOpen("https://shop.example/", founder, {}, [])).toBe(
      "not_allowed_in_domains"
    );
    expect(
      mayOpen(
        "https://other.example/",
        founder,
        { "other.example": "allow" },
        []
      )
    ).toBe("not_on_founder_list");
    expect(
      mayOpen("https://shop.example/", founder, { "shop.example": "allow" }, [
        { domain: "shop.example", policy: "human_only" },
      ])
    ).toBe("not_allowed_in_domains");
  });

  it("takes a founder list over https only", () => {
    expect(
      founderListSchema.safeParse({
        approvedBy: "Founder",
        approvedOn: "2026-11-07",
        sites: [{ start: "http://shop.example/", stopWhen: "Results" }],
      }).success
    ).toBe(false);
  });
});

describe("robots.txt", () => {
  const robots = [
    "User-agent: *",
    "Disallow: /checkout",
    "Allow: /search",
    "",
    "User-agent: AgentDryRunBench",
    "Disallow: /",
    "Allow: /search",
  ].join("\n");

  it("follows the group that names us, the longest rule, and allows with no file", () => {
    expect(robotsAllows(robots, benchUserAgent, "/search?q=tea")).toBe(true);
    expect(robotsAllows(robots, benchUserAgent, "/products")).toBe(false);
    expect(robotsAllows(robots, "SomeoneElse/1.0", "/products")).toBe(true);
    expect(robotsAllows(robots, "SomeoneElse/1.0", "/checkout/1")).toBe(false);
    expect(robotsAllows(undefined, benchUserAgent, "/anything")).toBe(true);
  });
});

describe("pace, refusals and the closed list of causes", () => {
  it("opens a site at most once a minute", () => {
    expect(nextOpening(undefined, 1000)).toBe(1000);
    expect(nextOpening(1000, 2000)).toBe(1000 + perSiteGapMs);
  });

  it("reads 401, 403, 429 and 451 as the site saying no", () => {
    expect([401, 403, 429, 451].every(refusalStatus)).toBe(true);
    expect(refusalStatus(404)).toBe(false);
  });

  it("has a closed list of causes and a plain median", () => {
    expect(failureCauses).toContain("stop_not_reached");
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBe(0);
  });
});
