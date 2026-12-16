/**
 * What `retention.safety_records` rests on: evaluation results on the ledger outlast two years
 * past the year they were made. Research readings, not legal advice. Decision LB6.
 */
import { describe, expect, it } from "vitest";
import { auditTierOf } from "@core/audit/events";
import { auditExpiresAt } from "@core/audit/retention";

describe("safety records", () => {
  it("keeps an evaluation result past two years and the rest of its year", () => {
    for (const at of ["2026-01-01T00:00:00Z", "2026-12-31T23:59:59Z"]) {
      const made = Date.parse(at);
      const ends = auditExpiresAt(made, auditTierOf("ai.eval_gate_result"));
      const year = new Date(made).getUTCFullYear();
      expect(ends).toBeGreaterThan(
        Date.parse(`${String(year + 2)}-12-31T23:59:59Z`)
      );
    }
  });
});
