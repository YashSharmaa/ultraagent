/**
 * The margin model works to the cent on made-up figures: what a price nets after tax and
 * fees on each market's money row, what a subscriber costs on a made-up mix, the margin left with
 * and without a plan's own ceiling, and fixed bills spread as OV5 and OV6 say. The shipped plans and
 * assumptions are examples for the shape only: an operator sets their own.
 */
import { describe, expect, it } from "vitest";
import { costs } from "@config/costs";
import type { CostAssumptions } from "@core/control-plane/costs";
import {
  ceilingToPrice,
  livePlan,
  marginOf,
  modelledCostMicros,
  modelledPlan,
  monthOfDailyCeiling,
  netPriceUsd,
  percentileAcross,
  spreadFixedCosts,
  toCents,
  toPercent,
  variablePartOf,
} from "@core/telemetry/economics";

function money(market: string) {
  const row = costs.markets[market];
  if (!row) throw new Error(`no money row for ${market}`);
  return row;
}

describe("what a plan nets", () => {
  // N = P ÷ (1 + t) − f × P − c, at the market's own rate: US tax on top, 3.6% and $0.30; Australia
  // 10% inside, 2.35% and A$0.30 at 0.687; India 18% inside and 2.7% at 93.93 to the dollar.
  it.each([
    ["us", 10, 9.34],
    ["us", 20, 18.98],
    ["au", 10, 5.88],
    ["au", 20, 11.96],
    ["in", 500, 4.37],
    ["in", 1000, 8.73],
  ])("%s at %d nets $%d", (market, price, net) => {
    expect(toCents(netPriceUsd(price, money(market)))).toBe(net);
  });
});

describe("the margins on a made-up mix", () => {
  // Half light at $1 a month, three in ten typical at $5, one in five heavy at $20, with $0.50 of
  // hosting and half of a $1 iMessage line: $6 variable and $7 in all.
  const assumptions: CostAssumptions = {
    ...costs.assumptions,
    mix: { light: 0.5, typical: 0.3, heavy: 0.2 },
    monthMicros: {
      us: { light: 1_000_000, typical: 5_000_000, heavy: 20_000_000 },
    },
    hostingMicros: 500_000,
    imessageMicros: 1_000_000,
    imessageShare: { us: 0.5 },
  };
  const plan = (price: number) => ({
    market: "us",
    price,
    monthlyCeilingMicros: 4_000_000,
  });
  const margin = (price: number, withPlanCeiling: boolean) =>
    toPercent(
      modelledPlan({
        plan: plan(price),
        money: money("us"),
        assumptions,
        withPlanCeiling,
      }).margin ?? 0
    );

  it("costs $7 a subscriber a month", () => {
    const micros = modelledCostMicros({ market: "us", assumptions });
    expect(toCents((micros ?? 0) / 1_000_000)).toBe(7);
  });

  it("says nothing of a market the mix has no row for", () => {
    expect(modelledCostMicros({ market: "au", assumptions })).toBeUndefined();
  });

  it("keeps 63% of $18.98 at $20 on the market's ceilings, and loses 55% of $4.52 at $5", () => {
    expect(margin(20, false)).toBe(63);
    expect(margin(5, false)).toBe(-55);
  });

  it("keeps 82% at $20 with the plan's own $4 ceiling, which cuts the typical and heavy months", () => {
    // $0.50 + $1.20 + $0.80 variable, and the same $1 beside it: $3.50.
    expect(margin(20, true)).toBe(82);
  });

  it("gives a $1 daily ceiling a ceiling-to-price ratio of 1.58 at $20", () => {
    const net = netPriceUsd(20, money("us"));
    expect(
      Math.round(
        (ceilingToPrice(monthOfDailyCeiling(1_000_000), net) ?? 0) * 100
      ) / 100
    ).toBe(1.58);
  });

  it("says nothing of a margin on a price that nets nothing", () => {
    expect(marginOf(0, 1)).toBeUndefined();
  });
});

