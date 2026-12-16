/**
 * Who gets in, pure. The gate runs before any AI call, so a declined person's
 * message never reaches a model or its logs. See docs/architecture.md section 13.
 */
import { declineModeOf } from "../compliance/blocks";
import { ownEntry } from "../control-plane/decide";
import { foundersOnly } from "../control-plane/everything";
import type { FounderCheck } from "../control-plane/everything";
import { spendWindowEnd } from "../telemetry/spend";
import {
  marketForCountry,
  resolveMarketForPhone,
} from "../control-plane/market-resolution";
import type {
  ChannelId,
  ControlPlane,
  Decision,
  MarketId,
  SpendConfig,
} from "../control-plane/types";
import type {
  ChannelEntry,
  ChannelTransport,
  InboundMessage,
} from "../ports/channel";
import { spokenClock, spokenDate } from "./timezone/clock";

export type EntryResolution =
  | {
      readonly outcome: "market";
      readonly market: MarketId;
      readonly country?: string | undefined;
      /** The verified number in canonical form, when there is one. */
      readonly e164?: string | undefined;
    }
  | {
      readonly outcome: "unknown_country";
      readonly country?: string | undefined;
    }
  | { readonly outcome: "needs_evidence" }
  | { readonly outcome: "unproven_sender" };

/**
 * The transports someone has looked at and found to authenticate their sender. It is
 * a list of what passed, so a new one proves nothing until that has been done. SMS
 * sender ids can be spoofed, and RCS still needs its own assessment.
 */
const assessedTransports: ReadonlySet<string> = new Set<ChannelTransport>([
  "imessage",
  "amb",
  "telegram",
  "telegram_business",
  "whatsapp",
  "simulator",
]);

export function transportAuthenticatesSender(transport: ChannelTransport) {
  return assessedTransports.has(transport);
}

/**
 * RCS on a provider's line is off until someone has assessed it and a market's config
 * says so, and even then it has to carry a number in that market. Nothing else moves
 * off the list above by config: SMS senders can be spoofed, whatever a market would like.
 */
export function senderIsProven(
  plane: ControlPlane,
  input: {
    readonly channel: ChannelId;
    readonly transport: ChannelTransport;
    readonly verifiedPhone?: string | undefined;
  }
) {
  if (transportAuthenticatesSender(input.transport)) return true;
  if (input.transport !== "rcs" || !input.verifiedPhone) return false;
  const resolved = resolveMarketForPhone(plane, input.verifiedPhone);
  if (resolved.outcome !== "market") return false;
  const market = ownEntry(plane.markets, resolved.market);
  return market?.channels[input.channel]?.rcs === true;
}

/**
 * The market for someone we have not met. A verified phone number decides it. Failing
 * that, a country the provider itself states for its own signed sender points at a
 * market, and no market means no service, as with a number. With neither, the only way
 * in is a dev-only market that lists the channel, and those do not exist in production.
 */
export function resolveEntry(
  plane: ControlPlane,
  input: {
    readonly channel: ChannelId;
    readonly transport: ChannelTransport;
    readonly verifiedPhone?: string | undefined;
    readonly countrySignal?: string | undefined;
    readonly production: boolean;
    /** Left out, a sender can be asked for their number. */
    readonly numberProof?: ChannelEntry["numberProof"] | undefined;
  }
): EntryResolution {
  if (!senderIsProven(plane, input)) {
    return { outcome: "unproven_sender" };
  }
  if (input.verifiedPhone) {
    const resolved = resolveMarketForPhone(plane, input.verifiedPhone);
    return resolved.outcome === "market"
      ? {
          outcome: "market",
          market: resolved.market,
          country: resolved.country,
          e164: resolved.e164,
        }
      : { outcome: "unknown_country", country: resolved.country };
  }
  const country = input.countrySignal;
  if (country) {
    const market = marketForCountry(plane, country);
    return market
      ? { outcome: "market", market, country }
      : { outcome: "unknown_country", country };
  }
  if (!input.production) {
    // Listed is what counts. A toggle turned off is the gate's to say, in its own words.
    const devMarket = Object.entries(plane.markets).find(
      ([, market]) =>
        market.devOnly && market.channels[input.channel] !== undefined
    );
    if (devMarket) return { outcome: "market", market: devMarket[0] };
  }
  // Where the address is the only evidence, one with no number in it (an Apple ID, say)
  // can never prove one, so asking would be a lie. It has no country we can act on.
  return input.numberProof === "sender"
    ? { outcome: "unknown_country" }
    : { outcome: "needs_evidence" };
}

