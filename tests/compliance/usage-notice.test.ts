/**
 * Tell testers before counting them (beta gate F4, OP-4; decision KB4). Usage counts above
 * `internal` need the notice written first, and the plane refuses them without it, whoever edits it.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { usageCountsNeedNotice } from "@core/beta/copy";
import { controlPlaneSchema } from "@core/control-plane/types";

function withMarket(
  status: "internal" | "beta" | "live",
  usageCounts: boolean,
  notice: string | undefined
) {
  const us = controlPlane.markets.us;
  if (!us) throw new Error("The config has no US market.");
  return {
    ...controlPlane,
    copy: {
      ...controlPlane.copy,
      beta: { ...controlPlane.copy.beta, usageNotice: notice },
    },
    markets: {
      ...controlPlane.markets,
      us: { ...us, status, features: { ...us.features, usageCounts } },
    },
  };
}

const usageIssue = (plane: ReturnType<typeof withMarket>) => {
  const parsed = controlPlaneSchema.safeParse(plane);
  return parsed.success
    ? []
    : parsed.error.issues.filter(
        (issue) => issue.path.join(".") === "markets.us.features.usageCounts"
      );
};

describe("the notice before counting testers (OP-4)", () => {
  it("ships its words, saying counts and never words, and where they go", () => {
    const notice = controlPlane.copy.beta.usageNotice ?? "";
    // One sentence since OB-8, saying the same: what is counted, never their words, their export,
    // and delete everything.
    expect(notice).toContain("which features you use and how often");
    expect(notice).toContain("never what you write");
    expect(notice).toContain("your export shows the counts");
    expect(notice).toContain("delete everything wipes them");
    expect(notice.split(/[.!?](?:\s|$)/u).filter(Boolean)).toHaveLength(1);
  });

  it("refuses a file that counts usage above internal with no notice", () => {
    for (const status of ["beta", "live"] as const) {
      expect(usageIssue(withMarket(status, true, undefined))).toHaveLength(1);
      expect(usageIssue(withMarket(status, true, "  "))).toHaveLength(1);
      expect(usageIssue(withMarket(status, true, "We count."))).toEqual([]);
    }
    // The founders at internal turned it on themselves (FD1); off needs nothing.
    expect(usageIssue(withMarket("internal", true, undefined))).toEqual([]);
    expect(usageIssue(withMarket("beta", false, undefined))).toEqual([]);
  });

  it("reads the same rule the plane does", () => {
    const market = { status: "beta", features: { usageCounts: true } };
    expect(usageCountsNeedNotice(market, {})).toBe(true);
    expect(usageCountsNeedNotice(market, { usageNotice: "We count." })).toBe(
      false
    );
  });
});
