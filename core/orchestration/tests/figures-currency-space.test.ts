/**
 * A currency sign, a space and a number is the figure it is, wherever the figure matcher reads one
 * (`statesOnlyWhatStood`, value mode and the grid's cell mode with its basis): the third pass of the
 * comparison grid (CMD) measured that the space was not why ClickUp's "$ 9" cell went blank. The
 * cause was that its page wrote one basis for two figures ("Core at $ 9 and Business at $ 17 per
 * user per month, billed yearly"), and a basis is read only within its own figure's clause, which
 * stays (a known issue). Made-up plans and figures only.
 */
import { describe, expect, it } from "vitest";
import { statesOnlyWhatStood } from "../fan-in";

const cases: readonly (readonly [string, string])[] = [
  ["Pro costs ₹ 1,499 a month", "The Pro plan costs ₹1,499 a month."],
  ["Pro costs ₹1,499 a month", "The Pro plan costs ₹ 1,499 a month."],
  ["Pro costs Rs. 1,499 a month", "The Pro plan costs Rs. 1,499 a month."],
  ["Team costs $ 9 per user per month", "Team costs $9 per user per month."],
  ["Team costs $9 per user per month", "Team costs $ 9 per user per month."],
  [
    "Team costs $ 1,200 a year, billed yearly",
    "Team costs $1,200 a year, billed yearly.",
  ],
  [
    "Business costs € 12 per user per month",
    "Business costs €12 per user per month.",
  ],
  [
    "Business costs €12 per user per month",
    "Business costs € 12 per user per month.",
  ],
  ["It costs A$ 15 a month", "It costs A$15 a month."],
  ["It costs A$15 a month", "It costs A$ 15 a month."],
  ["Plus costs A$ 2,450 a year", "Plus costs A$2,450 a year."],
];

describe("a currency sign, a space and a number (CMD, third pass)", () => {
  it.each(cases)("reads %s as the figure %s writes", (written, source) => {
    expect(statesOnlyWhatStood(written, [source])).toBe(true);
    expect(statesOnlyWhatStood(written, [source], { basis: true })).toBe(true);
  });

  it.each([
    ["Pro costs ₹ 1,599 a month", "The Pro plan costs ₹1,499 a month."],
    ["Team costs $ 9 per user per year", "Team costs $9 per user per month."],
    ["It costs A$ 15 a month", "It costs $15 a month."],
  ])("never reads %s as what %s writes", (written, source) => {
    expect(statesOnlyWhatStood(written, [source], { basis: true })).toBe(false);
  });
});
