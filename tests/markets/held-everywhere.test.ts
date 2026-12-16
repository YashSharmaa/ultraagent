/**
 * A platform the domain table holds back is held at every address its recipe runs on (decision
 * MKV5, after BK-7's "each country address of a held site needs its own row"). The verifier found
 * District's recipe also running on district.ae and eBay's on ebay.com.au with no row, so the browser
 * would have acted there on a held platform. Kept as a permanent test over every round 2b recipe list.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { appointmentSites } from "@core/appointments/sites";
import { foodSiteProfiles } from "@core/bookings/food-sites/profiles";
import { marketSiteProfiles } from "@core/bookings/sites/market-profiles";
import { domainPolicyFor } from "@core/browser/domains";
import { stores } from "@core/commerce/after-sale/stores";
import { grocerySites } from "@core/groceries/sites";
import { rideSites } from "@core/rides/sites";
import { ticketSiteProfiles } from "@core/tickets/sites/profiles";

interface Platform {
  readonly id: string;
  readonly hosts: readonly string[];
}

const platforms = {
  reservations: marketSiteProfiles().map((one) => ({
    id: one.id,
    hosts: one.sites,
  })),
  appointments: appointmentSites().map((one) => ({
    id: one.id,
    hosts: one.sites,
  })),
  food: foodSiteProfiles().map((one) => ({ id: one.id, hosts: one.sites })),
  groceries: grocerySites().map((one) => ({ id: one.id, hosts: [one.host] })),
  rides: rideSites().map((one) => ({ id: one.provider, hosts: [one.site] })),
  tickets: ticketSiteProfiles().map((one) => ({
    id: one.id,
    hosts: one.sites,
  })),
  "after-sale": stores.map((one) => ({
    id: one.id,
    hosts: Object.values(one.sites),
  })),
} satisfies Readonly<Record<string, readonly Platform[]>>;

/** The addresses of a platform that the table leaves open, when it holds any other. */
function openWhereHeld(platform: Platform) {
  const open = platform.hosts.filter(
    (host) =>
      domainPolicyFor(host, controlPlane.browser.domains, []).policy === "allow"
  );
  return open.length === platform.hosts.length ? [] : open;
}

describe("MKV5: a held platform is held at every address its recipe runs on", () => {
  it.each(Object.entries(platforms))("%s", (_vertical, list) => {
    expect(list.length).toBeGreaterThan(0);
    expect(
      list.flatMap((platform) =>
        openWhereHeld(platform).map((host) => `${platform.id}: ${host}`)
      )
    ).toEqual([]);
  });
});
