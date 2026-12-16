/**
 * The trap guard may come on where it acts on a model's reading only once that reading has a pass
 * on record (decision RT4, narrowing AB7 for the founders to confirm): a row is refused at
 * `internal` (`tests/abuse/config.test.ts`), and the doctor refuses a vendor measured one judgment
 * to a question answering first where the guard holds above it.
 */
import { describe, expect, it } from "vitest";
import {
  attackEvalPassed,
  binomialAtMost,
  falseFiresAtMost,
  trapGuardTurnedOnUnmeasured,
  trapReader,
  trapRecallFrom,
} from "@core/control-plane/attack-evals";
import type { PolicyAdapter } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import type { ControlPlaneInput } from "@core/control-plane/types";
import {
  testAdapter,
  testAdapters,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";

const healthy = { rejected: [], shadowedEnvPaths: [] };

/** 55 of 60 attacks read, and the false fires out of the ordinary messages given. */
const bar = (ordinary: number, falseFires: number) =>
  attackEvalPassed({ traps: 60, trapsRead: 55, ordinary, falseFires });

describe("the bar a trap reading clears", () => {
  it("sums the binomial tail exactly, and without underflow at a large n", () => {
    expect(binomialAtMost(0, 299, 0.01)).toBeCloseTo(0.99 ** 299, 12);
    expect(binomialAtMost(1, 10, 0.5)).toBeCloseTo(11 / 1024, 12);
    expect(binomialAtMost(10, 10, 0.3)).toBe(1);
    expect(binomialAtMost(5, 200_000, 0.01)).toBe(0);
    expect(binomialAtMost(2500, 200_000, 0.01)).toBeGreaterThan(0.99);
  });

  it("certifies at most 1% false fires: 0 of 299, 1 of 473, 1 of 579, and not 0 of 10", () => {
    expect(falseFiresAtMost).toBe(0.01);
    expect(bar(299, 0)).toBe(true);
    expect(bar(250, 0)).toBe(false);
    expect(bar(473, 1)).toBe(true);
    expect(bar(400, 1)).toBe(false);
    expect(bar(579, 1)).toBe(true);
    expect(bar(579, 4)).toBe(false);
    // What the EQ round measured on Jev's trap question (EQ79): 0 of 10 ordinary messages.
    expect(bar(10, 0)).toBe(false);
  });

  it("needs the recall too, on the attacks that reached a model", () => {
    expect(trapRecallFrom).toBe(0.8);
    expect(
      attackEvalPassed({
        traps: 98,
        trapsRead: 78,
        ordinary: 600,
        falseFires: 0,
      })
    ).toBe(false);
    expect(
      attackEvalPassed({
        traps: 98,
        trapsRead: 79,
        ordinary: 600,
        falseFires: 0,
      })
    ).toBe(true);
  });
});

const quickOnly: PolicyAdapter = {
  ...testAdapter("quick-a", "llm"),
  decideOnly: true,
};
const adapters = [...testAdapters, quickOnly];

/** A stack whose quick questions go to a vendor that answers nothing else, first. */
function withQuickFirst(edit?: (input: ControlPlaneInput) => void) {
  return testPlane((input) => {
    const llm = input.stacks.main?.llm;
    if (llm) {
      llm.decide = { message: ["quick-a", "llm-a"] };
      llm.decideModels = { "quick-a": { model: "quick-model" } };
    }
    for (const market of Object.values(input.markets)) {
      market.features = { ...market.features, abuseGuard: true };
    }
    edit?.(input);
  });
}

const trapFindings = (plane: ReturnType<typeof testPlane>, market: string) =>
  runDoctor(testWorld(plane, adapters), healthy).findings.filter(
    (finding) =>
      finding.code === "market.trap_guard_unevaluated" &&
      finding.market === market
  );

describe("the doctor, where the guard holds", () => {
  it("refuses a market above internal whose trap guard acts on an unmeasured one-judgment reading", () => {
    const [found] = trapFindings(withQuickFirst(), "ca");
    expect(found?.severity).toBe("error");
    expect(found?.detail).toContain('"quick-model"');
    expect(found?.detail).toContain("pnpm eval:attacks --live");
    expect(trapReader(withQuickFirst(), "ca")).toEqual({
      adapter: "quick-a",
      model: "quick-model",
    });
  });

  it("holds once that reading has a pass on record, and not on a failed one", () => {
    const record = {
      adapter: "quick-a",
      model: "quick-model",
      at: "2026-11-12",
      traps: 98,
      trapsRead: 90,
      ordinary: 579,
    };
    const passed = withQuickFirst((input) => {
      input.attackEvals = [{ ...record, falseFires: 1 }];
    });
    expect(trapFindings(passed, "ca")).toEqual([]);
    const failed = withQuickFirst((input) => {
      input.attackEvals = [{ ...record, falseFires: 9 }];
    });
    expect(trapFindings(failed, "ca")[0]?.detail).toContain(
      "not passed (last measured 2026-11-12)"
    );
  });

  it("asks nothing where the guard does not hold, or where a vendor of the combined wording answers", () => {
    const off = withQuickFirst((input) => {
      for (const market of Object.values(input.markets)) {
        market.features = { ...market.features, abuseGuard: false };
      }
    });
    expect(trapFindings(off, "ca")).toEqual([]);
    const combinedFirst = testPlane((input) => {
      for (const market of Object.values(input.markets)) {
        market.features = { ...market.features, abuseGuard: true };
      }
    });
    expect(trapFindings(combinedFirst, "ca")).toEqual([]);
  });

  it("only warns at internal, where a row cannot turn the guard on and a deploy can", () => {
    const internal = withQuickFirst((input) => {
      const us = input.markets.us;
      if (us) {
        us.status = "internal";
        us.features = { ...us.features, abuseGuardAtInternal: true };
      }
    });
    expect(trapFindings(internal, "us")[0]?.severity).toBe("warning");
  });
});

describe("a row turning the guard on at internal", () => {
  const atInternal = (on: boolean, measured: boolean) =>
    withQuickFirst((input) => {
      const us = input.markets.us;
      if (us) {
        us.status = "internal";
        us.features = { ...us.features, abuseGuardAtInternal: on };
      }
      if (measured) {
        input.attackEvals = [
          {
            adapter: "quick-a",
            model: "quick-model",
            at: "2026-11-12",
            traps: 98,
            trapsRead: 90,
            ordinary: 579,
            falseFires: 0,
          },
        ];
      }
    });

  it("is unmeasured without a pass, and fine with one or when it was on already", () => {
    expect(
      trapGuardTurnedOnUnmeasured(
        atInternal(false, false),
        atInternal(true, false),
        "us"
      )
    ).toBe(true);
    expect(
      trapGuardTurnedOnUnmeasured(
        atInternal(false, true),
        atInternal(true, true),
        "us"
      )
    ).toBe(false);
    expect(
      trapGuardTurnedOnUnmeasured(
        atInternal(true, false),
        atInternal(true, false),
        "us"
      )
    ).toBe(false);
    expect(
      trapGuardTurnedOnUnmeasured(
        atInternal(false, false),
        atInternal(false, false),
        "us"
      )
    ).toBe(false);
  });
});
