import { describe, expect, it } from "vitest";
import { incidentClocks, whoMustBeTold } from "../incident";
import { regimeSchema } from "../regime";
import type { NotificationClock, Obligation, Regime } from "../regime";

const noticedAt = Date.parse("2026-11-10T12:00:00Z"); // A Tuesday.
const hours = (count: number) => noticedAt + count * 60 * 60 * 1000;
const days = (count: number) => hours(count * 24);

function obligation(
  clocks: readonly NotificationClock[],
  edit: Partial<Obligation> = {}
): Obligation {
  return {
    id: "breach",
    category: "breach",
    summary: "s",
    requirement: "r",
    deadline: null,
    kind: "automatable",
    suggestedControl: null,
    blocksLive: true,
    source: "https://example.com/source",
    retrieved: "2026-11-04",
    confidence: "high",
    needsCounsel: false,
    inForceFrom: null,
    reviewBy: "2027-02-02",
    met: { how: "unmet" },
    clocks: [...clocks],
    ...edit,
  };
}

function regime(
  id: string,
  obligations: readonly Obligation[],
  edit: Partial<Regime> = {}
): Regime {
  return regimeSchema.parse({
    id,
    name: id,
    jurisdictions: ["XX"],
    subnational: [],
    type: "privacy",
    status: "in_force",
    appliesWhen: "w",
    applicabilityConfidence: "high",
    effectiveDates: [],
    obligations,
    retention: { minimum: null, maximum: null, notes: "" },
    penalties: "",
    notes: "",
    ...edit,
  });
}

function clock(
  amount: number | null,
  unit: NotificationClock["unit"],
  to = "The regulator"
): NotificationClock {
  return { to, amount, unit, words: "The seed's words", from: "discovery" };
}

function clocksOf(
  regimes: readonly Regime[],
  markets = [{ id: "xx", regimes: regimes.map((entry) => entry.id) }],
  at = noticedAt
) {
  return incidentClocks({ regimes, markets, noticedAt: at });
}

describe("a clock", () => {
  it("reads every deadline from the seed, so changing a seed moves the deadline", () => {
    const six = clocksOf([regime("law", [obligation([clock(6, "hours")])])]);
    const seven = clocksOf([regime("law", [obligation([clock(7, "hours")])])]);
    expect(six[0]?.deadlineAt).toBe(hours(6));
    expect(seven[0]?.deadlineAt).toBe(hours(7));
  });

  it("counts calendar days straight through a weekend", () => {
    const [found] = clocksOf([
      regime("law", [obligation([clock(30, "calendar_days")])]),
    ]);
    expect(found?.deadlineAt).toBe(days(30));
  });

  it("counts business days around a weekend, and counts no holiday, which errs early", () => {
    const [three] = clocksOf([
      regime("law", [obligation([clock(3, "business_days")])]),
    ]);
    // Tuesday, then Wednesday, Thursday and Friday.
    expect(three?.deadlineAt).toBe(days(3));
    const [four] = clocksOf([
      regime("law", [obligation([clock(4, "business_days")])]),
    ]);
    // Past the weekend, so Monday.
    expect(four?.deadlineAt).toBe(days(6));
  });

  it("gives no time where the seed gives no number, and goes first", () => {
    const clocks = clocksOf([
      regime("law", [
        obligation([
          clock(72, "hours", "After"),
          clock(null, null, "As soon as practicable"),
        ]),
      ]),
    ]);
    expect(clocks.map((entry) => [entry.to, entry.deadlineAt])).toEqual([
      ["As soon as practicable", null],
      ["After", hours(72)],
    ]);
  });

  it("carries where it came from, and which affected markets it reaches", () => {
    const [found] = clocksOf(
      [regime("law", [obligation([clock(6, "hours")])])],
      [
        { id: "aa", regimes: ["law"] },
        { id: "bb", regimes: ["law"] },
        { id: "cc", regimes: ["other"] },
      ]
    );
    expect(found).toMatchObject({
      obligation: "law/breach",
      source: "https://example.com/source",
      words: "The seed's words",
      markets: ["aa", "bb"],
    });
  });
});

describe("what an incident owes", () => {
  it("is soonest first, across every affected market", () => {
    const clocks = clocksOf(
      [
        regime("slow", [obligation([clock(72, "hours", "Slow")])]),
        regime("fast", [obligation([clock(6, "hours", "Fast")])]),
      ],
      [
        { id: "aa", regimes: ["slow"] },
        { id: "bb", regimes: ["fast"] },
      ]
    );
    expect(clocks.map((entry) => entry.to)).toEqual(["Fast", "Slow"]);
    expect(whoMustBeTold(clocks)).toEqual(["Fast", "Slow"]);
  });

  it("is nothing from a regime no affected market lists", () => {
    expect(
      clocksOf(
        [regime("law", [obligation([clock(6, "hours")])])],
        [{ id: "aa", regimes: ["other"] }]
      )
    ).toEqual([]);
  });

  it("is nothing from a regime only proposed", () => {
    expect(
      clocksOf([
        regime("law", [obligation([clock(6, "hours")])], {
          status: "proposed",
        }),
      ])
    ).toEqual([]);
  });

  it("is nothing from an obligation that had not started when this was noticed", () => {
    const dated = regime("law", [
      obligation([clock(6, "hours")], { inForceFrom: "2027-01-01" }),
    ]);
    expect(clocksOf([dated])).toEqual([]);
    expect(
      clocksOf(
        [dated],
        [{ id: "xx", regimes: ["law"] }],
        Date.parse("2027-01-01T00:00:00Z")
      )
    ).toHaveLength(1);
  });

  it("names each person once, however many clocks reach them", () => {
    const clocks = clocksOf([
      regime("law", [
        obligation([clock(6, "hours", "CERT"), clock(72, "hours", "CERT")]),
      ]),
    ]);
    expect(whoMustBeTold(clocks)).toEqual(["CERT"]);
  });
});
