/**
 * Cohorts and access windows for invited testers (decisions TV3 to TV5):
 * a label from a closed list, a window counted from the day they join, its two lines each once and
 * on the right day, and the gate that keeps them shut until a founder says go in a market at beta.
 * Made-up times, on the real config.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { betaCopySchema } from "@core/beta/copy";
import {
  betaCohorts,
  cohortOf,
  extendedDays,
  noticeDue,
  noticeRefusal,
  windowDays,
  windowEnded,
  windowEndsAt,
} from "@core/beta/window";
import { readsAsPromotion } from "@core/proactive/words";

const day = 24 * 60 * 60 * 1000;
const joined = Date.parse("2026-12-01T09:30:00Z");
const thirty = { acceptedAt: joined, days: 30 };

function planeWith(market: string, status: "beta" | "internal", go: boolean) {
  const entry = controlPlane.markets[market];
  if (!entry) throw new Error(`no ${market} market`);
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      [market]: {
        ...entry,
        status,
        // Nothing standing in its way, as once signed off.
        regimes: ["iso27001"],
        features: { ...entry.features, betaNotices: go },
      },
    },
  };
}

describe("a tester's cohort (P2, TV3)", () => {
  it("is a label from a closed list, and anything else is no cohort", () => {
    expect(betaCohorts).toEqual(["investor", "business", "everyday"]);
    expect(cohortOf("investor")).toBe("investor");
    expect(cohortOf("Investor")).toBeUndefined();
    expect(cohortOf("Yash Sharma")).toBeUndefined();
    expect(cohortOf(undefined)).toBeUndefined();
  });
});

describe("a tester's window (P3, TV4)", () => {
  it("runs from the day they join, and ends the same moment of the day, so many days on", () => {
    expect(windowDays).toEqual({ usual: 30, most: 90 });
    expect(windowEndsAt(thirty)).toBe(joined + 30 * day);
    expect(windowEnded(thirty, joined + 30 * day - 1)).toBe(false);
    expect(windowEnded(thirty, joined + 30 * day)).toBe(true);
  });

  it("owes its heads-up from day 23 of 30, and its last line in the last 24 hours, each once", () => {
    expect(noticeDue(thirty, joined)).toBeUndefined();
    expect(noticeDue(thirty, joined + 23 * day - 1)).toBeUndefined();
    expect(noticeDue(thirty, joined + 23 * day)).toBe("soon");
    expect(
      noticeDue({ ...thirty, soonSentAt: joined + 23 * day }, joined + 25 * day)
    ).toBeUndefined();
    expect(noticeDue(thirty, joined + 29 * day)).toBe("last");
    // A heads-up never sent gives way to the last day's line, which says more.
    expect(noticeDue(thirty, joined + 29.5 * day)).toBe("last");
    expect(
      noticeDue(
        { ...thirty, lastSentAt: joined + 29 * day },
        joined + 29.5 * day
      )
    ).toBeUndefined();
    // Nothing once it has ended, and nothing before they joined.
    expect(noticeDue(thirty, joined + 30 * day)).toBeUndefined();
    expect(noticeDue(thirty, joined - day)).toBeUndefined();
  });

  it("owes no heads-up on a window of a week or less, which the welcome already said", () => {
    const week = { acceptedAt: joined, days: 7 };
    expect(noticeDue(week, joined + day)).toBeUndefined();
    expect(noticeDue(week, joined + 6.5 * day)).toBe("last");
  });

  it("grows by a founder's extension to the most a window can be, and no further", () => {
    expect(extendedDays(30, 60)).toBe(90);
    expect(extendedDays(60, 60)).toBe(90);
    expect(extendedDays(undefined, 14)).toBe(14);
  });
});

describe("the gate on the window's lines (TV5)", () => {
  const now = Date.parse("2026-12-24T09:30:00Z");

  it("is shut everywhere in the shipped config", () => {
    const open = Object.entries(controlPlane.markets).filter(
      ([, entry]) => entry.features.betaNotices === true
    );
    expect(open).toEqual([]);
  });

  it("refuses a market at beta until a founder says go there, and opens only then", () => {
    expect(
      noticeRefusal({
        world: { plane: planeWith("au", "beta", false), now },
        market: "au",
      })
    ).toBe("beta.no_go");
    expect(
      noticeRefusal({
        world: { plane: planeWith("au", "beta", true), now },
        market: "au",
      })
    ).toBeUndefined();
  });

  it("refuses any market not standing at beta, whatever its switch says", () => {
    expect(
      noticeRefusal({
        world: { plane: planeWith("au", "internal", true), now },
        market: "au",
      })
    ).toBe("beta.not_beta");
    expect(
      noticeRefusal({
        world: { plane: controlPlane, now },
        market: "nowhere",
      })
    ).toBe("beta.not_beta");
  });
});

describe("the beta's own lines (TV4, TV6)", () => {
  const words = betaCopySchema.parse({});

  it("are service lines, never offers (LB3), and promise only what is built", () => {
    for (const line of [words.windowSoon, words.windowLast, words.ended]) {
      expect(readsAsPromotion(line, "report")).toBe(false);
      // A 14-day deletion at the end is the founders' to decide (D5), so no line says it.
      expect(line).not.toMatch(/14 days|reply keep/iu);
    }
    expect(words.windowWelcome).toContain("{{days}}");
    expect(words.windowSoon).toContain("{{date}}");
  });

  it("are the shipped config's own, with nothing spelled in place of the product's name", () => {
    // The usage counts' notice has no default and ships in the config alone, so a market cannot
    // count testers on a line nobody wrote (OP-4, decision KB4).
    expect(words.usageNotice).toBeUndefined();
    const { usageNotice, ...lines } = controlPlane.copy.beta;
    expect(lines).toEqual(words);
    expect(usageNotice).toMatch(/never what you write/iu);
  });
});