export type DeclineKind =
  | "off"
  | "waitlist"
  | "hold"
  | "deny"
  | "beta"
  | "channel_off"
  | "unknown_country"
  | "needs_evidence"
  | "channel_lane"
  /** They said they are under age, and can correct that in their own words. */
  | "age_minor"
  /** They said they are under age, and only a person can lift that. */
  | "age_minor_final"
  /** This market asks for an age check, and nothing has established theirs. */
  | "age_blocked";

/** What a market that serves nobody turns someone away with, by how it does that. */
const closedMarketKinds = {
  waitlist: "waitlist",
  no_capture: "hold",
  refuse: "deny",
} as const satisfies Readonly<Record<string, DeclineKind>>;

/**
 * Which decline a denied subject gets, from the machine code that denied it. A market closed
 * to them says what it says to the public, so being at `internal` shows no sign of it.
 */
function declineKindFor(
  code: string | undefined,
  plane?: Pick<ControlPlane, "markets">,
  marketId?: MarketId
): DeclineKind {
  const market =
    plane && marketId !== undefined
      ? ownEntry(plane.markets, marketId)
      : undefined;
  switch (code) {
    case "market.waitlist":
      return market
        ? closedMarketKinds[declineModeOf(market, market.status)]
        : "waitlist";
    case "market.internal":
      return market
        ? closedMarketKinds[declineModeOf(market, market.status)]
        : "off";
    case "market.hold":
      return "hold";
    case "market.deny":
      return "deny";
    case "market.beta_not_allowlisted":
      return "beta";
    case "toggle.channel_off":
    case "toggle.channel_unlisted":
      return "channel_off";
    default:
      return "off";
  }
}

/** Turned away by the channel itself: its toggle, a rule about it, or its owner. */
const outsideLaneCodes: ReadonlySet<string> = new Set([
  "toggle.channel_off",
  "toggle.channel_unlisted",
  "rules.denied",
  "policy.policy_gated",
]);

/**
 * Which decline this person gets, if any. Where a channel has lanes, someone the market
 * could serve elsewhere is pointed there, and that goes for the lane the channel states
 * for this one recipient too: a stored market does not move when someone's number does.
 * Where the market itself serves nobody, another app is no answer, so it says so instead.
 */
export function declineForDecision(
  decision: Pick<Decision, "outcome" | "reasons">,
  message: Pick<InboundMessage, "marketLane">,
  entry: Pick<ChannelEntry, "lanes">,
  plane?: Pick<ControlPlane, "markets">,
  marketId?: MarketId
): DeclineKind | undefined {
  if (decision.outcome === "allow") {
    return message.marketLane === "support_only" ? "channel_lane" : undefined;
  }
  const { reasons } = decision;
  const marketClosed = reasons.some(
    (reason) =>
      reason.step === "market" && reason.code !== "market.beta_not_allowlisted"
  );
  return entry.lanes &&
    !marketClosed &&
    reasons.some((reason) => outsideLaneCodes.has(reason.code))
    ? "channel_lane"
    : declineKindFor(reasons[0]?.code, plane, marketId);
}

export function fillName(plane: Pick<ControlPlane, "product">, text: string) {
  return text.replaceAll("{{name}}", plane.product.name);
}

/**
 * What someone turned away is told. It states the fact, a market can say it in its own
 * words, and only a waitlist decline names a page, which is where any consent would go.
 * With no page to name it is still true, so it goes out without the link.
 */
export function declineText(
  plane: ControlPlane,
  kind: DeclineKind,
  options: {
    readonly market?: MarketId | undefined;
    readonly waitlistUrl?: string | undefined;
  } = {}
) {
  const market =
    options.market === undefined
      ? undefined
      : ownEntry(plane.markets, options.market);
  // A market's own words are about being closed. A list or a toggle has its own.
  const ownWords = kind === "waitlist" || kind === "hold" || kind === "deny";
  const fact = fillName(
    plane,
    (ownWords ? market?.decline.text : undefined) ?? plane.copy.decline[kind]
  );
  return kind === "waitlist" && options.waitlistUrl
    ? `${fact} ${plane.copy.decline.waitlistLink.replaceAll("{{url}}", options.waitlistUrl)}`
    : fact;
}

export function failureText(
  plane: ControlPlane,
  kind: keyof ControlPlane["copy"]["failure"]
) {
  return fillName(plane, plane.copy.failure[kind]);
}

