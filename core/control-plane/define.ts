import { controlLibrarySchema, ladderRegime } from "../compliance/regime";
import type {
  ComplianceControl,
  CountryRow,
  Regime,
} from "../compliance/regime";
import { controlPlaneSchema } from "./types";
import type { ControlPlane, ControlPlaneInput, JsonValue } from "./types";

export { countryRowSchema, regimeSchema } from "../compliance/regime";

export class ControlPlaneInvalidError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid control plane:\n  ${issues.join("\n  ")}`);
    this.name = "ControlPlaneInvalidError";
    this.issues = issues;
  }
}

function deepFreeze<T>(value: T): T {
  if (value instanceof Object) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Validate a candidate plane as a whole. Issues name the path, never a secret. */
export function validateControlPlane(candidate: JsonValue | ControlPlaneInput) {
  const parsed = controlPlaneSchema.safeParse(candidate);
  if (parsed.success) {
    // Frozen, so the deep-readonly type is also true at runtime.
    const plane: ControlPlane = deepFreeze(parsed.data);
    return { ok: true as const, plane };
  }
  return {
    ok: false as const,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`
    ),
  };
}

/** Parse and freeze the control plane. Throws at boot on anything invalid. */
export function defineControlPlane(input: ControlPlaneInput): ControlPlane {
  const result = validateControlPlane(input);
  if (!result.ok) throw new ControlPlaneInvalidError(result.issues);
  return result.plane;
}

/**
 * Parse the regimes and their controls. Throws at boot on anything invalid, or on an
 * obligation that names a control the library does not have, because a claim of being met
 * by something that does not exist is worse than saying it is unmet.
 */
export function defineRegimes(
  regimes: readonly Regime[],
  library: Readonly<Record<string, ComplianceControl>>
) {
  const controls = controlLibrarySchema.parse(library);
  const issues = regimes.flatMap((regime) =>
    regime.obligations.flatMap((obligation) => {
      const { met } = obligation;
      const named =
        met.how === "automated"
          ? met.control
          : met.how === "counsel" || met.how === "unmet"
            ? met.supportedBy
            : undefined;
      return named !== undefined && !Object.hasOwn(controls, named)
        ? [`${regime.id}/${obligation.id} names unknown control "${named}".`]
        : [];
    })
  );
  const ids = regimes.map((regime) => regime.id);
  const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
  for (const id of repeated) issues.push(`Regime "${id}" is listed twice.`);
  if (issues.length > 0) throw new ControlPlaneInvalidError(issues);
  return {
    regimes,
    controls,
    /** Only what can block a market, for the plane. Its prose stays out of every decision. */
    ladder: Object.fromEntries(
      regimes.map((regime) => [regime.id, ladderRegime(regime)])
    ),
  };
}

/** The table of every ISO country, once each regime it names is known to exist. */
export function defineCountries(
  rows: readonly CountryRow[],
  regimes: readonly Regime[]
) {
  const known = new Set(regimes.map((regime) => regime.id));
  const issues = rows.flatMap((row) =>
    row.regimes.flatMap((regime) =>
      known.has(regime) ? [] : [`${row.iso2} names unknown regime "${regime}".`]
    )
  );
  if (issues.length > 0) throw new ControlPlaneInvalidError(issues);
  return rows;
}
