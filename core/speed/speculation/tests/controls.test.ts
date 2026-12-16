/**
 * The holds and the caps on a read ahead (the speed design's section 6; decision SXS2-S1-3): each
 * hold stops one, a market that serves nobody stops one, and each cap, the spend ceiling's degrade
 * point included, stops the read that would pass it and not the one before.
 */
import { describe, expect, it } from "vitest";
import { speculationCappedBy } from "../caps";
import type { SpeculationLimits, SpeculationLoad } from "../caps";
import { chanceBandOf } from "../counts";
import { dangerHoldOf, speculationHeldBy, speculationHolds } from "../holds";
import type { SpeculationHoldFacts } from "../holds";

const clear: SpeculationHoldFacts = {
  crisis: false,
  danger: "clear",
  agePending: false,
  paused: false,
  withdrawn: false,
  erasing: false,
  group: false,
  incognito: false,
  forwarded: false,
  othersWords: false,
  throttled: false,
  marketStatus: "internal",
};

describe("the holds", () => {
  it("stop nothing on a clear message in a market that serves people, a danger reading still racing included", () => {
    expect(speculationHeldBy(clear)).toBeUndefined();
    expect(speculationHeldBy({ ...clear, danger: "pending" })).toBeUndefined();
    for (const status of ["beta", "live"]) {
      expect(
        speculationHeldBy({ ...clear, marketStatus: status })
      ).toBeUndefined();
    }
  });

  it("each stop one, with its own code", () => {
    const cases: readonly [Partial<SpeculationHoldFacts>, string][] = [
      [{ crisis: true }, "crisis"],
      [{ danger: "flagged" }, "danger"],
      [{ danger: "late" }, "danger"],
      [{ agePending: true }, "age"],
      [{ paused: true }, "paused"],
      [{ withdrawn: true }, "withdrawn"],
      [{ erasing: true }, "erasing"],
      [{ group: true }, "group"],
      [{ incognito: true }, "incognito"],
      [{ forwarded: true }, "forwarded"],
      [{ othersWords: true }, "others_words"],
      [{ throttled: true }, "throttled"],
      [{ marketStatus: "waitlist" }, "market"],
      [{ marketStatus: "off" }, "market"],
      [{ marketStatus: "hold" }, "market"],
      [{ marketStatus: "deny" }, "market"],
      [{ marketStatus: undefined }, "market"],
    ];
    for (const [facts, code] of cases) {
      expect(speculationHeldBy({ ...clear, ...facts })).toBe(code);
    }
    // Every code on the list has a case above that gives it.
    expect(new Set(cases.map(([, code]) => code))).toEqual(
      new Set(speculationHolds)
    );
  });
});

const limits: SpeculationLimits = {
  readsPerDay: 60,
  paidReadsPerDay: 20,
  microsPerDay: 20_000,
  atOncePerPerson: 3,
  atOncePerProcess: 16,
  readsPerTurn: 2,
  nextPagesPerTurn: 2,
};

const none: SpeculationLoad = {
  readsToday: 0,
  paidToday: 0,
  microsToday: 0,
  personAtOnce: 0,
  processAtOnce: 0,
  turnReads: 0,
  turnPages: 0,
};

function capped(
  load: Partial<SpeculationLoad>,
  options: {
    readonly paid?: boolean;
    readonly nextPage?: boolean;
    readonly spend?: "ok" | "degrade" | "ceiling";
  } = {}
) {
  return speculationCappedBy({
    load: { ...none, ...load },
    limits,
    paid: options.paid ?? false,
    nextPage: options.nextPage ?? false,
    spend: options.spend ?? "ok",
  });
}

// Step S2's glue reads the message's danger once its part is in (the S2 cold check: an inverted
// mapping passed every test). Only a reading of none is clear, and a reading nobody gave is late.
describe("a message's danger read, as the holds read it", () => {
  it("is clear only from none, flagged from any other reading, and late where none came", () => {
    expect(dangerHoldOf("none")).toBe("clear");
    for (const signal of [
      "self_harm",
      "eating_disorder",
      "harm_to_others",
    ] as const) {
      for (const strength of ["clear", "possible"] as const) {
        expect(dangerHoldOf({ signal, strength })).toBe("flagged");
      }
    }
    expect(dangerHoldOf(undefined)).toBe("late");
    expect(
      speculationHeldBy({
        ...clear,
        danger: dangerHoldOf({ signal: "self_harm", strength: "possible" }),
      })
    ).toBe("danger");
    expect(
      speculationHeldBy({ ...clear, danger: dangerHoldOf(undefined) })
    ).toBe("danger");
  });
});

// The fifth part's chance, as `triage.first_read` counts it (step S2): its tenth, a sure one in the
// top band, and nothing that is not a chance in the bottom one.
describe("a chance's band", () => {
  it("is its tenth, from 0.0 to 0.9", () => {
    expect(chanceBandOf(0)).toBe("0.0");
    expect(chanceBandOf(0.69)).toBe("0.6");
    expect(chanceBandOf(0.7)).toBe("0.7");
    expect(chanceBandOf(0.8)).toBe("0.8");
    expect(chanceBandOf(1)).toBe("0.9");
    expect(chanceBandOf(Number.NaN)).toBe("0.0");
    expect(chanceBandOf(-0.2)).toBe("0.0");
  });
});

describe("the caps", () => {
  it("let the last read under each cap go, and stop the one that would pass it", () => {
    const cases: readonly [
      keyof SpeculationLoad,
      number,
      string,
      { readonly paid?: boolean; readonly nextPage?: boolean },
    ][] = [
      ["readsToday", 60, "reads_day", {}],
      ["paidToday", 20, "paid_day", { paid: true }],
      ["microsToday", 20_000, "micros_day", { paid: true }],
      ["personAtOnce", 3, "person_at_once", {}],
      ["processAtOnce", 16, "process_at_once", {}],
      ["turnReads", 2, "turn_reads", {}],
      ["turnPages", 2, "turn_pages", { nextPage: true }],
    ];
    for (const [field, limit, code, options] of cases) {
      expect(capped({ ...none, [field]: limit - 1 }, options)).toBeUndefined();
      expect(capped({ ...none, [field]: limit }, options)).toBe(code);
    }
  });

  it("hold paid reads alone to the paid and the spend caps, and next pages to their own", () => {
    expect(capped({ paidToday: 20, microsToday: 20_000 })).toBeUndefined();
    expect(capped({ turnReads: 2 }, { nextPage: true })).toBeUndefined();
    expect(capped({ turnPages: 2 })).toBeUndefined();
  });

  it("stop everything near the spend ceiling and at it", () => {
    expect(capped({}, { spend: "degrade" })).toBe("spend");
    expect(capped({}, { spend: "ceiling" })).toBe("spend");
  });
});
