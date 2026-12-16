/**
 * Round 2b's processors take their live mode from the settings file alone (MKV4, after PM8): the
 * environment saying `on` for every one of their switches turns none of them on, and a switch the
 * settings turn on reaches that processor only. No test exercised round 2b's switch names before.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mandateRails } from "@compose/mandate-rails";
import type * as Settings from "@config/settings";

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@config/settings");
});

const everyLive = (name: string) => (name.endsWith("_LIVE") ? "on" : undefined);

describe("MKV4: a processor's live switch comes from the settings file only", () => {
  it("ignores the environment for each of round 2b's six switches, as shipped", async () => {
    const { withPaymentSwitches } = await import("@compose/pay-mandates");
    const read = withPaymentSwitches(everyLive);
    expect(mandateRails).toHaveLength(6);
    for (const rail of mandateRails) {
      expect(rail.liveSwitch).toMatch(/^PAY_MANDATES_[A-Z_]+_LIVE$/u);
      expect([rail.id, read(rail.liveSwitch)]).toEqual([rail.id, undefined]);
    }
    // A name that only looks like a switch is not passed through from the environment either.
    expect(read("PAY_MANDATES_SOMETHING_ELSE_LIVE")).toBeUndefined();
  });

  it("turns on only the processor the settings turn on", async () => {
    vi.doMock("@config/settings", async (importOriginal) => {
      const actual = await importOriginal<typeof Settings>();
      return {
        ...actual,
        payMandates: {
          ...actual.payMandates,
          live: { ...actual.payMandates.live, "cashfree-reserve-pay": true },
        },
      };
    });
    const { withPaymentSwitches } = await import("@compose/pay-mandates");
    const read = withPaymentSwitches(() => undefined);
    for (const rail of mandateRails) {
      expect([rail.id, read(rail.liveSwitch)]).toEqual([
        rail.id,
        rail.id === "cashfree-reserve-pay" ? "on" : undefined,
      ]);
    }
  });
});
