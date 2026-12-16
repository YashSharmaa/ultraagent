/**
 * What a market lets happen when the browser reaches something only a person should do: handing
 * them the live view, for which reason, and keeping a site's sign-in. Each is off unless the
 * market's block says otherwise, and anything missing denies (plan 3.15). A challenge is never
 * answered here: it is handed to the person.
 */
import type { Signoff } from "../compliance/ladder";
import type { ControlPlane } from "../control-plane/types";
import type { HandoffReason } from "../ports/browser-live";
import { browsingAllowed, domainPolicyFor, hostOfAddress } from "./domains";

type MarketConfig = ControlPlane["markets"][string];

/**
 * One of these rides on a port call that needs more than the port being allowed. `watch` is a
 * view of the agent at work that takes no input (decision SW3): only where the market's live view
 * has `watchMode`, which the founders get at `internal` (their ruling N7).
 */
export type BrowserPurpose =
  | { readonly kind: "live_view"; readonly reason: HandoffReason }
  | { readonly kind: "watch" }
  | { readonly kind: "keep_signed_in"; readonly origin: string };

interface Refusal {
  readonly code: string;
  readonly detail: string;
}

/** Sites the person never gets a live view of: they get the site's own link instead. */
function heldBack(plane: Pick<ControlPlane, "browser">, address: string) {
  const host = hostOfAddress(address);
  if (!host) return true;
  const { policy } = domainPolicyFor(
    host,
    plane.browser.domains,
    plane.browser.stops
  );
  return !browsingAllowed(policy);
}

export function browserPurposeRefusal(
  world: {
    readonly plane: Pick<ControlPlane, "browser" | "markets" | "regimes">;
    readonly now: number;
    readonly signoffs?: readonly Signoff[] | undefined;
  },
  marketId: string,
  market: MarketConfig,
  purpose: BrowserPurpose
): Refusal | undefined {
  const live = market.browser?.liveView;
  switch (purpose.kind) {
    case "live_view": {
      if (market.features.liveView !== true) {
        return {
          code: "toggle.live_view_off",
          detail: `The live view is off in market "${marketId}".`,
        };
      }
      if (!live?.purposes[purpose.reason]) {
        return {
          code: "toggle.live_view_purpose_off",
          detail: `Market "${marketId}" does not hand the browser over for ${purpose.reason}.`,
        };
      }
      return undefined;
    }
    case "watch": {
      if (market.features.liveView !== true) {
        return {
          code: "toggle.live_view_off",
          detail: `The live view is off in market "${marketId}".`,
        };
      }
      if (live?.watchMode !== true) {
        return {
          code: "toggle.watch_mode_off",
          detail: `Market "${marketId}" does not let anyone watch the browser work.`,
        };
      }
      return undefined;
    }
    case "keep_signed_in": {
      if (!market.features.liveView || !live?.keepSignedIn) {
        return {
          code: "toggle.keep_signed_in_off",
          detail: `Keeping a sign-in is off in market "${marketId}".`,
        };
      }
      // A kept sign-in is the agent carrying on signed in in a later job, so a market where it
      // may not carry on signed in (India) never keeps one, whatever turns keepSignedIn on (CB2).
      if (!live.agentContinuesSignedIn) {
        return {
          code: "toggle.keep_signed_in_off",
          detail: `The agent does not carry on signed in in market "${marketId}", so it keeps no sign-in there.`,
        };
      }
      if (market.accountAutomation === "off") {
        return {
          code: "toggle.account_automation_off",
          detail: `Logged-in automation is off in market "${marketId}".`,
        };
      }
      if (heldBack(world.plane, purpose.origin)) {
        return {
          code: "toggle.site_held_back",
          detail: "That site is not one the browser keeps a sign-in for.",
        };
      }
      return undefined;
    }
  }
  return undefined;
}
