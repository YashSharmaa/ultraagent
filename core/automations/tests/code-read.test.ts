/**
 * A recipe as an automation's read step (workspace round, HX-F; decision HX83), pure: judged in
 * code from the run's figures, never from anything it printed; a figure our own count held back
 * never holds a condition; a recipe runs only at a time on their days, in a window before it; and
 * its card says what it looks at and when it tells. Made-up figures.
 */
import { describe, expect, it } from "vitest";
import { checkSpec, judgeRun } from "@core/automations/condition";
import type { AutomationReading } from "@core/automations/condition";
import { automationCopySchema } from "@core/automations/copy";
import { automationSpecSchema } from "@core/automations/model";
import type {
  AutomationCondition,
  StandingSpec,
} from "@core/automations/model";
import type { z } from "zod";

type AutomationSpecInput = z.input<typeof automationSpecSchema>;
import {
  codeDeliveryAt,
  nextRunOf,
  nextScheduleAt,
} from "@core/automations/timing";
import { foundText, looksText, tellsText } from "@core/automations/words";
import { runWindow } from "@core/compute/run-window";

const copy = automationCopySchema.parse({});
const recipe = "6f1c9a52-7d3e-4b8a-9c11-2a4b6c8d0e1f";
const runId = "0b5a8f3e-2c4d-4e6f-8a1b-3c5d7e9f1a2b";

/** A spec as a tool would ask for it, checked by its schema. */
function check(spec: AutomationSpecInput) {
  return checkSpec({
    spec: automationSpecSchema.parse(spec),
    label: "Payouts",
    zone: "Asia/Kolkata",
    now: Date.parse("2026-11-10T10:00:00Z"),
  });
}

function standing(
  condition: AutomationCondition,
  figure?: string
): StandingSpec {
  const spec = automationSpecSchema.parse({
    kind: "standing",
    trigger: { kind: "schedule", days: [1], at: "09:00" },
    read: {
      kind: "code",
      recipe,
      name: "payouts",
      figure,
      figureLabel: figure === undefined ? undefined : "fees",
    },
    condition,
  });
  if (spec.kind !== "standing") throw new Error("Not standing.");
  return spec;
}

function ran(value: number | undefined, held = false): AutomationReading {
  return {
    kind: "code",
    run: {
      outcome: "done",
      runId,
      line: "payouts: net ₹48,210.50, fees 3.2%",
      value,
      held,
      made: 1,
    },
  };
}

describe("judging a recipe's run", () => {
  it("says every run's line with always, and what it made", () => {
    const verdict = judgeRun({
      spec: standing({ kind: "always" }),
      reading: ran(undefined),
      state: {},
    });
    expect(verdict).toMatchObject({
      outcome: "holds",
      found: { kind: "code", runId, made: 1 },
    });
  });

  it("compares the figure it names, over or under their line, in code", () => {
    const over = standing({ kind: "above", value: 3 }, "fee_share");
    expect(judgeRun({ spec: over, reading: ran(3.2), state: {} }).outcome).toBe(
      "holds"
    );
    expect(
      judgeRun({ spec: over, reading: ran(2.9), state: {} })
    ).toMatchObject({
      outcome: "quiet",
      quiet: { kind: "figure" },
      state: { lastFigure: 2.9 },
    });
    const under = standing({ kind: "below", value: 1000 }, "fee_share");
    expect(
      judgeRun({ spec: under, reading: ran(999.5), state: {} }).outcome
    ).toBe("holds");
  });

  it("only says a move against the last run's figure, never on the first", () => {
    const moved = standing({ kind: "moved", percent: 10 }, "fee_share");
    const first = judgeRun({ spec: moved, reading: ran(100), state: {} });
    expect(first).toMatchObject({
      outcome: "quiet",
      quiet: { kind: "first_look" },
    });
    expect(
      judgeRun({ spec: moved, reading: ran(105), state: { lastFigure: 100 } })
        .outcome
    ).toBe("quiet");
    expect(
      judgeRun({ spec: moved, reading: ran(111), state: { lastFigure: 100 } })
        .outcome
    ).toBe("holds");
  });

  it("never holds a condition on a figure our own count held back, or a run that failed", () => {
    const over = standing({ kind: "above", value: 3 }, "fee_share");
    expect(judgeRun({ spec: over, reading: ran(9, true), state: {} })).toEqual({
      outcome: "unreadable",
      reason: "code_figure_held",
    });
    expect(
      judgeRun({
        spec: over,
        reading: {
          kind: "code",
          run: { outcome: "failed", failure: "exit_nonzero" },
        },
        state: {},
      })
    ).toEqual({ outcome: "unreadable", reason: "code_exit_nonzero" });
  });
});

