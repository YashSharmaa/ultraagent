/**
 * What `pnpm ctl doctor --production` checks for telemetry, cost and counts (observability plan
 * 3.3.3, 3.8, 3.10, 3.12 and 3.14):
 *
 * - **Nothing exports.** Eve's bundled exporter reads the standard endpoint and header variables,
 *   so any of them set stops the deployment, and both vendors' own telemetry must be off (A7).
 * - **The cell says where it is.** Its `atRest` is compared with the droplet's own region from the
 *   metadata service, where there is one: `/trust` must not name the wrong country (C1, J11).
 *   Where there is none, the host's place is not established and that is named; above `internal`
 *   it needs an attestation of the host's place. Each backup target declares its country (RBB3,
 *   RBB4).
 * - **Prices are dated.** A table read more than its review window ago, or past a figure's own end,
 *   is said (AL15).
 * - **A beta market counts its testers.** One with `usageCounts` off would lose its first cohort
 *   for good (F4), which is a beta-gate item.
 * - **What is paging** is said, so nobody starts a deployment over a page they have not read.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { priceBooks } from "@compose/prices";
import { costs } from "@config/costs";
import { priceReviewDaysLeft } from "@core/control-plane/costs";
import { attestationExpiresAt, ownEntry } from "@core/control-plane/decide";
import { geoAllowed } from "@core/control-plane/geo";
import type { AllowableGeo, ControlPlane } from "@core/control-plane/types";
import { firingAlerts } from "@db/services/alerts";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import type { PreflightItem } from "./preflight";

/** What the bundled exporter reads (plan 3.12). Each set in production would open a way out. */
export const exportVariables = [
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_EXPORTER_OTLP_METRICS_HEADERS",
  "OTEL_EXPORTER_OTLP_LOGS_HEADERS",
  "VERCEL_OTEL_ENDPOINTS",
] as const;

/** Each must be `1`: the framework's and Next's own telemetry, off (compose.yaml). */
const mustBeOff = [
  "EVE_TELEMETRY_DISABLED",
  "NEXT_TELEMETRY_DISABLED",
] as const;

/** DigitalOcean's region codes, by the country each sits in. */
const regionCountries = {
  nyc1: "US",
  nyc2: "US",
  nyc3: "US",
  sfo2: "US",
  sfo3: "US",
  atl1: "US",
  tor1: "CA",
  lon1: "GB",
  ams3: "NL",
  fra1: "DE",
  sgp1: "SG",
  blr1: "IN",
  syd1: "AU",
} as const satisfies Readonly<Record<string, string>>;

function countryOfRegion(
  table: Readonly<Record<string, string>>,
  region: string
) {
  return Object.hasOwn(table, region) ? table[region] : undefined;
}

export function exportItems(
  readEnv: (name: string) => string | undefined
): readonly PreflightItem[] {
  return [
    ...exportVariables
      .filter((name) => (readEnv(name)?.trim() ?? "") !== "")
      .map((name) => ({
        kind: "host" as const,
        stops: true,
        detail: `${name} is set, and the framework's bundled exporter would send traces there. Nothing is exported in v1 (observability plan 3.12): unset it.`,
      })),
    ...mustBeOff
      .filter((name) => readEnv(name)?.trim() !== "1")
      .map((name) => ({
        kind: "host" as const,
        stops: true,
        detail: `${name} must be 1, so the vendor's own telemetry stays off.`,
      })),
  ];
}

/**
 * The operator API reads as its own two login roles (OV21). With the console on, a production web
 * server missing either answers the API with 503, so the doctor names it; it stops nothing, since
 * the console's own pages still run.
 */
export function operatorApiItems(
  readEnv: (name: string) => string | undefined
): readonly PreflightItem[] {
  if ((readEnv("OPS_ACCESS_TOKEN")?.trim() ?? "") === "") return [];
  return (["OPS_DATABASE_URL", "OPS_PERSON_DATABASE_URL"] as const)
    .filter((name) => (readEnv(name)?.trim() ?? "") === "")
    .map((name) => ({
      kind: "host" as const,
      stops: false,
      detail: `${name} is not set, so the operator API answers 503. Set it to the role the migration made, with the password set on this host (docs/deployment.md).`,
    }));
}

export function priceItems(now: number): readonly PreflightItem[] {
  return Object.entries(priceBooks)
    .map(([adapter, book]) => ({
      adapter,
      left: priceReviewDaysLeft(book, costs.priceReviewDays, now),
    }))
    .filter(({ left }) => left <= 0)
    .map(({ adapter, left }) => ({
      kind: "doctor" as const,
      stops: false,
      detail: `${adapter}'s price table wants reading again (${String(-left)} days past its review or a figure's end). Its calls are priced from a stale table until it is (AL15).`,
    }));
}

