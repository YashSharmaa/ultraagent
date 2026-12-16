/**
 * A recipe figure's line, on a session that has read their file (the workspace round, HX83): the
 * `value` an automation holds a figure to is in the figure's own unit and only decides when to tell
 * them, so it is not read as an amount in minor units, and "tell me if the total is over $1000" asks
 * nothing. A fare's `belowMinor`, which a tap can act on, is still an amount and still asked about
 * when they never said it. Made-up words and a made-up file.
 */
import { describe, expect, it } from "vitest";
import { tools } from "@config/tools";
import { judgeCall, slotValuesOf } from "@core/safety/provenance";
import type { SlotEvidence } from "@core/safety/provenance";
import { digestHolds, digestOf } from "@core/safety/read-digest";
import { tokensToRemember } from "@core/safety/saved-text";

/** A session that has read their payouts export, and what they typed this turn. */
function readTheirFile(own: string): SlotEvidence {
  const digest = digestOf(
    tokensToRemember(
      "date,payout,amount\n2026-11-02,po_1,410.00\n2026-11-04,po_2,512.25\n2026-11-06,po_3,312.25\n"
    )
  );
  return {
    own,
    alsoTheirs: "",
    read: {
      forwarded: "",
      heard: "",
      inRead: (token) => digestHolds(digest, token),
      unseen: false,
    },
    inAddressRead: () => false,
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: () => false,
    hostHeardOf: () => false,
    now: Date.parse("2026-11-11T09:00:00+05:30"),
    zone: undefined,
  };
}

const slotsOf = (tool: "automations-create" | "automations-update") =>
  tools[tool].slots;

describe("a recipe figure's line, after their file was read", () => {
  it("asks nothing about the total they named, in either tool", () => {
    const evidence = readTheirFile(
      "every monday at 9 run my payouts check and tell me if the total is over $1000"
    );
    for (const tool of ["automations-create", "automations-update"] as const) {
      const values = slotValuesOf(slotsOf(tool), {
        label: "Payouts check",
        recipe: "payouts check",
        figure: "total",
        condition: "above",
        value: 1000,
      });
      expect(values.some((value) => value.slot === "amount")).toBe(false);
      expect(judgeCall({ values, evidence })).toEqual([]);
    }
  });

  it("still asks about a fare's ceiling they never said, shown as money", () => {
    const values = slotValuesOf(slotsOf("automations-create"), {
      label: "Goa fares",
      belowMinor: 4_500_000,
      currency: "INR",
    });
    const holds = judgeCall({
      values,
      evidence: readTheirFile("watch fares to goa for me"),
    });
    expect(holds.map(({ slot }) => slot)).toEqual(["amount"]);
    expect(holds[0]?.shown).toContain("45,000");
  });
});
