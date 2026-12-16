/**
 * The beta set and its money (B3: N11 and N15 per market; decision SS6), as the file sets them: what
 * a tester in Australia and India gets at `beta`, what waits and on whom, India's ceiling, and the
 * cost model's copy of each ceiling held to the control plane's, so the two never read apart.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { costs } from "@config/costs";
import { decideReservation } from "@core/orchestration/limits";
import { workerKinds } from "@core/orchestration/kinds";

const market = (id: string) => {
  const found = controlPlane.markets[id];
  if (!found) throw new Error(`No market ${id}.`);
  return found;
};

describe("the beta set (N15)", () => {
  it("gives Australia pictures marked as AI, groups owner-only, and buying with the person paying", () => {
    const au = market("au");
    expect(au.features.imageGeneration).toBe(true);
    expect(au.features.imageEdits).toBe(true);
    expect(au.features.groupChats).toBe(true);
    expect(au.features.payments).toBe(true);
    expect(au.payments.modes).toEqual(["handoff"]);
    expect(au.features.paymentRails).toBe(false);
  });

  it("gives India groups, and keeps pictures off until the synthetic-media rule is settled", () => {
    const india = market("in");
    expect(india.features.groupChats).toBe(true);
    expect(india.features.imageGeneration).toBe(false);
  });

  it("leaves real sites to the founders' N4 and N14, and voice replies to the guard that holds them", () => {
    // Real-site browsing holds only at `internal` whatever a block says (RV1), and spoken replies
    // only at `internal` (VR2, `core/media/spoken-replies.ts`): neither is this file's to open.
    for (const id of ["au", "in"]) {
      expect(market(id).features.realSiteCommits).toBe(false);
    }
  });
});

describe("India's money at beta (N11)", () => {
  const india = market("in");
  const spend = india.spend;

  it("is $0.60 a day, degrading at 80%", () => {
    expect(spend?.ceilingMicros).toBe(600_000);
    expect(spend?.degradeAt).toBe(0.8);
  });

  it("pays for any one job at what it measured, where $0.25 paid for none", () => {
    if (!spend) throw new Error("No spend in India.");
    const limits = { chatHeadroom: 0.1, minBudgetMicros: 10_000 };
    const granted = (ceilingMicros: number, askedMicros: number) => {
      const decision = decideReservation({
        askedMicros,
        ceiling: { ...spend, ceilingMicros },
        spent: { knownMicros: 0, unknownCalls: 0 },
        spokenForMicros: 0,
        limits,
      });
      return decision.outcome === "granted" ? decision.budgetMicros : 0;
    };
    // What each kind measured (`core/orchestration/kinds.ts`): research about 310k for a
    // comparison of four, shopping about 200k, and the browser's budget as it asks.
    const measured = { research: 310_000, shopping: 200_000 };
    expect(granted(250_000, workerKinds.research.budgetMicros)).toBeLessThan(
      measured.research
    );
    expect(
      granted(600_000, workerKinds.research.budgetMicros)
    ).toBeGreaterThanOrEqual(measured.research);
    expect(
      granted(600_000, workerKinds.shopping.budgetMicros)
    ).toBeGreaterThanOrEqual(measured.shopping);
  });

  it("is the figure the cost model reads, in every market it prices", () => {
    for (const [id, daily] of Object.entries(
      costs.assumptions.dailyCeilingMicros
    )) {
      expect([id, daily]).toEqual([id, market(id).spend?.ceilingMicros]);
    }
  });
});