export function usageCountItems(plane: ControlPlane): readonly PreflightItem[] {
  return Object.entries(plane.markets)
    .filter(
      ([, market]) =>
        market.status === "beta" && market.features.usageCounts !== true
    )
    .map(([id]) => ({
      kind: "market" as const,
      stops: false,
      market: id,
      detail:
        "usageCounts is off, so this market's first cohort would go uncounted, and a cohort not counted from its first day cannot be counted later (beta gate, F4).",
    }));
}

/** The attestation a person records for a host no metadata service can place (RBB4). */
export const hostPlaceAttestation = "host-place";

/**
 * A place one server's disks can be in: a country, or a geography that is one country. A bloc is
 * never a place a single host is.
 */
function singlePlace(geo: AllowableGeo | undefined) {
  return geo !== undefined && /^(?:US|AU|country:[A-Z]{2})$/u.test(geo)
    ? geo
    : undefined;
}

/** The markets that serve people above `internal`, by id. devOnly ones serve nobody real. */
function marketsAboveInternal(plane: ControlPlane) {
  return Object.entries(plane.markets)
    .filter(
      ([, market]) =>
        !market.devOnly &&
        (market.status === "beta" || market.status === "live")
    )
    .map(([id]) => id);
}

/** Why the host-place attestation does not establish this host as where the cell says, if it does not. */
function hostPlaceGap(plane: ControlPlane, now: number) {
  const attested = ownEntry(plane.attestations, hostPlaceAttestation);
  const { atRest } = plane.cell;
  if (!attested)
    return "no metadata service placed it, and nobody has attested where it is";
  if (Date.parse(attested.at) > now) {
    return `its attestation is dated ${attested.at}, in the future`;
  }
  if (now > attestationExpiresAt(attested.at)) {
    return `its attestation of ${attested.at} is older than 90 days`;
  }
  if (attested.value !== atRest) {
    return `${attested.by} attested on ${attested.at} that it is in ${attested.value}`;
  }
  return undefined;
}

/**
 * Where this host is, against where the cell says its data rests, and where each backup target
 * is (RBB3, RBB4). On a droplet the metadata service names the region, and a mismatch stops the
 * deployment at every status, as before. Off a droplet (a developer's own machine, a VPS on any
 * other provider) nothing here can establish the host's place, and that is said plainly: the
 * cell's claim is named beside the fact that this host is not placed. That finding never stops a
 * deployment whose markets stand at `internal` or below, so a bot at `internal` runs exactly as
 * it did; once a market serves people above `internal`, it stops unless the host's place carries
 * a dated attestation (`attestations["host-place"]`, its value the cell's own `atRest`, lapsing
 * after 90 days like every attestation). What the cell says is never changed here.
 *
 * A backup target is a place our data rests too, so each must declare its country (a country, or
 * a geography that is one), and every market that serves anyone must allow it at rest. Either
 * missing stops the deployment, at every status, as the cell's own place does.
 */
export async function regionItems(input: {
  readonly plane: ControlPlane;
  readonly fetch: typeof fetch;
  readonly now?: number | undefined;
  /** The cell's backup targets, as its line declares them (`cell.backups`). */
  readonly backups?: readonly BackupTarget[] | undefined;
}): Promise<readonly PreflightItem[]> {
  const { plane } = input;
  const now = input.now ?? Date.now();
  return [
    ...(await hostPlaceItems(plane, input.fetch, now)),
    ...backupPlaceItems(plane, input.backups ?? []),
  ];
}

/** A place the cell's backups are copied to, by its id, and the country it declares. */
type BackupTarget = NonNullable<ControlPlane["cell"]["backups"]>[number];