describe("setting one up", () => {
  it("runs a recipe only at a time on their days, and a comparison needs its figure", () => {
    const read = { kind: "code" as const, recipe, name: "payouts" };
    expect(
      check({
        kind: "standing",
        trigger: { kind: "schedule", days: [1], at: "09:00" },
        read,
      }).ok
    ).toBe(true);
    expect(
      check({
        kind: "standing",
        trigger: {
          kind: "place",
          place: {
            name: "work",
            latitude: 12.97,
            longitude: 77.59,
            radiusM: 150,
          },
          on: "leave",
        },
        read,
      })
    ).toEqual({ ok: false, why: "code_trigger" });
    expect(
      check({
        kind: "standing",
        trigger: { kind: "schedule", days: [1], at: "09:00" },
        read,
        condition: { kind: "above", value: 3 },
      })
    ).toEqual({ ok: false, why: "condition_for_read" });
    expect(
      check({
        kind: "standing",
        trigger: { kind: "schedule", days: [1], at: "09:00" },
        read,
        condition: { kind: "under", minor: 600_000 },
      })
    ).toEqual({ ok: false, why: "condition_for_read" });
  });

  it("starts in a window before Monday 9:00, and finds its moment back from its start", () => {
    const spec = standing({ kind: "always" });
    const now = Date.parse("2026-11-10T10:00:00Z");
    const trigger = { kind: "schedule" as const, days: [1], at: "09:00" };
    const monday = nextScheduleAt({ trigger, zone: "Asia/Kolkata", now });
    expect(new Date(monday).toISOString()).toBe("2026-11-16T03:30:00.000Z");
    const start = nextRunOf({
      spec,
      state: {},
      zone: "Asia/Kolkata",
      now,
      expiresAt: monday + 1e10,
    });
    expect(monday - start).toBeGreaterThanOrEqual(runWindow.marginMs);
    expect(monday - start).toBeLessThanOrEqual(runWindow.windowMs);
    expect(
      codeDeliveryAt({ trigger, zone: "Asia/Kolkata", startedAt: start - 1 })
    ).toBe(monday);
    // Inside its window already (a run that failed there): the next Monday, never this one again.
    const after = nextRunOf({
      spec,
      state: {},
      zone: "Asia/Kolkata",
      now: start + 1000,
      expiresAt: monday + 1e10,
    });
    expect(after).toBeGreaterThan(monday);
  });

  it("says on its card what it looks at and when it tells, and its line when it holds", () => {
    const spec = standing({ kind: "above", value: 3 }, "fee_share");
    expect(looksText(spec.read, copy)).toBe(
      "your recipe “payouts”, run offline"
    );
    expect(tellsText(spec, copy)).toBe("if fees is over 3");
    expect(
      foundText({
        label: "Payouts, Mondays",
        spec,
        found: {
          kind: "code",
          runId,
          line: "payouts: net ₹48,210.50, fees 3.2%",
          made: 1,
        },
        copy,
        offers: false,
      })
    ).toBe("Payouts, Mondays: payouts: net ₹48,210.50, fees 3.2%");
  });
});
