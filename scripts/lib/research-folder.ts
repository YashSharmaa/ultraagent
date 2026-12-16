/**
 * Where a lane's own fixture folders are kept: files that are not in git (photos, made-up
 * documents), under one folder that `LANE_FIXTURES_DIR` names, each in `<that folder>/<name>`.
 * There is no default: with the variable unset, nothing is found, and `looked` says what to set,
 * so a run can say plainly where it looked (RC1, PQ1).
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { processEnvironment } from "../../shared/environment/process.ts";

/** The variable that names the folder holding every lane's fixture folders. */
export const laneFixturesVariable = "LANE_FIXTURES_DIR";

export function researchFolderAbove(
  repositoryRoot: string,
  name: string,
  marker: string,
  environment: Readonly<
    Record<string, string | undefined>
  > = processEnvironment()
) {
  const base = environment[laneFixturesVariable];
  if (base === undefined || base === "") {
    return {
      folder: undefined,
      looked: [
        `nowhere: set ${laneFixturesVariable} to a folder that holds ${join(name, marker)}`,
      ],
    };
  }
  const folder = resolve(repositoryRoot, base, name);
  if (existsSync(join(folder, marker))) return { folder, looked: [folder] };
  return { folder: undefined, looked: [folder] };
}
