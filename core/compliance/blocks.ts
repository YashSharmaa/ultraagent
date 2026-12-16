/**
 * What each per-market block means when something asks. The values live in config, so
 * changing one needs no code, and each is a research reading for counsel, not legal advice.
 */
import { mayCorrectInWords, sentenceStopMethod } from "../safety/age";
import { dayOf, marketStanding, signoffHolds } from "./ladder";
import type { LadderWorld } from "./ladder";
import { unreviewedRegimeId } from "./regime";
import { handoffPaymentModes } from "../control-plane/types";
import type {
  ControlPlane,
  MarketId,
  MarketStatus,
  PaymentMode,
} from "../control-plane/types";

type MarketConfig = ControlPlane["markets"][string];

/** The written scoping of a QSA, which is what lets anything hold or carry a card. */
export const qsaObligation = "pci-dss/no-stored-pan-in-hosted-product";

const dayMs = 24 * 60 * 60 * 1000;

interface Refusal {
  readonly code: string;
  readonly detail: string;
}

/** What someone gets until their age is established, on the day this is asked. */
export function ageModeNow(market: MarketConfig, now: number) {
  const { unverifiedMode, effectiveFrom } = market.age;
  return effectiveFrom !== undefined && effectiveFrom > dayOf(now)
    ? ("full" as const)
    : unverifiedMode;
}

/**
 * How long a sign of work on patients stays open before someone has to have looked. It reads
 * 45 CFR 160.410's 30-day cure as a clock to act inside, which is a research reading for
 * counsel. See `us-hipaa-boundary/flag-covered-entity-signals` in `config/regimes`.
 */
export const caseClockDays = 30;

/** The way of establishing age this market takes today. Until a date binds, the default. */
export function ageAssuranceNow(market: MarketConfig, now: number) {
  const { assurance, effectiveFrom } = market.age;
  return effectiveFrom !== undefined && effectiveFrom > dayOf(now)
    ? ("neutral_self_declare" as const)
    : assurance;
}

/** What each way of asking counts as, from weakest to strongest. A market names its floor. */
const methodsAllowed: Readonly<
  Record<MarketConfig["age"]["assurance"], readonly string[]>
> = {
  neutral_self_declare: ["self_declare", "estimate", "verify"],
  estimate: ["estimate", "verify"],
  verify_two_methods: ["verify"],
};

/**
 * Whether this method may be used to say someone is an adult here. Self-declaring is off where
 * a market asks for more, so it can never unlock anything there. Someone declaring themselves
 * a minor counts everywhere, and that is `ageResultCounts`.
 */
export function ageMethodRefusal(
  marketId: MarketId,
  market: MarketConfig,
  method: string | undefined,
  now: number
): Refusal | undefined {
  const floor = ageAssuranceNow(market, now);
  return method !== undefined && methodsAllowed[floor].includes(method)
    ? undefined
    : {
        code: "toggle.age_method_off",
        detail: `Market "${marketId}" takes ${floor} for age, so ${method ?? "this adapter"} cannot be used there.`,
      };
}

/** What a method's answer means here. Anyone's word that they are a minor is taken. */
export function ageResultCounts(
  market: MarketConfig,
  result: { readonly status: "adult" | "minor"; readonly method: string },
  now: number
) {
  return (
    result.status === "minor" ||
    methodsAllowed[ageAssuranceNow(market, now)].includes(result.method)
  );
}

/**
 * Which line someone stopped for their age hears, because only some can correct it in their own
 * words. Only a stop on a sentence can be, as far as their market takes a self-declaration, and
 * once: an answer to the neutral question stands, because a screen that lets a failed answer be
 * changed in the same flow is no screen (us-coppa/neutral-age-screen).
 */
export function ageStopKind(
  market: MarketConfig,
  identity: {
    readonly ageMethod?: string | null | undefined;
    readonly ageCorrectedAt?: Date | null | undefined;
  },
  now: number
) {
  return mayCorrectInWords({
    stoppedOnASentence: identity.ageMethod === sentenceStopMethod,
    marketTakesTheirWord: ageResultCounts(
      market,
      { status: "adult", method: "self_declare" },
      now
    ),
    correctedBefore:
      identity.ageCorrectedAt !== null && identity.ageCorrectedAt !== undefined,
  })
    ? ("age_minor" as const)
    : ("age_minor_final" as const);
}

/**
 * The founders' logged-in errands (their ruling N6 of 2026-11-09, FD1 extended, decision SW2): a
 * market standing at `internal` serves only them, so there the agent may carry on in a site they
 * signed in to, and fill a login of theirs from the vault, whatever the market's own setting is
 * for everyone else. Only through `loggedInErrands`, which FD1 turns on at `internal` and a row can
 * turn off; never where nobody has reviewed the local law; never at beta or live.
 */
export function foundersSignedIn(market: MarketConfig) {
  return (
    market.status === "internal" &&
    market.features.loggedInErrands === true &&
    !market.regimes.includes(unreviewedRegimeId)
  );
}

