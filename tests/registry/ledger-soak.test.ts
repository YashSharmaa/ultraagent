/**
 * The ledger at the model's door counts, and refuses nothing, until the founders' soak says so
 * (the convergence cold check on batch 7b; decision PRG290). The soak runs on a live bot
 * once the release is live: `/ops/prompts`'s soak panel (planned) shows `registry.unregistered` of
 * each kind per day over 14 days, and when a kind shows 14 days of zero a reviewed deploy flips that
 * switch alone to `refuse`, its row naming the panel's evidence. This test moves with that row.
 */
import { describe, expect, it } from "vitest";
import { sessionLedger } from "@config/settings";

describe("the ledger's switches before the soak", () => {
  it("counts a text the door never handed, on a session no person writes into and on a person's own", () => {
    expect(sessionLedger.unknown).toBe("count");
    expect(sessionLedger.personUnknown).toBe("count");
  });
});
