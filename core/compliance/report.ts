/**
 * What `pnpm ctl compliance` and `pnpm ctl rollout` show: every obligation of a market, what
 * it blocks and what stands between each market and its next status. Nothing here decides
 * anything the ladder does not already decide. Research for counsel, not legal advice.
 */
import {
  dayOf,
  liveNoticeDays,
  marketBlockers,
  marketStanding,
  signoffsInForce,
} from "./ladder";
import type { LadderWorld, MarketBlockers, Signoff } from "./ladder";
import { obligationKey, unreviewedRegimeId } from "./regime";
import type { Obligation, Regime } from "./regime";
import type { ControlPlane, MarketStatus } from "../control-plane/types";

type MarketConfig = ControlPlane["markets"][string];

const dayMs = 24 * 60 * 60 * 1000;

type ObligationStanding =
  | "met"
  /** In force and unmet: keeps the market out of `beta` and `live`. */
  | "blocks_beta_and_live"
  /** Starts within 30 days and unmet: keeps the market out of `live`. */
  | "blocks_live"
  /** Starts later and unmet. It blocks nothing yet. */
  | "blocks_nothing_yet"
  /** Open, and the seed does not say it blocks anything. */
  | "open_not_blocking"
  /** Only proposed, so it binds nobody. Shown so nobody is surprised. */
  | "proposed";

export interface ObligationLine {
  readonly key: string;
  readonly regime: string;
  readonly regimeName: string;
  readonly category: Obligation["category"];
  readonly standing: ObligationStanding;
  /** How it is met, or how it could be. */
  readonly met: Obligation["met"];
  /** The evidence for the standing, in words an operator can check. */
  readonly evidence: string;
  readonly requirement: string;
  readonly source: string;
  readonly retrieved: string;
  readonly reviewBy: string;
  readonly inForceFrom: string | null;
  readonly deadline: string | null;
  readonly needsCounsel: boolean;
  readonly confidence: Obligation["confidence"];
  /** Who it waits on while it is open: code still to build, the founder, or counsel. */
  readonly waitsOn: WaitsOn | undefined;
}

/**
 * Who an open obligation waits on. Code, where it can be automated and is not yet. Counsel, where
 * a reading or a lawyer's sign-off is what it needs. The founder for the rest: a filing, a named
 * person, a contract, a host or a document only they can give (decision LB9).
 */
type WaitsOn = "code" | "founder" | "counsel";

function waitsOnFor(
  obligation: Obligation,
  standing: ObligationStanding
): WaitsOn | undefined {
  if (standing === "met" || standing === "proposed") return undefined;
  if (obligation.needsCounsel || obligation.met.how === "counsel") {
    return "counsel";
  }
  return obligation.kind === "automatable" ? "code" : "founder";
}

