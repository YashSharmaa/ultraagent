/**
 * A store's after-sale buttons are commits (round 2b, PU-4): the press asks first, bound to the
 * order, as any cancel does. Plain reading of an order is not one.
 */
import { describe, expect, it } from "vitest";
import { commits } from "../commit";

describe("the commit floor's after-sale words", () => {
  it.each([
    "Cancel selected items",
    "Cancel the selected item",
    "Request cancellation",
    "Request a return",
    "Request refund",
  ])("asks before pressing %s", (name) => {
    expect(commits({ role: "button", name })).toBe(true);
  });

  it.each(["View order details", "Track package", "Return policy"])(
    "lets %s through",
    (name) => {
      expect(commits({ role: "button", name })).toBe(false);
    }
  );
});
