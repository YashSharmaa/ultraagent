/**
 * The lane map's shapes (AFG40). The selector (`scripts/affected.ts`) reads `scripts/lane-map.json`
 * as `LaneEntry[]`, one entry per lane and source: what a lane's script says it exercises
 * (`static`, read by AST from the lane and its own harness), and what a whole-system run's own
 * records say it really did (`measured`). A surface id names one thing a change can reach:
 * `tool:<name>`, `route:<path pattern>`, `page:<site path>`, `channel:<id>`, `schedule:<id>`,
 * `job:<id>`, `ctl:<command>`, `deploy`, or `unknown:<why>` where a lane drives a free scenario
 * whose surfaces its script cannot say, which makes that lane picked whenever a change is not
 * clearly elsewhere (fail closed).
 */
import { z } from "zod";

const surfaceKinds = [
  "tool",
  "route",
  "page",
  "channel",
  "schedule",
  "job",
  "ctl",
  "deploy",
  "unknown",
] as const;
export type SurfaceKind = (typeof surfaceKinds)[number];

const surfaceSchema = z
  .string()
  .regex(
    /^(deploy|(tool|route|page|channel|schedule|job|ctl|unknown):\S.*)$/u,
    "a surface id is <kind>:<name>, or deploy"
  );

const laneEntrySchema = z.strictObject({
  lane: z.string().regex(/^[a-z][a-z-]*$/u),
  surfaces: z.array(surfaceSchema),
  source: z.enum(["static", "measured"]),
  at: z.string().min(1),
  /**
   * On a measured entry, the lane's wall time in that run, in seconds, as the gate timed it (AFG49).
   * A measured entry with no surfaces carries this time alone: its records held no turn and no span.
   */
  seconds: z.number().positive().optional(),
});
export type LaneEntry = z.infer<typeof laneEntrySchema>;

export const laneMapSchema = z.array(laneEntrySchema);

export function kindOf(surface: string): SurfaceKind {
  if (surface === "deploy") return "deploy";
  const kind = surface.slice(0, surface.indexOf(":"));
  return surfaceKinds.find((known) => known === kind) ?? "unknown";
}

/** Where one surface was read in a lane's harness: a file and line, and the text that named it. */
export interface Evidence {
  surface: string;
  file: string;
  line: number;
  text: string;
}

/** What the static read of one lane holds beyond its surfaces, for the selector's reasons. */
export interface LaneRead {
  lane: string;
  surfaces: string[];
  evidence: Evidence[];
  /** The lane's own harness: its script and every file of `scripts/` or `tests/helpers/` it reaches. */
  files: string[];
  /** Product declarations the harness imports by name (a constant it checks against, say). */
  productImports: { file: string; names: string[] }[];
}
