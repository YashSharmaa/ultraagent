/**
 * The remaining main payment providers and rails per market (round 2b, builder PZ, decisions PY2-1
 * to PY2-12), each an adapter behind PY's `MandatePaymentsPort` in
 * `adapters/mandate-payments/<vendor>/`, each defined with `defineAdapter` as PY's are. This file is
 * what a definition does not carry: the rails each provider takes, the countries it serves, its live
 * switch, and what the founders must do to switch it on, for the market matrix and the doctor.
 *
 * Every adapter here runs in its provider's documented test mode, or against a fake of its
 * documented API, until its live switch is on, and every live switch ships off.
 */

/** A way money moves under a mandate, as a person would name it. */
const mandateRailKinds = [
  "card",
  "apple_pay",
  "google_pay",
  "upi_autopay",
  "upi_reserve_pay",
  "payto",
] as const;
export type MandateRailKind = (typeof mandateRailKinds)[number];

/**
 * What a provider's definition does not say and the matrix and doctor need: where it serves,
 * which rails it carries, its live switch, what live needs beyond test, and the founders' line.
 */
export interface MandateRail {
  /** The provider id its port and tokens carry. */
  readonly id: string;
  /** Its adapter definition's id. */
  readonly adapterId: string;
  /** ISO 3166 alpha-2, the countries the provider serves for this rail, by its own terms. */
  readonly countries: readonly string[];
  readonly rails: readonly MandateRailKind[];
  /** The variable that, set to `on`, takes it off test hosts and test keys. Ships unset. */
  readonly liveSwitch: string;
  /** Needed only once the live switch is on. */
  readonly liveEnv: readonly string[];
  /** What the founders do to switch it on: an account, a key, a partner agreement. */
  readonly founders: string;
}

interface RailReadiness {
  readonly id: string;
  readonly live: boolean;
  readonly ready: boolean;
  /** Variable names only, never a value. */
  readonly missing: readonly string[];
  readonly founders: string;
}

/** What the doctor says for one provider: the variables still missing, by name, and what to do. */
export function railReadiness(
  rail: MandateRail,
  env: Readonly<Record<string, string | undefined>>,
  missingEnv: readonly string[]
): RailReadiness {
  const live = env[rail.liveSwitch] === "on";
  const liveMissing = live
    ? rail.liveEnv.filter((name) => !env[name]?.trim())
    : [];
  const missing = [...missingEnv, ...liveMissing];
  return {
    id: rail.id,
    live,
    ready: missing.length === 0,
    missing,
    founders: rail.founders,
  };
}

/** The providers that can carry a rail in a country, in the order given. */
export function providersFor(
  rails: readonly MandateRail[],
  country: string,
  kind: MandateRailKind
) {
  return rails
    .filter(
      (rail) => rail.countries.includes(country) && rail.rails.includes(kind)
    )
    .map((rail) => rail.id);
}
