/**
 * Which of the catalogue's apps a person may be offered (ruling CMB10, with the
 * plan's deny-by-default list). Pure: the caller reads the catalogue, the market's status and
 * which of our own connectors can be connected here, and this decides.
 *
 * - Never any app on `neverOffered` (every Google app: Google goes through our own connector
 *   only, under our own narrow scopes), whatever else is set.
 * - An app we have our own adapter for (the catalogue's `ours`) is offered through the catalogue only at a
 *   status in `ownAppsWhileUnavailableAt` (the founders' own testing), and only while our own
 *   connector for it cannot be connected here. Where ours can be, ours is offered and the
 *   catalogue's entry is not.
 * - Any other app only if it is on the reviewed `offered` list, or on `offeredAtInternal` at status
 *   `internal`, the founders' own testing (DCAT1).
 *
 * And how each offered app connects here (CMX5): the service's shared one-tap app only where calls
 * may run on it (the founders' test at `internal`, CMB1a), and a sign-in at the app's own vendor
 * before a key typed on our page, wherever both can be used (the round-2 diagnosis's y4 fold-in,
 * decision SXSF-12): on a hosted deployment our key page opens, and every app with
 * both ways was offered by key, Notion's "API Key" field among them (the acceptance run's 35). A key
 * way that cannot open here (behind a vendor's tunnel, IV3) goes last; a key-only app keeps its
 * key, which then has no address here, and an app left with no way at all is not offered.
 */
import type { AppEntry } from "@core/ports/apps";

export interface OfferRules {
  /** The reviewed list of catalogue apps (`appCatalogue.offered`). */
  readonly offered: readonly string[];
  /** Offered at status `internal` alone (`appCatalogue.offeredAtInternal`, DCAT1). */
  readonly offeredAtInternal: readonly string[];
  /** Statuses where an own-adapter app may come through the catalogue while ours is unavailable. */
  readonly ownAppsWhileUnavailableAt: readonly string[];
  /** Never offered, at any status. */
  readonly neverOffered: readonly string[];
}

/** A way that signs in at the app's own vendor, rather than a key typed on our page. */
const signsIn = (way: AppEntry["connect"][number]) => way !== "key";

export function appsOfferedHere(input: {
  readonly catalogue: readonly AppEntry[];
  readonly rules: OfferRules;
  /** The market's status now, as the effective plane has it. */
  readonly status: string | undefined;
  /** Whether our own connector of that name can be connected for this person here. */
  readonly ownConnectable: (provider: string) => boolean;
  /** Whether our own key page can open here, and whether the shared one-tap app may be used. */
  readonly ways: { readonly keyPage: boolean; readonly sharedApps: boolean };
}): readonly AppEntry[] {
  const { rules } = input;
  const never = new Set(rules.neverOffered);
  const listed = new Set([
    ...rules.offered,
    ...(input.status === "internal" ? rules.offeredAtInternal : []),
  ]);
  const ownAllowed =
    input.status !== undefined &&
    rules.ownAppsWhileUnavailableAt.includes(input.status);
  const opens = (way: AppEntry["connect"][number]) =>
    signsIn(way) || input.ways.keyPage;
  return input.catalogue
    .map((entry): AppEntry => {
      const usable = entry.connect.filter(
        (way) => way !== "oauth-managed" || input.ways.sharedApps
      );
      return {
        ...entry,
        connect: [
          ...usable.filter(signsIn),
          ...usable.filter((way) => !signsIn(way) && opens(way)),
          ...usable.filter((way) => !opens(way)),
        ],
      };
    })
    .filter((entry) => {
      if (never.has(entry.app) || entry.connect.length === 0) return false;
      if (entry.ours !== undefined) {
        return ownAllowed && !input.ownConnectable(entry.ours);
      }
      return listed.has(entry.app);
    });
}
