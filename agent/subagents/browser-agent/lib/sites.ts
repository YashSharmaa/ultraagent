/**
 * Which sites the browser may work on, from the control plane's table and its stops. A site that
 * refused the browser or showed a legal notice goes on the stops as `human_only`, through the same
 * audited override row `pnpm ctl set` writes, so every process sees it within seconds and an
 * operator lifts it with `pnpm ctl unset browser.stops --reason ...`.
 */
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { jsonValueSchema } from "@core/control-plane/types";
import { domainPolicyFor, hostOfAddress, siteOf } from "@core/browser/domains";
import { inTheirMarket } from "@core/browser/market-search";
import { realSiteCommitRefusal } from "@core/browser/real-sites";
import type { DomainVerdict } from "@core/browser/domains";
import type { HandoverReason } from "@core/browser/steps";
import { db } from "@db";
import {
  listControlPlaneOverrides,
  setControlPlaneOverride,
} from "@db/services/control-plane";
import { logFailure } from "@agent/lib/messaging/trace";

const stopsPath = "browser.stops";

const stopSchema = z.strictObject({
  domain: z.string().min(1),
  policy: z.literal("human_only"),
  reason: z.enum(["blocked", "legal_notice"]),
  at: formats.isoDatetime(),
});
const stopsSchema = z.array(
  z.looseObject({ domain: z.string(), policy: z.string() })
);

export async function siteVerdict(host: string): Promise<DomainVerdict> {
  const { plane } = await productionComposition.source.effective();
  return domainPolicyFor(host, plane.browser.domains, plane.browser.stops);
}

/**
 * Whether a press that commits them may be asked about on a real site in this market (founder
 * decision N4, applied as RR3): only where `realSiteCommits` is on, which nothing in the file turns
 * on and the founders' overlay (FD1) turns on at `internal`, and only in a market standing at
 * `internal` or kept for this deployment's own runs. Beta and live never browse a real site at all.
 */
export async function realSiteCommitsOpen(market: string | undefined) {
  if (market === undefined || market === "") return false;
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return (
    entry?.features.realSiteCommits === true &&
    (entry.status === "internal" || entry.devOnly)
  );
}

/**
 * Whether the money last mile runs in this market (founder decision N5, not decided; decision
 * FN5): a store's own UPI payment handed to their phone, cash on delivery chosen, a cart to finish
 * on their phone. Only where `moneyLastMile` is on, which the founders' overlay does at `internal`
 * (EON3), and only at `internal` or a market kept for this deployment's own runs.
 */
export async function moneyLastMileOpen(market: string | undefined) {
  if (market === undefined || market === "") return false;
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return (
    entry?.features.moneyLastMile === true &&
    (entry.status === "internal" || entry.devOnly)
  );
}

/**
 * Why a press that commits them is not made on this page: on a real site the browser goes to the
 * last step before payment and no further (decision RV1), except where N4 lets the founders say
 * yes to it, bound to the site, the action, the total and any fee (RR3). Nothing on a test site.
 */
export async function commitRefusalOn(address: string, market?: string) {
  if (await realSiteCommitsOpen(market)) return undefined;
  const { plane } = await productionComposition.source.effective();
  return realSiteCommitRefusal(hostOfAddress(address), plane.browser.testSites);
}

/**
 * An address on the flight search's own site, with the market's country, language and currency in
 * it, so the browser searches as the person's market and not as wherever it leaves from (RR8).
 */
export async function inTheirMarketFor(address: string, market: string) {
  const { plane } = await productionComposition.source.effective();
  const site = plane.browser.flightSearch;
  const entry = ownEntry(plane.markets, market);
  if (site === undefined || entry === undefined) return address;
  return inTheirMarket(address, site, entry);
}

/** What the model is told when the table keeps the browser off a site. */
export function verdictWords(verdict: DomainVerdict, host: string) {
  const site = siteOf(host);
  switch (verdict.policy) {
    case "deep_link_only":
      return `The browser does not work on ${site}. Hand back the link so they can do it themselves there, and say why in one line.`;
    case "human_only":
      return `${site} is one a person has to use themselves, so the browser stops here. Hand back the link and say so.`;
    case "blocked":
      return `The browser does not go to ${site} at all. Say so plainly and stop.`;
    default:
      return undefined;
  }
}

/**
 * Hold a site for everyone, after it refused the browser or showed a legal notice. It never
 * throws: the run stops either way, and a failed write is logged for the sweep of operators.
 */
export async function holdSite(
  host: string,
  reason: Extract<HandoverReason, "blocked" | "legal_notice">
) {
  const domain = siteOf(host);
  try {
    const existing = await listControlPlaneOverrides(db);
    const row = existing.find((entry) => entry.path === stopsPath);
    const { plane } = await productionComposition.source.effective();
    const current = stopsSchema.safeParse(row?.value ?? plane.browser.stops);
    const stops = current.success ? current.data : [];
    if (stops.some((stop) => stop.domain === domain)) return;
    const added = stopSchema.parse({
      domain,
      policy: "human_only",
      reason,
      at: new Date().toISOString(),
    });
    await setControlPlaneOverride(
      db,
      {
        actor: "browser-worker",
        reason:
          reason === "blocked"
            ? "The site refused the browser"
            : "The site showed a legal notice",
        path: stopsPath,
        value: jsonValueSchema.parse([...stops, added]),
      },
      (entries) => {
        const written = entries.find((entry) => entry.path === stopsPath);
        z.array(stopSchema.or(z.looseObject({ domain: z.string() }))).parse(
          written?.value
        );
      }
    );
    await productionComposition.source.refresh();
  } catch (cause) {
    logFailure("browser site hold", cause);
  }
}
