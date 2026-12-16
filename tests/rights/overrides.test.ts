/**
 * A database row can make something be kept for less time and never for longer, and it cannot
 * move a floor at all: that is the law's to set, and a reviewed deploy's to write down. Otherwise
 * `pnpm ctl set` would quietly undo the published schedule, in either direction.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";

function withRow(path: string, value: JsonValue) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations: [],
    layers: [{ source: "db", entries: [{ path, value }] }],
  });
}

describe("a row on a retention period", () => {
  it.each([
    ["messagesDays", 120],
    ["tracesDays", 90],
    ["infrastructureLogsDays", 400],
    ["attachmentHours", 48],
    ["screenshotDays", 30],
    ["memoryIdleMonths", 24],
    ["consentKeptMonths", 120],
  ])("cannot lengthen %s", (field, value) => {
    const effective = withRow(`markets.us.retention.${field}`, value);
    expect(effective.rejected).toHaveLength(1);
    expect(effective.rejected[0]?.paths).toEqual([
      `markets.us.retention.${field}`,
    ]);
  });

  it.each([
    ["messagesDays", 30],
    ["attachmentHours", 6],
    ["screenshotDays", 1],
    ["memoryIdleMonths", 6],
  ])("can shorten %s", (field, value) => {
    const effective = withRow(`markets.us.retention.${field}`, value);
    expect(effective.rejected).toEqual([]);
    expect(
      Object.entries(effective.plane.markets.us?.retention ?? {}).find(
        ([name]) => name === field
      )?.[1]
    ).toBe(value);
  });

  // Traces purge at a fixed 35 days (core/audit/retention.ts), so a row may not move what the
  // schedule says of them either way until the purge reads it (finding 122).
  it("cannot change tracesDays, either way", () => {
    for (const value of [14, 90]) {
      const effective = withRow("markets.us.retention.tracesDays", value);
      expect(effective.rejected).toHaveLength(1);
    }
  });
});

describe("a row on a floor", () => {
  it("cannot remove India's", () => {
    const effective = withRow("markets.in.retention.floors", []);
    expect(effective.rejected).toHaveLength(1);
    expect(effective.plane.markets.in?.retention.floors.length).toBeGreaterThan(
      0
    );
  });

  it("cannot add one anywhere", () => {
    const effective = withRow("markets.us.retention.floors", [
      {
        class: "messages",
        days: 3650,
        obligation: "made-up/rule",
        basis: "Nobody reviewed this.",
      },
    ]);
    expect(effective.rejected).toHaveLength(1);
    expect(effective.plane.markets.us?.retention.floors).toEqual([]);
  });
});
