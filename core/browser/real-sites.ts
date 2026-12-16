/**
 * Real sites against test sites (the founders' decision of 2026-11-08, decision RV1). The browser
 * works on a real business's site only in a market standing at `internal`, where only the founders
 * are let in, and only with `features.realSiteBrowsing` on there. Everywhere else it reaches test
 * sites alone: the names set aside for testing and documentation (RFC 2606 and RFC 6761), which no
 * business can register, and the sites the file lists in `browser.testSites`. On a real site it
 * goes as far as the last step before payment and never further (`realSiteCommitRefusal`). The
 * domain table's `deep_link_only`, `human_only` and `blocked` hold on top of this, as before.
 *
 * Pure: the market's standing is worked out by the ladder, from the same world the policy has.
 */
import { marketStanding } from "../compliance/ladder";
import type { LadderWorld } from "../compliance/ladder";
import type { ControlPlane } from "../control-plane/types";
import { isTestHost } from "../ports/browser";
import {
  browsingAllowed,
  domainPolicyFor,
  hostOfAddress,
  readHeldBack,
  siteOf,
} from "./domains";

type MarketConfig = ControlPlane["markets"][string];

interface Refusal {
  readonly code: string;
  readonly detail: string;
}

/**
 * Whether this market may browse real sites now: the feature on in its block, and the market
 * standing at `internal`, whatever its block says otherwise. A market only this deployment's own
 * development runs (`devOnly`, which production refuses outright) counts as our own testing.
 */
export function realSitesOpen(
  world: LadderWorld,
  marketId: string,
  market: MarketConfig
) {
  if (market.features.realSiteBrowsing !== true) return false;
  if (market.devOnly) return true;
  return marketStanding(world, marketId).status === "internal";
}

/** Why the browser may not go to this address in this market, or nothing when it may. */
export function browserAddressRefusal(
  world: LadderWorld & {
    readonly plane: Pick<ControlPlane, "browser" | "markets" | "regimes">;
  },
  marketId: string,
  market: MarketConfig,
  address: string
): Refusal | undefined {
  const host = hostOfAddress(address);
  if (!host) {
    return {
      code: "toggle.browser_address_unreadable",
      detail: "That is not an address the browser can open.",
    };
  }
  const { policy } = domainPolicyFor(
    host,
    world.plane.browser.domains,
    world.plane.browser.stops
  );
  if (!browsingAllowed(policy)) {
    return {
      code: "toggle.site_held_back",
      detail: `The browser does not work on ${siteOf(host)} (${policy}).`,
    };
  }
  if (isTestHost(host, world.plane.browser.testSites)) return undefined;
  if (market.features.realSiteBrowsing !== true) {
    return {
      code: "toggle.real_sites_off",
      detail: `Real sites are off for the browser in market "${marketId}": it opens test sites only.`,
    };
  }
  if (!realSitesOpen(world, marketId, market)) {
    return {
      code: "toggle.real_sites_internal_only",
      detail: `The browser works on real sites only while market "${marketId}" stands at internal (decision RV1). It opens test sites only now.`,
    };
  }
  return undefined;
}

/** Why nothing automated may read this address, from the site table, or nothing when it may. */
export function pageReadRefusal(
  plane: Pick<ControlPlane, "browser">,
  address: string
): Refusal | undefined {
  const held = readHeldBack(address, plane.browser);
  const host = hostOfAddress(address);
  if (!held || !host) return undefined;
  return {
    code: "toggle.site_held_back",
    detail: `Nothing automated reads ${siteOf(host)} (${held.policy}).`,
  };
}

/**
 * A press that commits them on a real site is never made: the browser goes to the last step
 * before payment there, shows it, and hands the page to them. Test sites keep the bound press,
 * as before (BW3, VC1).
 */
export function realSiteCommitRefusal(
  host: string | undefined,
  testSites: readonly string[]
) {
  if (host !== undefined && isTestHost(host, testSites)) return undefined;
  return "On a real site the browser stops at the last step before payment and never presses what books, pays or orders. Capture this page and report where it stopped, with its total, and that they finish it themselves on the site. Nothing was pressed.";
}