async function hostPlaceItems(
  plane: ControlPlane,
  fetchImpl: typeof fetch,
  now: number
): Promise<readonly PreflightItem[]> {
  let region: string | undefined;
  try {
    const response = await fetchImpl(
      "http://169.254.169.254/metadata/v1/region",
      { signal: AbortSignal.timeout(1500) }
    );
    // A region code alone: anything else is no region, and is never quoted (RLG15).
    if (response.ok) {
      const said = (await response.text()).trim().toLowerCase();
      region = /^[a-z0-9-]{1,32}$/u.test(said) ? said : "(no region code)";
    }
  } catch {
    region = undefined;
  }
  // A cell names a country as `AU` or `US` where that is its own geography, else `country:IN`.
  const { atRest } = plane.cell;
  const country =
    region === undefined ? undefined : countryOfRegion(regionCountries, region);
  if (country !== undefined) {
    if (atRest === country || atRest === `country:${country}`) return [];
    return [
      {
        kind: "host",
        stops: true,
        detail: `The cell says its data rests in ${atRest}, and this droplet is in ${region ?? ""} (${country}). Set the cell to the droplet's country before anything is served (observability C1, J11).`,
      },
    ];
  }
  // No metadata service placed this host: another provider, or a machine of our own.
  const gap = hostPlaceGap(plane, now);
  if (gap === undefined) return [];
  const aboveMarkets = marketsAboveInternal(plane);
  const above = aboveMarkets.length > 0;
  const answered =
    region === undefined
      ? ""
      : ` (a metadata service answered "${region}", which is no region we know)`;
  // The founders' run states its own host (PT3): named here as the record names it, words alone.
  const ownHost =
    plane.host.kind === "own_machine"
      ? ` This run states its own host (\`host\`): a founder's own computer, in ${plane.host.country}, which the public record says in place of the cell's place.`
      : "";
  const named = aboveMarkets.join(", ");
  const detail = `This cell says its data rests in ${atRest}; this host's place is not established: ${gap}${answered}.${ownHost} ${
    above
      ? `${aboveMarkets.length === 1 ? `Market ${named} serves` : `Markets ${named} serve`} people above internal here, so record where this host's disks are as attestations["${hostPlaceAttestation}"], its value "${atRest}", or move the data or the cell's claim, before anything is served (RBB4).`
      : `Every market here stands at internal or below, so this stops nothing; it is said so the claim and the host are put right before anyone else is served (RBB4).`
  }`;
  if (!above) {
    return [{ kind: "host", stops: false, decision: "RBB4", detail }];
  }
  // Where it stops, it names the markets that make it stop, and what clears it (RLG2).
  return [
    {
      kind: "host",
      stops: true,
      market: named,
      decision: "RBB4",
      detail,
      remedy: `record where this host's disks are: attestations.${hostPlaceAttestation} with the value "${atRest}", by a reviewed change, or move ${aboveMarkets.length === 1 ? `market ${named}` : `markets ${named}`} back to internal (\`pnpm ctl set markets.<id>.status internal --reason "..."\`).`,
    },
  ];
}

export function backupPlaceItems(
  plane: ControlPlane,
  backups: readonly BackupTarget[]
): readonly PreflightItem[] {
  const serving = Object.entries(plane.markets).filter(
    ([, market]) =>
      !market.devOnly &&
      (market.status === "internal" ||
        market.status === "beta" ||
        market.status === "live")
  );
  return backups.flatMap((target): readonly PreflightItem[] => {
    const { atRest } = target;
    const place = singlePlace(atRest);
    if (place === undefined) {
      return [
        {
          kind: "host",
          stops: true,
          detail: `Backup target "${target.id}" declares no country${atRest === undefined ? "" : ` it can be in ("${atRest}" is not one country)`}. A backup target is a place our data rests: declare the country its disks are in, as whoever runs it states, before anything is copied there (RBB3).`,
        },
      ];
    }
    return serving
      .filter(
        ([, market]) => !geoAllowed(place, market.dataPolicy.allowAtRestIn)
      )
      .map(([id, market]) => ({
        kind: "host" as const,
        stops: true,
        market: id,
        decision: "RBB3",
        // The market by name, its status, and what clears it, in words a release log can be read by
        // (RLG2): that of 7 December 2026 said "this market" and named no remedy.
        detail: `Backup target "${target.id}" keeps copies in ${place}, which market ${id} (at ${market.status}) does not allow at rest: its markets.${id}.dataPolicy.allowAtRestIn does not name ${place}. Its data policy must allow that place, by a reviewed change, before anything is copied there (RBB3).`,
        remedy: `this server's settings do not let market ${id} keep data in ${place}: add ${place} to markets.${id}.dataPolicy.allowAtRestIn by a reviewed change (on a host set up with deploy/au-host, \`host.sh derive\` writes it into the server's settings once deploy/au-host/derive.ts names ${id}), or move market ${id} back to waitlist with \`pnpm ctl set markets.${id}.status waitlist --reason "..."\`.`,
      }));
  });
}

export async function pagingItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined
): Promise<readonly PreflightItem[]> {
  if (!database) return [];
  const firing = await firingAlerts(database).catch(() => []);
  return firing
    .filter((alert) => alert.firing === "page")
    .map((alert) => ({
      kind: "doctor" as const,
      stops: false,
      detail: `${alert.rule} is paging for ${alert.scope}. pnpm ctl alerts says more.`,
    }));
}
