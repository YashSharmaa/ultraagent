/**
 * The live-key prefix check comes first (agent protocols, P6; AGP9, AGB-p6-p7-1): a processor's
 * key shaped as a live one reads as unset in the composition while its live switch is off, so no
 * payment adapter is ever built on one, and the adapter's own check stays beneath it.
 */
import { describe, expect, it } from "vitest";
import {
  agentCommerceSchemes,
  payMandatesSettings,
  providerEnv,
  refusingLiveKeys,
  withPaymentSwitches,
} from "@compose/pay-mandates";
import { isLiveKey, testModeReader } from "@core/pay-mandates/test-keys";

/** Keys built at run time, so no file holds anything shaped as a real one. */
const stripeLive = `sk_live_${"x".repeat(15)}`;
const stripeTest = `sk_test_${"x".repeat(15)}`;
const razorLive = `rzp_live_${"x".repeat(12)}`;

const noDeps = {
  fetch: () => Promise.reject(new Error("no network")),
  now: () => 0,
  routeFor: () => {
    throw new Error("no routes");
  },
};

/** The shared payment tokens adapter's own environment, as the composition hands it over. */
function adapterEnv(value: string) {
  const read = withPaymentSwitches((name) =>
    name === "STRIPE_MANDATE_SECRET_KEY" ? value : undefined
  );
  return {
    STRIPE_MANDATE_SECRET_KEY: read("STRIPE_MANDATE_SECRET_KEY"),
    PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE: read(
      "PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE"
    ),
  };
}

describe("the live-key prefix check", () => {
  it("knows each processor's live prefix, and nothing else", () => {
    expect(isLiveKey(stripeLive)).toBe(true);
    expect(isLiveKey(` ${razorLive}`)).toBe(true);
    expect(isLiveKey("rk_live_abc")).toBe(true);
    expect(isLiveKey(stripeTest)).toBe(false);
    expect(isLiveKey("rzp_test_abc")).toBe(false);
    expect(isLiveKey("anything else")).toBe(false);
  });

  it("reads a live key as unset unless every provider that declares it is live, naming it only", () => {
    const refused: string[] = [];
    const read = testModeReader({
      read: (name) => (name === "SHARED" ? stripeLive : stripeLive),
      owners: new Map([
        ["SHARED", ["stripe", "stripe-shared-tokens"]],
        ["OWN", ["stripe"]],
      ]),
      liveOn: (id) => id === "stripe",
      refused: (name) => refused.push(name),
    });
    expect(read("SHARED")).toBeUndefined();
    expect(read("OWN")).toBe(stripeLive);
    // A variable no payment provider declares is never this check's.
    expect(read("SOMETHING_ELSE")).toBe(stripeLive);
    expect(refused).toEqual(["SHARED"]);
  });

  it("refuses Stripe's and Razorpay's live keys in the composition while the settings keep test mode", () => {
    const env = (name: string) =>
      ({
        STRIPE_MANDATE_SECRET_KEY: stripeLive,
        RAZORPAY_KEY_ID: razorLive,
        RAZORPAY_KEY_SECRET: "secret-for-tests",
        UNRELATED_KEY: stripeLive,
      })[name];
    const refused: string[] = [];
    const read = refusingLiveKeys(env, payMandatesSettings(), (name) =>
      refused.push(name)
    );
    expect(read("STRIPE_MANDATE_SECRET_KEY")).toBeUndefined();
    expect(read("RAZORPAY_KEY_ID")).toBeUndefined();
    expect(read("RAZORPAY_KEY_SECRET")).toBe("secret-for-tests");
    expect(read("UNRELATED_KEY")).toBe(stripeLive);
    expect(refused.toSorted()).toEqual([
      "RAZORPAY_KEY_ID",
      "STRIPE_MANDATE_SECRET_KEY",
    ]);
    expect(
      providerEnv("razorpay", env, payMandatesSettings()).RAZORPAY_KEY_ID
    ).toBeUndefined();
    expect(
      withPaymentSwitches(env)("STRIPE_MANDATE_SECRET_KEY")
    ).toBeUndefined();
  });

  it("takes a live key once the settings turn every provider that declares it on", () => {
    const settings = payMandatesSettings();
    const live = {
      ...settings,
      live: { ...settings.live, stripe: true, "stripe-shared-tokens": true },
    };
    const read = refusingLiveKeys(
      (name) => (name === "STRIPE_MANDATE_SECRET_KEY" ? stripeLive : undefined),
      live
    );
    expect(read("STRIPE_MANDATE_SECRET_KEY")).toBe(stripeLive);
  });

  it("builds no shared-token scheme on a live key, and one on a test key", () => {
    expect(
      agentCommerceSchemes({ ...noDeps, env: adapterEnv(stripeLive) }).size
    ).toBe(0);
    expect([
      ...agentCommerceSchemes({
        ...noDeps,
        env: adapterEnv(stripeTest),
      }).keys(),
    ]).toEqual(["stripe-shared-tokens"]);
  });
});
