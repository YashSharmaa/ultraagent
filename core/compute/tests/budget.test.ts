import { describe, expect, it } from "vitest";
import {
  decideCodeCall,
  pastCodeTokenLimit,
  relayReserveMicros,
} from "../budget";

const now = 1_800_000_000_000;
const standing = {
  now,
  status: "running",
  attempt: 1,
  attempts: 1,
  spentMicros: 0,
  budgetMicros: 450_000,
  deadlineAt: now + 10 * 60_000,
};

describe("the code agent's budget, held inside its run (HX44)", () => {
  it("goes on with room left", () => {
    expect(decideCodeCall(standing)).toEqual({ action: "go" });
  });

  it("keeps only the hand-back near the money or the deadline", () => {
    const usable = standing.budgetMicros - relayReserveMicros;
    expect(
      decideCodeCall({ ...standing, spentMicros: Math.ceil(usable * 0.8) })
    ).toEqual({ action: "wrap_up", reason: "budget" });
    expect(decideCodeCall({ ...standing, deadlineAt: now + 60_000 })).toEqual({
      action: "wrap_up",
      reason: "deadline",
    });
  });

  it("stops past either, and leaves the relay room to hand back", () => {
    expect(
      decideCodeCall({
        ...standing,
        spentMicros: standing.budgetMicros - relayReserveMicros,
      })
    ).toEqual({ action: "stop", reason: "budget" });
    expect(decideCodeCall({ ...standing, deadlineAt: now })).toEqual({
      action: "stop",
      reason: "deadline",
    });
  });

  it("stops a run whose job ended, or that a later try took over", () => {
    expect(decideCodeCall({ ...standing, status: "cancelled" })).toEqual({
      action: "stop",
      reason: "not_running",
    });
    expect(decideCodeCall({ ...standing, attempts: 2 })).toEqual({
      action: "stop",
      reason: "superseded",
    });
  });

  it("stops on tokens only past a backstop no real job reaches", () => {
    expect(
      pastCodeTokenLimit({
        inputTokens: 900_000,
        cacheReadTokens: 600_000,
        outputTokens: 40_000,
      })
    ).toBe(false);
    expect(
      pastCodeTokenLimit({
        inputTokens: 3_500_000,
        cacheReadTokens: 100_000,
        outputTokens: 0,
      })
    ).toBe(true);
  });
});
