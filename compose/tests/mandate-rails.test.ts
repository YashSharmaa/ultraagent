import { describe, expect, it } from "vitest";
import { providersFor } from "@core/ports/mandate-rails";
import type { MandateRailKind } from "@core/ports/mandate-rails";
import {
  mandateRailPorts,
  mandateRails,
  mandateRailsDoctor,
} from "@compose/mandate-rails";

const noModel = () => {
  throw new Error("No model here.");
};

const ids = (country: string, rail: MandateRailKind) =>
  providersFor(mandateRails, country, rail);

describe("the round 2b payment providers", () => {
  it("covers each main market's rails: UPI AutoPay and Reserve Pay in India, PayTo and cards in Australia, cards and wallets in the US", () => {
    expect(ids("IN", "upi_autopay")).toEqual(["phonepe", "paytm"]);
    expect(ids("IN", "upi_reserve_pay")).toEqual(["cashfree-reserve-pay"]);
    expect(ids("AU", "payto")).toEqual(["azupay-payto", "adyen"]);
    expect(ids("AU", "card")).toEqual(["square", "adyen"]);
    expect(ids("US", "card")).toEqual(["square", "adyen"]);
    expect(ids("US", "apple_pay")).toEqual(["adyen"]);
    expect(ids("US", "google_pay")).toEqual(["adyen"]);
  });

  it("gives every provider a founders' line and a live switch that ships unset", () => {
    for (const rail of mandateRails) {
      expect(rail.founders.length).toBeGreaterThan(40);
      expect(rail.liveSwitch).toMatch(/^PAY_MANDATES_[A-Z_]+_LIVE$/u);
    }
    expect(mandateRailsDoctor({}).every((row) => !row.live)).toBe(true);
  });

  it("names, for the doctor, every variable still missing, by name and never a value", () => {
    const report = mandateRailsDoctor({
      PAYTM_MID: "x",
      PAYTM_MERCHANT_KEY: "y",
      PAY_MANDATES_ADYEN_LIVE: "on",
    });
    const byId = new Map(report.map((each) => [each.id, each]));
    expect(byId.get("paytm")?.ready).toBe(true);
    expect(byId.get("phonepe")?.missing).toEqual([
      "PHONEPE_CLIENT_ID",
      "PHONEPE_CLIENT_SECRET",
      "PHONEPE_CLIENT_VERSION",
    ]);
    expect(byId.get("adyen")?.missing).toEqual([
      "ADYEN_API_KEY",
      "ADYEN_MERCHANT_ACCOUNT",
      "ADYEN_LIVE_URL_PREFIX",
    ]);
    expect(JSON.stringify(report)).not.toContain('"y"');
  });

  it("builds only the providers whose keys are there, and none with nothing set: everything ships off", () => {
    const deps = {
      env: {},
      fetch: globalThis.fetch,
      routeFor: noModel,
      now: Date.now,
    };
    expect(mandateRailPorts(deps).size).toBe(0);
    const some = mandateRailPorts({
      ...deps,
      env: {
        SQUARE_ACCESS_TOKEN: "t",
        AZUPAY_CLIENT_ID: "c",
        AZUPAY_API_KEY: "k",
      },
    });
    expect([...some.keys()].toSorted()).toEqual(["azupay-payto", "square"]);
  });
});
