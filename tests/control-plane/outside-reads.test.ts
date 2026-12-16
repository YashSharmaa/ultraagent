/**
 * The row is the enforcement (SAF26, SAF27; the outside review's H1): every tool whose row in the
 * tools table says `reads: "outside"` has its output screened and the turn marked where its own call
 * noted no read, except the tools still noting their own (`notedByThemselves`), a list that may only
 * shrink. So a new tool that reads other people's words is marked by its row, never by memory.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { notedByThemselves } from "@agent/lib/registry/outside-reads";

/** How many the list held when the row became the enforcement: it may only fall from here. */
const heldAtTheStart = 133;

describe("the tools still noting their own reads (SAF27)", () => {
  const outside = new Set(
    Object.entries(controlPlane.tools)
      .filter(([, entry]) => entry.reads === "outside")
      .map(([name]) => name)
  );

  it("only shrinks", () => {
    expect(notedByThemselves.size).toBeLessThanOrEqual(heldAtTheStart);
  });

  it("names only tools whose row says they read outside words", () => {
    expect([...notedByThemselves].filter((name) => !outside.has(name))).toEqual(
      []
    );
  });

  it("leaves the tools the review named to their rows", () => {
    for (const name of [
      "care-reminders",
      "team-list",
      "team-kit",
      "my_groups",
      "catch_up_on_group",
      "kept_results",
      "trips-list",
      "restore_version",
    ]) {
      expect({ name, outside: outside.has(name) }).toEqual({
        name,
        outside: true,
      });
      expect(notedByThemselves.has(name)).toBe(false);
    }
  });
});