function standingOf(input: {
  readonly regime: Regime;
  readonly obligation: Obligation;
  readonly signed: Signoff | undefined;
  readonly today: string;
  readonly soon: string;
}): Pick<ObligationLine, "standing" | "evidence"> {
  const { regime, obligation, signed, today, soon } = input;
  const { met, reviewBy, inForceFrom, blocksLive } = obligation;
  if (regime.status === "proposed") {
    return { standing: "proposed", evidence: "Proposed, not law." };
  }
  if (signed) {
    return {
      standing: "met",
      evidence: `Signed off by ${signed.by} until ${signed.expiresOn}. Evidence: ${signed.evidence}`,
    };
  }
  const lapsed = reviewBy < today;
  if (!lapsed && met.how === "automated") {
    return { standing: "met", evidence: `Control ${met.control}.` };
  }
  if (!lapsed && met.how === "document") {
    return { standing: "met", evidence: `Published at ${met.url}.` };
  }
  const open = [
    lapsed ? `The read of this lapsed on ${reviewBy}.` : undefined,
    met.how === "counsel" ? "Needs a recorded sign-off." : undefined,
    met.how === "unmet" ? "Not met." : undefined,
    (met.how === "counsel" || met.how === "unmet") && met.supportedBy
      ? `Control ${met.supportedBy} helps and does not settle it.`
      : undefined,
    (met.how === "counsel" || met.how === "unmet") && met.note
      ? met.note
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
  if (!blocksLive) return { standing: "open_not_blocking", evidence: open };
  if (inForceFrom === null || inForceFrom <= today) {
    return { standing: "blocks_beta_and_live", evidence: open };
  }
  return inForceFrom <= soon
    ? { standing: "blocks_live", evidence: `From ${inForceFrom}. ${open}` }
    : {
        standing: "blocks_nothing_yet",
        evidence: `From ${inForceFrom}, and it blocks live ${String(liveNoticeDays)} days before that. ${open}`,
      };
}

/** Every obligation of a market's regimes, with what each one does today. */
export function obligationLines(
  world: LadderWorld,
  regimes: readonly Regime[],
  market: MarketConfig
): readonly ObligationLine[] {
  const today = dayOf(world.now);
  const soon = dayOf(world.now + liveNoticeDays * dayMs);
  const signed = signoffsInForce(world.signoffs, today);
  return regimes
    .filter((regime) => market.regimes.includes(regime.id))
    .flatMap((regime) =>
      regime.obligations.map((obligation) => {
        const key = obligationKey(regime.id, obligation.id);
        const standing = standingOf({
          regime,
          obligation,
          signed: signed.get(key),
          today,
          soon,
        });
        return {
          key,
          regime: regime.id,
          regimeName: regime.name,
          category: obligation.category,
          met: obligation.met,
          requirement: obligation.requirement,
          source: obligation.source,
          retrieved: obligation.retrieved,
          reviewBy: obligation.reviewBy,
          inForceFrom: obligation.inForceFrom,
          deadline: obligation.deadline,
          needsCounsel: obligation.needsCounsel,
          confidence: obligation.confidence,
          ...standing,
          waitsOn: waitsOnFor(obligation, standing.standing),
        };
      })
    );
}

/** What a status would ask of this market today, in the order it would be asked. */
function standingBetween(blockers: MarketBlockers, next: "beta" | "live") {
  const parts: string[] = [];
  if (blockers.reviewLapsed !== undefined) {
    parts.push(`its review lapsed (${blockers.reviewLapsed})`);
  }
  if (blockers.unreviewedLaw) {
    parts.push(
      `nobody has reviewed its local law, so ${unreviewedRegimeId} has to be replaced`
    );
  }
  for (const hold of blockers.holds) parts.push(hold.reason);
  if (blockers.ageBlocked) parts.push("its age method is not live");
  if (blockers.inForce.length > 0) {
    parts.push(
      `${String(blockers.inForce.length)} blocking obligation(s) in force are unmet`
    );
  }
  if (next === "live" && blockers.dueSoon.length > 0) {
    parts.push(
      `${String(blockers.dueSoon.length)} more start within ${String(liveNoticeDays)} days`
    );
  }
  return parts;
}

export interface RolloutLine {
  readonly market: string;
  readonly status: MarketStatus;
  readonly standing: MarketStatus;
  readonly wave: number | null;
  readonly target: "beta" | undefined;
  readonly countries: readonly string[];
  /** The status it would move to, or nothing when none is planned. */
  readonly next: MarketStatus | null;
  /** What has to change first. Empty means nothing stands in the way. */
  readonly standingBetween: readonly string[];
  /** Why it stands below what it is set to, when it does. */
  readonly heldBecause: string | undefined;
  readonly unmetInForce: number;
  readonly unmetDueSoon: number;
}

function nextOf(status: MarketStatus): MarketStatus | null {
  switch (status) {
    case "deny":
    case "live":
      return null;
    case "beta":
      return "live";
    default:
      return "beta";
  }
}

/** All markets by wave, then by id, with the planned ones ahead of the rest. */
export function rolloutLines(world: LadderWorld): readonly RolloutLine[] {
  const lines = Object.entries(world.plane.markets).map(
    ([market, config]): RolloutLine => {
      const blockers = marketBlockers(world, market);
      const next = nextOf(config.status);
      const closed: string[] = [];
      if (config.status === "hold") {
        closed.push("it is held until counsel clears it and the file changes");
      }
      if (config.status === "off") closed.push("an operator turned it off");
      const standing = marketStanding(world, market);
      return {
        market,
        status: config.status,
        standing: standing.status,
        heldBecause: standing.heldBecause,
        wave: config.wave,
        target: config.target,
        countries: config.countries,
        next,
        standingBetween:
          next === null
            ? []
            : [
                ...closed,
                ...standingBetween(blockers, next === "live" ? "live" : "beta"),
              ],
        unmetInForce: blockers.inForce.length,
        unmetDueSoon: blockers.dueSoon.length,
      };
    }
  );
  return lines.toSorted(
    (left, right) =>
      (left.wave ?? Number.POSITIVE_INFINITY) -
        (right.wave ?? Number.POSITIVE_INFINITY) ||
      left.market.localeCompare(right.market)
  );
}