/** Whether a logged-in flow may run from our servers in this market, and if not why. */
export function accountAutomationRefusal(
  world: LadderWorld,
  marketId: MarketId,
  market: MarketConfig
): Refusal | undefined {
  if (foundersSignedIn(market)) return undefined;
  switch (market.accountAutomation) {
    case "allowed_with_signoff": {
      const key = market.accountAutomationSignoff ?? "";
      return signoffHolds(world, key)
        ? undefined
        : {
            code: "toggle.account_automation_unsigned",
            detail: `Logged-in automation in market "${marketId}" needs a sign-off on ${key}.`,
          };
    }
    // Nothing records a per-site approval yet, so nothing can pass on one.
    case "user_approved_per_site":
      return {
        code: "toggle.account_automation_needs_site_approval",
        detail: `Logged-in automation in market "${marketId}" needs a recorded approval per site, and none can be recorded yet.`,
      };
    default:
      return {
        code: "toggle.account_automation_off",
        detail: `Logged-in automation is ${market.accountAutomation} in market "${marketId}".`,
      };
  }
}

/** Anything that keeps or carries a card, which makes us a PCI service provider. */
export function claimsStoredCards(market: MarketConfig) {
  return (
    market.features.storedCards === true ||
    market.payments.modes.includes("link_card")
  );
}

/**
 * Whether a rail that moves money is open in a market: turned on there, at a status
 * `pnpm ctl payment-rails on` named. Off at `internal` too unless named (BK13; finding 86).
 */
export function railsOpen(market: MarketConfig | undefined) {
  return (
    market?.features.paymentRails === true &&
    market.payments.railsAt.includes(market.status)
  );
}

/** Whether money may move this way here, and if not why. */
export function paymentModeRefusal(
  world: LadderWorld,
  marketId: MarketId,
  market: MarketConfig,
  mode: PaymentMode
): Refusal | undefined {
  if (!market.payments.modes.includes(mode)) {
    return {
      code: "toggle.payment_mode_off",
      detail: `Payment mode "${mode}" is not listed on market "${marketId}".`,
    };
  }
  if (
    (mode === "link_card" || mode === "stored_card") &&
    !signoffHolds(world, qsaObligation)
  ) {
    return {
      code: "toggle.payment_needs_qsa",
      detail: `Payment mode "${mode}" needs a QSA's written scoping, recorded as a sign-off on ${qsaObligation}.`,
    };
  }
  // A rail that moves money is off unless the founder turned it on for this market at the
  // status it is at now, whatever it lists. Off at `internal` too (decision BK13).
  if (!handoffPaymentModes.includes(mode) && !railsOpen(market)) {
    return {
      code: "toggle.payment_rails_off",
      detail: `Payment mode "${mode}" moves money through a payment rail, which is off on market "${marketId}" at status ${market.status}. pnpm ctl payment-rails on turns it on.`,
    };
  }
  return undefined;
}

/**
 * How a closed market turns someone away. Being held or denied decides this whatever the
 * market's own block says, because that block is about the status it normally has.
 */
export function declineModeOf(
  market: MarketConfig,
  status: MarketStatus
): MarketConfig["decline"]["mode"] {
  if (status === "deny") return "refuse";
  if (status === "hold" || status === "off") return "no_capture";
  return market.decline.mode;
}

/** How long a decline's record stays, by what it was. See section 13's table. */
export const declineKeptDays = {
  waitlist: 365,
  no_capture: 30,
  refuse: 365,
} as const;

/** How often one handle can be told anything. A denied place gets one line and no retry. */
export function declineRepeatMs(mode: MarketConfig["decline"]["mode"]) {
  return (mode === "refuse" ? declineKeptDays.refuse : 30) * dayMs;
}

/** The countries whose decline records go after 30 days, for the purge. */
export function noCaptureCountries(plane: Pick<ControlPlane, "markets">) {
  return Object.values(plane.markets).flatMap((market) =>
    declineModeOf(market, market.status) === "no_capture"
      ? market.countries
      : []
  );
}

/**
 * What the public waitlist page does with a number from this market, today. `keep` is the only
 * answer that stores anything. A place held or denied leaves nothing at all, because section
 * 13's table says no capture, and a market open to everyone has no list to join.
 */
export function waitlistAnswer(world: LadderWorld, marketId: MarketId) {
  const market = Object.hasOwn(world.plane.markets, marketId)
    ? world.plane.markets[marketId]
    : undefined;
  if (!market) return "no_capture";
  const { status } = marketStanding(world, marketId);
  if (status === "live") return "open";
  const mode = declineModeOf(market, status);
  return mode === "waitlist" ? "keep" : mode;
}

/** The markets whose numbers the purge takes at once, because they keep no list any more. */
export function marketsKeepingNoList(world: LadderWorld) {
  return Object.keys(world.plane.markets).filter((marketId) => {
    const answer = waitlistAnswer(world, marketId);
    return answer === "no_capture" || answer === "refuse";
  });
}
