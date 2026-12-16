/**
 * Which way a booking goes, best first (decision BKR2, and AGR-s2-1 since agents round 2): the
 * place's own AI agent first, where its domain serves a card that verifies or a UCP profile naming
 * one, since the place answers for its own tables there; then a partner's own interface where one that
 * the founders turned on knows the place; the place's website through the browser, by a site
 * recipe, where the market and the domain table let the browser go; a phone call only where the
 * place takes no booking online and its number is its own listed one; and otherwise a link the
 * person finishes. The order is the research round's: a partner interface books about 85% of the
 * time, a browser with our commit gate 55 to 70%, and a call 30 to 50% (2026-11-14 report). Pure.
 */
import type { BusinessAgent } from "../agent-protocols/business";
import type { BookingPartnerPort } from "../ports/booking-partner";
import type { Venue } from "./model";
import type { SiteProfile } from "./sites/profile";

export type RouteChoice =
  /**
   * The place's own AI agent (A2A), asked by `agent_ask` with the person's yes to its exact words:
   * the desk sends nothing on this route, and passes it by.
   */
  | {
      readonly route: "agent";
      readonly domain: string;
      readonly via: BusinessAgent["via"];
    }
  | {
      readonly route: "partner";
      readonly partner: BookingPartnerPort;
      readonly venueId: string;
    }
  | {
      readonly route: "site";
      readonly profile: SiteProfile;
      readonly page: string;
    }
  | { readonly route: "call"; readonly phone: string }
  | { readonly route: "link"; readonly link: string | undefined };

export interface RouteFacts {
  /** The place's own AI agent, verified on its own origin, where one was found and not yet tried. */
  readonly businessAgent?: BusinessAgent | undefined;
  /** Partners turned on in this market, each with the place's id if it knows the place. */
  readonly partners: readonly {
    readonly port: BookingPartnerPort;
    readonly venueId: string | undefined;
  }[];
  /** The site profile for the venue's page, if any. */
  readonly profile: SiteProfile | undefined;
  /** Whether the browser may book on that site in this market now (domain table, real-site rule). */
  readonly siteAllowed: boolean;
  /** Whether a calls adapter is turned on in this market. */
  readonly callsOn: boolean;
  /** The place takes bookings online somewhere, even where we cannot book it for them. */
  readonly onlineBooking: boolean;
  /** The market's country, ISO 3166 alpha-2. */
  readonly country: string;
}

/** Every route that could book this place, best first. The last is always a link or a call. */
export function routesFor(
  venue: Venue,
  facts: RouteFacts
): readonly RouteChoice[] {
  const choices: RouteChoice[] = [];
  if (facts.businessAgent !== undefined) {
    choices.push({ route: "agent", ...facts.businessAgent });
  }
  for (const { port, venueId } of facts.partners) {
    if (venueId !== undefined && port.can.book && port.can.availability) {
      choices.push({ route: "partner", partner: port, venueId });
    }
  }
  if (
    facts.profile !== undefined &&
    venue.page !== undefined &&
    facts.siteAllowed &&
    facts.profile.countries.includes(facts.country.toUpperCase())
  ) {
    choices.push({ route: "site", profile: facts.profile, page: venue.page });
  }
  const online =
    facts.onlineBooking ||
    facts.profile !== undefined ||
    facts.partners.some((one) => one.venueId !== undefined);
  if (!online && facts.callsOn && venue.phone !== undefined) {
    choices.push({ route: "call", phone: venue.phone });
  }
  choices.push({ route: "link", link: venue.page });
  return choices;
}
