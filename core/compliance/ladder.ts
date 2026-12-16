/**
 * The status ladder. What a market's status says is what someone set. What it can serve is
 * what its obligations allow today, so a date passing or a sign-off running out holds a
 * market down with no deploy and no restart. Pure, and every input arrives as an argument.
 *
 * An unmet blocking obligation already in force keeps a market out of `beta` and `live`.
 * One that starts within 30 days keeps it out of `live`. `local-law-unreviewed` never leaves
 * `waitlist`, and a past `reviewBy` falls back to it. `internal` is outside all of this:
 * it serves the operators a deployment lists, and nobody else.
 *
 * Readings for counsel, not legal advice. See docs/architecture.md sections 13 and 14.
 */
import { obligationKey, unreviewedRegimeId } from "./regime";
import type { LadderRegime } from "./regime";
import type { ControlPlane, MarketStatus } from "../control-plane/types";

type MarketConfig = ControlPlane["markets"][string];
type MarketHold = MarketConfig["holds"][number];

const dayMs = 24 * 60 * 60 * 1000;

/** How far ahead an obligation already keeps a market out of `live`. */
export const liveNoticeDays = 30;

/** A person's record that an obligation is met. It always expires. */
export interface Signoff {
  /** `regime/obligation` */
  readonly obligation: string;
  readonly by: string;
  readonly evidence: string;
  /** The last day it counts, in UTC. */
  readonly expiresOn: string;
}

export interface LadderWorld {
  readonly plane: Pick<ControlPlane, "markets" | "regimes">;
  /** Epoch ms. */
  readonly now: number;
  /** What the database holds. Left out, nothing has been signed. */
  readonly signoffs?: readonly Signoff[] | undefined;
}

type ObligationVia = "control" | "document" | "signoff";

export interface BlockingObligation {
  /** `regime/obligation` */
  readonly key: string;
  readonly how: LadderRegime["blocking"][number]["how"];
  readonly inForceFrom: string | null;
  /** The read of it has lapsed, so a control or a page has stopped counting. */
  readonly lapsed: boolean;
}

/** Everything standing between a market and being served. Nothing here is a verdict on law. */
export interface MarketBlockers {
  readonly reviewLapsed: string | undefined;
  readonly unreviewedLaw: boolean;
  readonly holds: readonly MarketHold[];
  readonly ageBlocked: boolean;
  /** Blocks `beta` and `live`. */
  readonly inForce: readonly BlockingObligation[];
  /** Blocks `live`. */
  readonly dueSoon: readonly BlockingObligation[];
  /** Blocks nothing yet. Shown so nobody is surprised. */
  readonly later: readonly BlockingObligation[];
  /** Met by a person or a control, with how. */
  readonly met: readonly (BlockingObligation & {
    readonly via: ObligationVia;
    readonly signoff?: Signoff | undefined;
  })[];
}

/** The day a moment falls on, in UTC. Dates in config compare as text from here on. */
export function dayOf(now: number) {
  return new Date(now).toISOString().slice(0, 10);
}

function ownMarket(plane: LadderWorld["plane"], marketId: string) {
  return Object.hasOwn(plane.markets, marketId)
    ? plane.markets[marketId]
    : undefined;
}

/** The sign-offs still in force, by obligation, with the one that lasts longest winning. */
export function signoffsInForce(
  signoffs: readonly Signoff[] | undefined,
  today: string
) {
  const inForce = new Map<string, Signoff>();
  for (const signoff of signoffs ?? []) {
    if (signoff.expiresOn < today) continue;
    const held = inForce.get(signoff.obligation);
    if (!held || held.expiresOn < signoff.expiresOn) {
      inForce.set(signoff.obligation, signoff);
    }
  }
  return inForce;
}

function viaFor(
  how: BlockingObligation["how"],
  lapsed: boolean,
  signedOff: boolean
): ObligationVia | undefined {
  if (signedOff) return "signoff";
  if (lapsed) return undefined;
  if (how === "automated") return "control";
  if (how === "document") return "document";
  return undefined;
}

