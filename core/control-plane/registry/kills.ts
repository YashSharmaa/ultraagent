/**
 * The env's emergency kill for the registry (design 4): `CONTROL_PLANE_OVERRIDES` may hold
 * `"registry.<id>": "seed"`, or `"registry.*": "seed"` for every artifact. It forces the seed
 * whatever the database says, and is read after the rows, like every other kill (AGENTS.md:178).
 * The control plane's own env layer leaves these keys to the registry (`parseEnvOverrides`).
 */
import { artifactIdPattern } from "./types";

/** The env keys the registry reads, which the control plane's own layer passes over. */
export const registryKillPrefix = "registry.";

export interface RegistryKills {
  readonly all: boolean;
  readonly ids: ReadonlySet<string>;
  /** Entries written wrong, for the doctor. A kill of a real id holds whatever its value. */
  readonly issues: readonly string[];
  /**
   * The value was not a JSON object at all. A kill nobody could read holds, so `all` is set too,
   * here and so for every reader (the composition, `/ops`, `pnpm ctl prompt`; decision PRG24), and
   * a process that has never read the rows refuses to serve (`compose/registry-source.ts`).
   */
  readonly unreadable: boolean;
}

/** Why every artifact is at its seed, for the doctor, `/ops` and the source's issues. */
const unreadableIssue =
  "CONTROL_PLANE_OVERRIDES is not a JSON object, so every artifact is held at its seed.";

export function registryKillsOf(raw: string | undefined): RegistryKills {
  const none = {
    all: false,
    ids: new Set<string>(),
    issues: [],
    unreadable: false,
  };
  const unreadable = {
    ...none,
    all: true,
    issues: [unreadableIssue],
    unreadable: true,
  };
  if (raw === undefined || raw.trim() === "") return none;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return unreadable;
  }
  if (!(parsed instanceof Object) || Array.isArray(parsed)) {
    return unreadable;
  }
  const ids = new Set<string>();
  const issues: string[] = [];
  let all = false;
  for (const [key, value] of Object.entries(parsed)) {
    if (!key.startsWith(registryKillPrefix)) continue;
    const id = key.slice(registryKillPrefix.length);
    // A kill only ever forces the deployed seed, so one written with another value still holds:
    // it is reported, and fails closed.
    if (value !== "seed") issues.push(`${key}: the only value is "seed".`);
    if (id === "*") {
      all = true;
    } else if (artifactIdPattern.test(id)) {
      ids.add(id);
    } else {
      issues.push(`${key}: "${id}" is not an artifact id.`);
    }
  }
  return { all, ids, issues, unreadable: false };
}

export function killedByEnv(kills: RegistryKills, id: string) {
  return kills.all || kills.ids.has(id);
}
