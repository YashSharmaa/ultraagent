/**
 * Finding 212 (cold audit, 2026-11-18): a checkout that reached "unconfirmed" (a press that may
 * have bought it) went on as one stopped before payment, and one "confirmed" failed as "I couldn't
 * get it to the step before payment". Each is now said as it is.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@db", () => ({ db: {} }));

const { finishCheckout } = await import("@agent/lib/errands/act");

function contextAt(stage: string): Parameters<typeof finishCheckout>[0] {
  // SAFETY: finishCheckout reads only the step, its findings and the yes before these returns.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the three it reads.
  return {
    step: { place: 2 },
    findingsOf: () => ({
      checkout: {
        stage,
        site: "airindia.com",
        totalMinor: 5_894_000,
        currency: "INR",
      },
    }),
    // Their yes to go on was given, so nothing else stands between this and "done".
    answeredYes: true,
  } as never;
}

describe("a checkout as far as the browser got", () => {
  it("is never taken for one short of payment once a press may have bought it", async () => {
    const unconfirmed = await finishCheckout(contextAt("unconfirmed"));
    expect(unconfirmed).toEqual({
      status: "failed",
      outcome: "failed",
      why: "I pressed the last button and couldn't confirm it went through: check before paying again.",
    });
    expect(await finishCheckout(contextAt("confirmed"))).toEqual({
      status: "done",
    });
  });
});