/** What stands in a market's way today, whatever its status currently says. */
export function marketBlockers(
  world: LadderWorld,
  marketId: string
): MarketBlockers {
  const market = ownMarket(world.plane, marketId);
  const today = dayOf(world.now);
  const soon = dayOf(world.now + liveNoticeDays * dayMs);
  const signed = signoffsInForce(world.signoffs, today);
  const inForce: BlockingObligation[] = [];
  const dueSoon: BlockingObligation[] = [];
  const later: BlockingObligation[] = [];
  const met: (BlockingObligation & {
    readonly via: ObligationVia;
    readonly signoff?: Signoff | undefined;
  })[] = [];

  for (const regimeId of market?.regimes ?? []) {
    const regime = Object.hasOwn(world.plane.regimes, regimeId)
      ? world.plane.regimes[regimeId]
      : undefined;
    // A proposed text binds nobody yet. It stays visible through `pnpm ctl compliance`.
    if (!regime || regime.status === "proposed") continue;
    for (const obligation of regime.blocking) {
      const key = obligationKey(regimeId, obligation.id);
      const lapsed = obligation.reviewBy < today;
      const entry: BlockingObligation = {
        key,
        how: obligation.how,
        inForceFrom: obligation.inForceFrom,
        lapsed,
      };
      const signoff = signed.get(key);
      const via = viaFor(obligation.how, lapsed, signoff !== undefined);
      if (via) {
        met.push({ ...entry, via, signoff });
      } else if (
        obligation.inForceFrom === null ||
        obligation.inForceFrom <= today
      ) {
        inForce.push(entry);
      } else if (obligation.inForceFrom <= soon) {
        dueSoon.push(entry);
      } else {
        later.push(entry);
      }
    }
  }

  const reviewBy = market?.reviewBy;
  const age = market?.age;
  return {
    // No date to go by counts as lapsed. A dev-only market has no public to protect.
    reviewLapsed:
      market?.devOnly !== true && (!reviewBy || reviewBy < today)
        ? (reviewBy ?? "never reviewed")
        : undefined,
    unreviewedLaw: market?.regimes.includes(unreviewedRegimeId) ?? false,
    holds: market?.holds ?? [],
    ageBlocked:
      age?.unverifiedMode === "blocked" &&
      (age.effectiveFrom === undefined || age.effectiveFrom <= today),
    inForce,
    dueSoon,
    later,
    met,
  };
}

/** The most a market can be today, on what stands in its way. */
export function ceilingOf(
  blockers: MarketBlockers
): "waitlist" | "beta" | "live" {
  if (
    blockers.reviewLapsed !== undefined ||
    blockers.unreviewedLaw ||
    blockers.holds.length > 0 ||
    blockers.ageBlocked ||
    blockers.inForce.length > 0
  ) {
    return "waitlist";
  }
  return blockers.dueSoon.length > 0 ? "beta" : "live";
}

/** Why a market is held below `ceiling`, in a line an operator can act on. */
function blockerSummary(blockers: MarketBlockers) {
  const parts: string[] = [];
  if (blockers.reviewLapsed !== undefined) {
    parts.push(`its review lapsed (${blockers.reviewLapsed})`);
  }
  if (blockers.unreviewedLaw) {
    parts.push("nobody has reviewed its local law");
  }
  for (const hold of blockers.holds) parts.push(hold.reason);
  if (blockers.ageBlocked) parts.push("its age method is not live");
  if (blockers.inForce.length > 0) {
    const [first] = blockers.inForce;
    parts.push(
      `${String(blockers.inForce.length)} blocking obligation(s) in force and unmet, starting with ${first?.key ?? ""}`
    );
  }
  if (blockers.dueSoon.length > 0) {
    const [first] = blockers.dueSoon;
    parts.push(
      `${String(blockers.dueSoon.length)} starting within ${String(liveNoticeDays)} days, starting with ${first?.key ?? ""}`
    );
  }
  return parts.join("; ");
}

/** A kill on a country reaches what is inside it. Nothing else about it is inherited. */
const parentKills: ReadonlySet<MarketStatus> = new Set(["off", "hold", "deny"]);

export interface MarketStanding {
  /** What the gate goes by. */
  readonly status: MarketStatus;
  /** Why it is below what its config says, when it is. */
  readonly heldBecause?: string | undefined;
}

/**
 * What a market can do right now. `internal` and every closed status answer without looking
 * at an obligation, so this only costs anything for a market that serves the public.
 */
export function marketStanding(
  world: LadderWorld,
  marketId: string
): MarketStanding {
  const market = ownMarket(world.plane, marketId);
  if (!market) return { status: "off" };
  if (market.devOnly) return { status: market.status };
  const parentId = market.subdivision?.of;
  const parent = parentId ? ownMarket(world.plane, parentId) : undefined;
  if (parent && parentKills.has(parent.status)) {
    return {
      status: parent.status,
      heldBecause: `its country "${parentId ?? ""}" is ${parent.status}`,
    };
  }
  if (market.status !== "beta" && market.status !== "live") {
    return { status: market.status };
  }
  const blockers = marketBlockers(world, marketId);
  const ceiling = ceilingOf(blockers);
  if (ceiling === "live" || ceiling === market.status) {
    return { status: market.status };
  }
  return { status: ceiling, heldBecause: blockerSummary(blockers) };
}

/** Whether a person's sign-off on this obligation is in force today. */
export function signoffHolds(world: LadderWorld, key: string) {
  return signoffsInForce(world.signoffs, dayOf(world.now)).has(key);
}

/** Markets set above what the ladder allows them, for the doctor and for `pnpm ctl set`. */
export function ladderBreaches(world: LadderWorld) {
  return Object.keys(world.plane.markets).flatMap((marketId) => {
    const market = ownMarket(world.plane, marketId);
    if (!market || (market.status !== "beta" && market.status !== "live")) {
      return [];
    }
    const standing = marketStanding(world, marketId);
    return standing.status === market.status
      ? []
      : [
          {
            market: marketId,
            set: market.status,
            standing: standing.status,
            because: standing.heldBecause ?? "",
          },
        ];
  });
}
