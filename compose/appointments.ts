/**
 * The appointment vertical's pages, for the read-only real-site check (round 2b, AP; decision
 * APT1). The adapters themselves are in the registry (`compose/registry.ts`) and each market's
 * `appointments` chain (AP-1, AP-2, landed by MKI1): the partner interfaces best first, each off
 * until its key is set, and a link for every provider.
 */
import { linkVendors } from "@adapters/appointments/links/vendors";

/** Each provider's link and terms page, for the read-only real-site check. */
export function appointmentPages() {
  return linkVendors.map((vendor) => ({
    id: vendor.id,
    link: vendor.link,
    terms: vendor.terms,
  }));
}
