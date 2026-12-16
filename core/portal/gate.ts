/**
 * What the sign-up page shows before anyone leaves for a chat app (design 1.2, "Gate before the
 * hop"): the market's public state times the invite's. A market at `internal` shows exactly what it
 * shows the public, so the page gives nothing away, unless a founder's team pass is in hand. The
 * server reads this again when the button is tapped, and the chat's own gate decides in the end.
 * Pure: the standing, the counts and the invite arrive as arguments.
 */
import type { MarketStatus } from "../control-plane/types";

/** What a market says to the public, as the page shows it. */
export type PublicMarketState =
  | "open"
  | "invite_only"
  | "waitlist"
  | "held"
  | "denied";

/** How a closed market turns someone away, as `decline.mode` says it. */
type DeclineMode = "waitlist" | "no_capture" | "refuse";

const closedState: Readonly<Record<DeclineMode, PublicMarketState>> = {
  waitlist: "waitlist",
  no_capture: "held",
  refuse: "denied",
};

/**
 * A market's public state from where it stands now (`marketStanding`, which already holds a market
 * running ahead of its obligations at `waitlist`) and how it declines. A team pass opens a market
 * at `internal` on the page only: the chat still decides by the founders' own list.
 */
export function publicStateOf(input: {
  readonly standing: MarketStatus;
  readonly declineMode: DeclineMode;
  readonly teamPass?: boolean | undefined;
}): PublicMarketState {
  switch (input.standing) {
    case "live":
      return "open";
    case "beta":
      return "invite_only";
    case "internal":
      return input.teamPass === true ? "open" : closedState[input.declineMode];
    case "waitlist":
      return closedState[input.declineMode];
    case "deny":
      return "denied";
    default:
      return "held";
  }
}

export type InviteCheck =
  | { readonly state: "none" }
  | {
      readonly state: "valid" | "used" | "expired" | "revoked";
      readonly market: string;
      /** The inviter's first name, where they gave one (design 1.10). */
      readonly inviter?: string | undefined;
    };

export type PageState =
  | { readonly kind: "open"; readonly inviter?: string | undefined }
  | { readonly kind: "invite_only" }
  | { readonly kind: "full" }
  | {
      readonly kind:
        | "invite_used"
        | "invite_expired"
        | "invite_revoked"
        | "invite_wrong_market";
      readonly inviter?: string | undefined;
      /** The market the invite is for, for "This invite is for Australia". */
      readonly inviteMarket?: string | undefined;
    }
  | { readonly kind: "waitlist" }
  | { readonly kind: "held" }
  | { readonly kind: "denied" }
  | { readonly kind: "invalid" };

/** Those that end on the waitlist: by the sign-up form's email since OBW2, by message before. */
export function offersWaitlist(state: PageState) {
  return (
    state.kind === "invite_only" ||
    state.kind === "full" ||
    state.kind === "waitlist" ||
    state.kind.startsWith("invite_")
  );
}

/**
 * The page's state for a number's market and an invite (design 1.2's table and 1.10's). "All the
 * places are taken" only from the live count, never as a nudge (critic L10).
 */
export function pageStateOf(input: {
  /** Undefined when the typed number is not one. */
  readonly market: string | undefined;
  readonly state: PublicMarketState | undefined;
  readonly invite: InviteCheck;
  /** Accepted and open invites already fill this market's cap. */
  readonly capFull: boolean;
}): PageState {
  const { market, state, invite } = input;
  if (market === undefined || state === undefined) return { kind: "invalid" };
  if (state === "denied") return { kind: "denied" };
  if (state === "held") return { kind: "held" };
  if (state === "open") {
    return invite.state === "valid" && invite.market === market
      ? { kind: "open", inviter: invite.inviter }
      : { kind: "open" };
  }
  if (state === "waitlist") return { kind: "waitlist" };
  // A beta market: an invite for it opens it, unless every place is taken.
  if (invite.state === "none") {
    return input.capFull ? { kind: "full" } : { kind: "invite_only" };
  }
  if (invite.market !== market) {
    return {
      kind: "invite_wrong_market",
      inviter: invite.inviter,
      inviteMarket: invite.market,
    };
  }
  if (invite.state === "valid") {
    // A valid invite already holds its place in the count, so a full cap does not shut it out.
    return { kind: "open", inviter: invite.inviter };
  }
  return { kind: `invite_${invite.state}`, inviter: invite.inviter };
}
