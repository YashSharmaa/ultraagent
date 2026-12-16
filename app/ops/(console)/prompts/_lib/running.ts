import { promptSeeds } from "@config/prompts/seeds";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import { buildSnapshot } from "@core/control-plane/registry/snapshot";
import { db } from "@db";
import { readRegistryRows } from "@db/services/registry-read";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

/**
 * The prompt registry as it stands right now, for a console page: the seeds, then the rows, then
 * the env's kills, read for each request, as `readRunningPlane` reads the plane. A row the rules
 * refuse is shown as refused, and the seed as what serves. An unreadable `CONTROL_PLANE_OVERRIDES`
 * reads as a kill of every artifact, as the composition's source applies it (`registryKillsOf`,
 * decision PRG24).
 */
export async function readRunningRegistry() {
  return buildSnapshot({
    seeds: promptSeeds,
    rows: await readRegistryRows(db),
    kills: registryKillsOf(readEnvironmentVariable("CONTROL_PLANE_OVERRIDES")),
  });
}

/** Under this many calls, two versions are too few to compare (TP-SMALL-CELLS). */
export const fewestToCompare = 30;
