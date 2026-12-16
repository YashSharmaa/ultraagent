import { describe, expect, it } from "vitest";
import { funnelLines, funnelSteps } from "../funnel";

const counts = {
  views: 200,
  taps: 80,
  refused: 6,
  proofs: 50,
  expired: 24,
  tapsByDevice: { phone: 70, desktop: 10 },
  proofsByOutcome: { bound: 44, waitlisted: 4, declined: 2 },
  proofsByChannel: { telegram: 30, imessage: 20 },
  estimated: false,
};

describe("the sign-up page's funnel (wave 7 leftover 13)", () => {
  it("counts each step against the one before, from closed names only", () => {
    expect(funnelSteps(counts)).toEqual([
      { step: "viewed", count: 200 },
      { step: "tapped", count: 80, ofPrevious: 40 },
      { step: "proved", count: 50, ofPrevious: 63 },
      { step: "let in", count: 44, ofPrevious: 88 },
    ]);
  });

  it("says nothing it cannot work out, and names an estimate", () => {
    const none = {
      ...counts,
      views: 0,
      taps: 0,
      proofs: 0,
      proofsByOutcome: {},
      tapsByDevice: {},
      proofsByChannel: {},
      estimated: true,
    };
    expect(funnelSteps(none).map((step) => step.ofPrevious)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const lines = funnelLines(none);
    expect(lines.at(-1)).toContain("hourly rollups");
    // Day rows of portal metrics are kept 25 months (core/audit/retention.ts): what is true is that
    // this count reads nothing older than 35 days, not that nothing older is kept (B2V19).
    expect(
      lines.at(-1),
      "the funnel said nothing is kept past 35 days, while day rows of the same metrics are kept 25 months"
    ).not.toContain("nothing is kept past");
    expect(lines.at(-1)).toContain("reads nothing older than 35 days");
    expect(funnelLines(counts)).toContain(
      "taps by device: phone 70, desktop 10"
    );
    expect(funnelLines(counts)).toContain(
      "turned away at the page 6, ran out before a message 24"
    );
  });
});