describe("a fixed bill spreads as its basis says", () => {
  const people = [
    { ref: "a", market: "au", onImessage: true, browserSeconds: 300 },
    { ref: "b", market: "au", onImessage: false, browserSeconds: 100 },
    { ref: "c", market: "in", onImessage: false, browserSeconds: 0 },
    { ref: "d", market: "in", onImessage: false, browserSeconds: 0 },
  ];

  it("spreads hosting over active people, a market's bill over its own, and a credit as a negative", () => {
    const { shares } = spreadFixedCosts({
      people,
      rows: [
        {
          amountUsdMicros: 48_000_000,
          basis: "list",
          allocation: "service_share",
          market: "shared",
        },
        {
          amountUsdMicros: 8_000_000,
          basis: "list",
          allocation: "active_accounts",
          market: "au",
        },
        {
          amountUsdMicros: -5_000_000,
          basis: "credit",
          allocation: "active_accounts",
          market: "shared",
        },
      ],
    });
    expect(shares.get("a")).toBe(12_000_000 + 4_000_000 - 1_250_000);
    expect(shares.get("c")).toBe(12_000_000 - 1_250_000);
  });

  it("spreads a Linq line over its iMessage people only, and the browser host by browser-seconds", () => {
    const { shares } = spreadFixedCosts({
      people,
      rows: [
        {
          amountUsdMicros: 260_000_000,
          basis: "list",
          allocation: "imessage_accounts",
          market: "shared",
        },
        {
          amountUsdMicros: 4_000_000,
          basis: "list",
          allocation: "browser_seconds",
          market: "shared",
        },
      ],
    });
    expect(shares.get("a")).toBe(260_000_000 + 3_000_000);
    expect(shares.get("b")).toBe(1_000_000);
    expect(shares.get("c")).toBe(0);
  });

  it("never spreads development spend or a host metered elsewhere over anyone", () => {
    const result = spreadFixedCosts({
      people,
      rows: [
        {
          amountUsdMicros: 20_000_000,
          basis: "development",
          allocation: "none",
          market: "shared",
        },
        {
          amountUsdMicros: 96_000_000,
          basis: "metered_elsewhere",
          allocation: "service_share",
          market: "shared",
        },
      ],
    });
    expect([...result.shares.values()].every((share) => share === 0)).toBe(
      true
    );
    expect(result.notPerPersonMicros).toBe(116_000_000);
  });

  it("says what had nobody to spread over", () => {
    const result = spreadFixedCosts({
      people: [],
      rows: [
        {
          amountUsdMicros: 5,
          basis: "list",
          allocation: "active_accounts",
          market: "us",
        },
      ],
    });
    expect(result.unspreadMicros).toBe(5);
  });
});

describe("the live margin", () => {
  it("cuts each person's month at the plan's ceiling and counts who costs more than it nets", () => {
    const people = Array.from({ length: 20 }, (_, index) => ({
      variableMicros: index === 0 ? 40_000_000 : 2_000_000,
      fixedMicros: 1_000_000,
    }));
    const live = livePlan({
      netUsd: 18.97,
      monthlyCeilingMicros: 7_000_000,
      people,
    });
    expect(live.n).toBe(20);
    expect(live.meanCostMicros).toBe(
      (7_000_000 + 1_000_000 + 19 * 3_000_000) / 20
    );
    expect(live.shareAboveNet).toBe(0);
    expect(live.p99).toBeUndefined();
  });

  it("gives a p90 across people only at 20 and a p99 at 100", () => {
    const values = Array.from({ length: 19 }, (_, index) => index);
    expect(percentileAcross(values, 0.9)).toBeUndefined();
    expect(percentileAcross([...values, 19], 0.9)).toBe(17);
  });

  it("splits variable cost into model, search, voice, browser and compute", () => {
    expect(variablePartOf("llm", "model")).toBe("model");
    expect(variablePartOf("voice", "transcribe")).toBe("voice");
    expect(variablePartOf("search", "search")).toBe("search");
    expect(variablePartOf("browser", "browser")).toBe("browser");
    expect(variablePartOf("compute", "compute")).toBe("compute");
  });
});
