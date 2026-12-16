/**
 * `--saved-address` on the real-site lane (F03, KF4): the checkout scenarios' person gets the
 * made-up contact and address `seed-vault-details.ts` saves (PIN 560001), so the PIN fill from
 * one saved address and a guest checkout's details can run live. Nothing is saved without the
 * flag, and never for a scenario that reaches no checkout.
 */
import { describe, expect, it } from "vitest";
import {
  savedAddressScenarios,
  seedsSavedAddress,
} from "../real-sites-saved.ts";

describe("which scenarios get a saved address (KF4)", () => {
  it("the cot's PIN fill and the store's guest checkout, with the flag", () => {
    expect([...savedAddressScenarios].toSorted()).toEqual(["cot3", "store"]);
    expect(seedsSavedAddress("cot3", ["--internal", "--saved-address"])).toBe(
      true
    );
    expect(seedsSavedAddress("store", ["--saved-address"])).toBe(true);
  });

  it("none without the flag, and none for a scenario that reaches no checkout", () => {
    expect(seedsSavedAddress("cot3", ["--internal"])).toBe(false);
    expect(seedsSavedAddress("flight", ["--saved-address"])).toBe(false);
    expect(seedsSavedAddress("browse", ["--saved-address"])).toBe(false);
  });
});