/**
 * Whether a market's ceiling is the founders' testing cap for this turn: a founder at `internal`
 * and `features.testingSpendNotice` is on there (FD1 turns it on; an explicit off wins). TC1. A
 * closed-beta tester there has a day of their own, which is not the founders' note (CBT2).
 */
export function testingCapOn(
  entry:
    | {
        readonly status: string;
        readonly features: Readonly<Record<string, boolean>>;
      }
    | undefined,
  founder: FounderCheck
) {
  return (
    foundersOnly(entry?.status, founder) &&
    entry?.features.testingSpendNotice === true
  );
}

/**
 * What someone at their spend ceiling hears, with when that lifts. On their own clock where
 * anyone knows it, and as a length of time where not, because a time in UTC is nobody's.
 */
export function spendCeilingText(
  plane: ControlPlane,
  input: {
    readonly now: number;
    readonly window: SpendConfig["window"];
    readonly zone?: string | undefined;
    readonly grave: boolean;
    /** The founders' testing cap: says it is a testing setting that saves spend (TC1). */
    readonly testing?: boolean;
  }
) {
  const { now, window, zone, grave, testing = false } = input;
  const end = spendWindowEnd(now, window);
  const hours = Math.max(1, Math.ceil((end - now) / 3_600_000));
  const reset =
    window === "month"
      ? spokenDate(end, zone ?? "UTC")
      : zone
        ? spokenClock(end, zone)
        : `about ${String(hours)} ${hours === 1 ? "hour" : "hours"} from now`;
  return failureText(
    plane,
    grave
      ? "spend_ceiling_grave"
      : testing
        ? "spend_ceiling_testing"
        : "spend_ceiling"
  ).replaceAll("{{reset}}", reset);
}

/** That this is an AI, in the words the config gives for each moment it has to be said. */
export function noticeText(
  plane: ControlPlane,
  kind: keyof ControlPlane["copy"]["notice"],
  marketId?: MarketId
) {
  const market =
    marketId === undefined ? undefined : ownEntry(plane.markets, marketId);
  return fillName(plane, market?.notices[kind] ?? plane.copy.notice[kind]);
}

function firstSentenceOf(text: string) {
  return /^.*?[.!?](?=\s|$)/su.exec(text)?.[0] ?? text;
}

/** The lines an output guard falls back on, in this market's words. */
export function guardLinesFor(plane: ControlPlane, marketId: MarketId) {
  return {
    // The answer's first sentence: what stands in for a claim to be a person, inside a reply.
    honest: firstSentenceOf(noticeText(plane, "sincere", marketId)),
    noFeelings: noticeText(plane, "noFeelings", marketId),
    noRelationship: noticeText(plane, "noRelationship", marketId),
    noBackstory: noticeText(plane, "noBackstory", marketId),
    noLicence: noticeText(plane, "noLicence", marketId),
  };
}

/** A line of the way in, before there is any market to read a disclosure from. */
export function onboardingText(
  plane: ControlPlane,
  key: keyof ControlPlane["copy"]["onboarding"],
  pages: { readonly trust?: string | undefined } = {}
) {
  return withTrustLink(
    fillName(plane, plane.copy.onboarding[key]),
    pages.trust
  );
}

/**
 * `{{trust}}` is the public page listing who gets what someone writes, where, and for how long.
 * Where no page can be named, the sentence that would link it goes rather than a broken link.
 */
export function withTrustLink(text: string, trust: string | undefined) {
  if (!text.includes("{{trust}}")) return text;
  if (trust !== undefined) return text.replaceAll("{{trust}}", trust);
  return text
    .split(/(?<=[.?!])\s+/u)
    .filter((sentence) => !sentence.includes("{{trust}}"))
    .join(" ");
}

/**
 * What the agent goes by, wherever a channel lets it choose: a bot's name, a contact card, a
 * business profile. The "(AI)" is not a matter of wording, so nothing can configure it away.
 */
export function agentDisplayName(plane: Pick<ControlPlane, "product">) {
  return `${plane.product.name} (AI)`;
}

/** How the agent appears in an app's profile. */
export function botProfile(plane: ControlPlane) {
  const { description, about, commands } = plane.copy.botProfile;
  return {
    name: agentDisplayName(plane),
    description: fillName(plane, description),
    about: fillName(plane, about),
    commands,
  };
}

/** The first bubble anyone ever gets from us, from the market's config. */
export function disclosureText(plane: ControlPlane, market: MarketId) {
  const config = ownEntry(plane.markets, market);
  return config ? fillName(plane, config.disclosure) : undefined;
}
