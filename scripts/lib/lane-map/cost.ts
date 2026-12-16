/**
 * The cost side (AFG46): each lane's usual run time from our own records (`cost.json`), so a plan can
 * print the time it saves against running every lane. A lane with no record is unmeasured and is
 * named as such; nothing is guessed for it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { LaneEntry } from "./types.ts";

const costSchema = z.strictObject({
  about: z.string(),
  lanes: z.array(
    z.strictObject({
      lane: z.string(),
      minutes: z.number().positive(),
      basis: z.enum(["wall", "scratch-age", "record", "scenario-sum"]),
      source: z.string().min(10),
    })
  ),
  notes: z.array(z.string()),
});
export type Cost = z.infer<typeof costSchema>;

export function readCost(root: string): Cost {
  return costSchema.parse(
    JSON.parse(
      readFileSync(join(root, "scripts/lib/lane-map/cost.json"), "utf8")
    )
  );
}

/**
 * The run times a whole-system or targeted gate measured (AFG49), over the recorded ones: a lane's
 * measured entry with `seconds` is its newest wall time, so it stands in for an older record.
 */
export function withMeasuredTimes(cost: Cost, map: readonly LaneEntry[]): Cost {
  const measured = map.filter(
    (entry) => entry.source === "measured" && entry.seconds !== undefined
  );
  const lanes = cost.lanes.filter(
    (row) => !measured.some((entry) => entry.lane === row.lane)
  );
  for (const entry of measured) {
    lanes.push({
      lane: entry.lane,
      minutes: (entry.seconds ?? 0) / 60,
      basis: "wall",
      source: `the gate's own timing of this lane, in scripts/lane-map.json's measured entry of ${entry.at}`,
    });
  }
  return { ...cost, lanes };
}

export interface Saving {
  wholeMinutes: number;
  planMinutes: number;
  savedMinutes: number;
  /** Lanes with no record, in the whole run and in the plan. */
  unmeasuredWhole: string[];
  unmeasuredPlan: string[];
}

/** What a plan saves in lane-minutes, over the measured lanes alone. */
export function savingOf(
  cost: Cost,
  all: readonly string[],
  picked: readonly string[]
): Saving {
  const minutes = new Map(cost.lanes.map((row) => [row.lane, row.minutes]));
  const sum = (lanes: readonly string[]) =>
    lanes.reduce((total, lane) => total + (minutes.get(lane) ?? 0), 0);
  const unmeasured = (lanes: readonly string[]) =>
    lanes.filter((lane) => !minutes.has(lane));
  const whole = sum(all);
  const plan = sum(picked);
  return {
    wholeMinutes: whole,
    planMinutes: plan,
    savedMinutes: whole - plan,
    unmeasuredWhole: unmeasured(all),
    unmeasuredPlan: unmeasured(picked),
  };
}

/** One line a plan prints. */
export function savingLine(saving: Saving) {
  const left =
    saving.unmeasuredWhole.length === 0
      ? ""
      : `; ${String(saving.unmeasuredWhole.length - saving.unmeasuredPlan.length)} lanes not run have no time on record`;
  return `lanes on record: ${saving.planMinutes.toFixed(0)} of ${saving.wholeMinutes.toFixed(0)} lane-minutes, about ${saving.savedMinutes.toFixed(0)} saved${left}`;
}
