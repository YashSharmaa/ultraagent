/**
 * `pnpm bookings:doctor`: what each booking route still needs before it books for real (decision
 * BKR11). Per partner, the agreement and its keys by name; per site, the switches the founders
 * hold. It reads only whether each key name is set, never a value, and sends nothing.
 *
 *   pnpm bookings:doctor [--market us]
 */
import { parseArgs } from "node:util";
import controlPlane from "../config/control-plane.ts";
import { bookingDoctor, partnerNeeds } from "../core/bookings/doctor.ts";
import { siteProfiles } from "../core/bookings/sites/profiles.ts";
import { browsingAllowed, domainPolicyFor } from "../core/browser/domains.ts";
import { processEnvironment } from "../shared/environment/process.ts";

const { values } = parseArgs({
  options: { market: { type: "string", default: "us" } },
});
const market = Object.entries(controlPlane.markets).find(
  ([id]) => id === values.market
)?.[1];
const environment = processEnvironment();
const names = new Set(
  partnerNeeds
    .flatMap((needs) => needs.keys)
    .filter((name) => (environment[name] ?? "").trim() !== "")
);
// Each recipe's sites, as the domain table reads them: a site no row names is `allow`.
const allowed = new Set(
  siteProfiles
    .flatMap((profile) => profile.sites)
    .filter((site) =>
      browsingAllowed(
        domainPolicyFor(site, controlPlane.browser.domains, []).policy
      )
    )
);
const lines = bookingDoctor(names, {
  allowed,
  realSiteBrowsing: market?.features.realSiteBrowsing === true,
});
for (const line of lines) {
  process.stdout.write(`${line.ready ? "ready  " : "needs  "} ${line.name}\n`);
  for (const missing of line.missing)
    process.stdout.write(`         - ${missing}\n`);
}
