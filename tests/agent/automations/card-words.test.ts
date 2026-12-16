/**
 * An automation's card in the words the plane gives it, after the product's name has been filled
 * into all of them (`automationCopyOf`): a recipe's read line names their recipe, never the
 * product. With `{{name}}` it read "your recipe “Agent”, run offline" for a recipe called "payouts
 * check" (the flows lane, 2026-11-11). And its Next is when they are told, as When says, not the
 * early start its run window takes. Made-up recipe.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { automationSpecSchema } from "@core/automations/model";
import { looksText } from "@core/automations/words";
import { automationCard } from "@core/living/automation";
import { automationCopyOf } from "@agent/lib/automations/switch";

/** Their recipe each Monday at 9 (Kolkata), held to a total over 1000. */
function payoutsCheck() {
  const spec = automationSpecSchema.parse({
    kind: "standing",
    trigger: { kind: "schedule", days: [1], at: "09:00" },
    read: {
      kind: "code",
      recipe: "6f1c9a52-7d3e-4b8a-9c11-2a4b6c8d0e1f",
      name: "payouts check",
      figure: "total",
      figureLabel: "total paid out",
    },
    condition: { kind: "above", value: 1000 },
  });
  if (spec.kind !== "standing") throw new Error("Not standing.");
  return spec;
}

describe("a recipe's card, in the plane's words", () => {
  it("names their recipe, not the product", () => {
    const spec = payoutsCheck();
    const line = looksText(spec.read, automationCopyOf(controlPlane));
    expect(line).toBe("your recipe “payouts check”, run offline");
    expect(line).not.toContain(controlPlane.product.name);
  });

  it("says Next at the time it tells them, not its run's early start", () => {
    // Monday 16 November, 8:48 in Kolkata: the run's start, twelve minutes before its time.
    const startAt = Date.parse("2026-11-16T08:48:00+05:30");
    const card = automationCard({
      id: "6f1c9a52-7d3e-4b8a-9c11-2a4b6c8d0e1f",
      handle: 1,
      label: "Payouts check",
      spec: payoutsCheck(),
      status: "active",
      nextRunAt: startAt,
      runs: [],
      zone: "Asia/Kolkata",
      now: Date.parse("2026-11-11T10:00:00+05:30"),
      copy: automationCopyOf(controlPlane),
    });
    const next = card.text.split("\n").find((line) => line.startsWith("Next:"));
    expect(next).toMatch(/9:00/u);
    expect(next).not.toMatch(/8:48/u);
  });
});
