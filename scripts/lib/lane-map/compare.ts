/**
 * Holding the static map to what a run measured (AFG44). For a lane with a measured entry, over what
 * the measured records can see (every tool, since each turn logs its tools; a channel or a schedule
 * only once some measured entry has shown the records name it, since a route-only channel such as
 * `messaging-ops`, or a schedule a lane fires by its route, never appears in a turn's log): a
 * surface the static map names and the run never touched is
 * `staticOnly`, and one the run touched that the static map misses is `measuredOnly`. Either fails
 * the check unless `differences.json` names it with why (a tool a scenario checks is never called,
 * say), so the map cannot drift quietly in either direction.
 */
import { z } from "zod";
import { kindOf } from "./types.ts";
import type { LaneEntry, SurfaceKind } from "./types.ts";

export const differencesSchema = z.array(
  z.strictObject({
    lane: z.string(),
    surface: z.string(),
    side: z.enum(["staticOnly", "measuredOnly"]),
    why: z.string().min(10),
  })
);
export type Difference = z.infer<typeof differencesSchema>[number];

export interface LaneDiff {
  lane: string;
  staticOnly: string[];
  measuredOnly: string[];
  explained: Difference[];
}

export function compareLanes(
  map: readonly LaneEntry[],
  kinds: readonly SurfaceKind[],
  explained: readonly Difference[] = []
): LaneDiff[] {
  const diffs: LaneDiff[] = [];
  // A measured entry with no surfaces carries a run time alone (AFG49): it says nothing ran.
  const measuredEntries = map.filter(
    (entry) => entry.source === "measured" && entry.surfaces.length > 0
  );
  const shown = new Set(measuredEntries.flatMap((entry) => entry.surfaces));
  const observable = (surface: string) => {
    const kind = kindOf(surface);
    if (!kinds.includes(kind)) return false;
    return kind === "tool" || shown.has(surface);
  };
  for (const measured of measuredEntries) {
    const built = map.find(
      (entry) => entry.lane === measured.lane && entry.source === "static"
    );
    const seen = (surfaces: readonly string[]) =>
      new Set(surfaces.filter(observable));
    const ran = seen(measured.surfaces);
    const said = seen(built?.surfaces ?? []);
    const known = explained.filter((row) => row.lane === measured.lane);
    const isExplained = (surface: string, side: Difference["side"]) =>
      known.some((row) => row.surface === surface && row.side === side);
    diffs.push({
      lane: measured.lane,
      staticOnly: [...said]
        .filter((s) => !ran.has(s) && !isExplained(s, "staticOnly"))
        .toSorted(),
      measuredOnly: [...ran]
        .filter((s) => !said.has(s) && !isExplained(s, "measuredOnly"))
        .toSorted(),
      explained: known,
    });
  }
  return diffs;
}
