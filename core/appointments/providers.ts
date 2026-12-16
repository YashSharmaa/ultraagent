/**
 * Every appointment provider the founders asked for, its routes best first (the route rule: an
 * official or partner API or MCP server, then the person's own account through the browser with a
 * recipe, then a deep link), what switches each on, and a note for counsel (decision APT12). The
 * doctor reads this to name what is missing. Ordered by how many people use them in each market.
 * Facts were read on 2026-11-14. Pure data.
 */
import type { AppointmentCategory } from "../ports/booking/appointments";

export interface ApiRoute {
  readonly kind: "api" | "mcp" | "partner";
  /** Our adapter id, when it is built. */
  readonly adapterId?: string | undefined;
  readonly env?: readonly string[] | undefined;
  readonly auth: string;
  readonly sandbox: string;
  /** Built against a fake of the documented interface, or only recorded. */
  readonly built: boolean;
}

export interface Provider {
  readonly id: string;
  readonly name: string;
  readonly category: AppointmentCategory;
  readonly countries: readonly string[];
  readonly api?: ApiRoute | undefined;
  /** The site profile in `sites.ts`, for the person's own account. */
  readonly site?: string | undefined;
  /** The link adapter, which every provider has. */
  readonly link: string;
  /** What the founders do to switch its best route on. */
  readonly founders: string;
  /** For counsel: what its terms say of automated use of a person's own account. Its terms page is its link vendor's. */
  readonly terms: string;
}

export const appointmentProviders: readonly Provider[] = [
  {
    id: "zocdoc",
    name: "Zocdoc",
    category: "health",
    countries: ["US"],
    api: {
      kind: "partner",
      adapterId: "zocdoc",
      env: ["ZOCDOC_ACCESS_TOKEN"],
      auth: "Bearer token issued to a Zocdoc Developer Partner (an MCP server is offered too)",
      sandbox: "api-developer-sandbox.zocdoc.com",
      built: true,
    },
    site: "zocdoc-site",
    link: "zocdoc-link",
    founders:
      "Register as a Zocdoc Developer Partner (zocdoc.com/business/welcome-agents), name a human contact, add ZOCDOC_ACCESS_TOKEN.",
    terms:
      "Its agent page asks explicit patient consent before booking, changing or cancelling, and forbids training on or republishing its data. Automated use of a patient's own account is not addressed there; read its Terms of Use and Acceptable Use Policy. The API route is the sanctioned one; the browser route stays off.",
  },
  {
    id: "hotdoc",
    name: "HotDoc",
    category: "health",
    countries: ["AU"],
    api: {
      kind: "partner",
      auth: "Healthdirect NHSD Provider Appointments API onboarding (HotDoc is a certified booking platform); no public HotDoc API",
      sandbox: "NHSD integrator test environment, by registration",
      built: false,
    },
    site: "hotdoc-site",
    link: "hotdoc-link",
    founders:
      "Ask HotDoc for partner access, or register with Healthdirect's NHSD integration hub for the Provider Appointments API (onboarding pack, test environment form).",
    terms:
      "No public developer terms. Automated use of a patient's own account: counsel to read HotDoc's terms of use.",
  },
  {
    id: "healthengine",
    name: "HealthEngine",
    category: "health",
    countries: ["AU"],
    api: {
      kind: "partner",
      auth: "Healthdirect NHSD Provider Appointments API onboarding (HealthEngine is a certified booking platform); no public HealthEngine API",
      sandbox: "NHSD integrator test environment, by registration",
      built: false,
    },
    site: "healthengine-site",
    link: "healthengine-link",
    founders:
      "Ask HealthEngine for partner access, or the Healthdirect NHSD route as for HotDoc.",
    terms:
      "No public developer terms. Counsel to read its terms on automated access; note its 2020 Federal Court penalty over patient data and reviews when deciding how far to rely on it.",
  },
  {
    id: "practo",
    name: "Practo",
    category: "health",
    countries: ["IN"],
    api: {
      kind: "partner",
      auth: "Partner access by request to Practo (no public documentation found)",
      sandbox: "none published",
      built: false,
    },
    site: "practo-site",
    link: "practo-link",
    founders:
      "Write to Practo's partnerships team for a booking API; until then the link and the person's own account.",
    terms:
      "Counsel to read Practo's terms on automated access. Sign-in is by a one-time code, which the browser always hands to the person.",
  },
  {
    id: "apollo247",
    name: "Apollo 24|7",
    category: "health",
    countries: ["IN"],
    site: "apollo247-site",
    link: "apollo247-link",
    founders:
      "No public or partner API found; ask Apollo HealthCo for one. Until then the link and the person's own account.",
    terms:
      "Counsel to read its terms on automated access. Payment at booking is the norm, so the deposit rule applies to every booking.",
  },
  {
    id: "fresha",
    name: "Fresha",
    category: "beauty",
    countries: ["US", "AU", "IN"],
    api: {
      kind: "mcp",
      auth: "Fresha's public MCP server (mcp.fresha.com/mcp, third-party listing) asks the person to sign in; booking finishes on Fresha",
      sandbox: "none",
      built: false,
    },
    site: "fresha-site",
    link: "fresha-link",
    founders:
      "Confirm the MCP endpoint with Fresha and whether third-party agents may use it; it would come in through the connector port, as the person's own sign-in.",
    terms:
      "Fresha's partner terms cover its embeddable widget. Counsel to read its customer terms on automated booking.",
  },
  {
    id: "booksy",
    name: "Booksy",
    category: "beauty",
    countries: ["US"],
    api: {
      kind: "partner",
      auth: "Partner REST API: RSA key pair, an RS256 JWT exchanged for a five-minute token; docs behind partner access",
      sandbox: "separate sandbox keys, by partner access",
      built: false,
    },
    site: "booksy-site",
    link: "booksy-link",
    founders:
      "Apply to Booksy for partner access (docs.booksy.com); then the adapter is built against its sandbox.",
    terms: "Counsel to read its customer terms on automated booking.",
  },
  {
    id: "vagaro",
    name: "Vagaro",
    category: "beauty",
    countries: ["US", "AU"],
    api: {
      kind: "partner",
      auth: "Vagaro's API is for a business's own account (client id and secret from its settings), not for a consumer's agent",
      sandbox: "none published",
      built: false,
    },
    site: "vagaro-site",
    link: "vagaro-link",
    founders:
      "Nothing to sign for a consumer route; a business that wants us can grant its own API access later.",
    terms: "Counsel to read its customer terms on automated booking.",
  },
  {
    id: "mindbody",
    name: "Mindbody",
    category: "wellness",
    countries: ["US", "AU"],
    api: {
      kind: "api",
      adapterId: "mindbody",
      env: ["MINDBODY_API_KEY", "MINDBODY_USER_TOKEN"],
      auth: "Api-Key and SiteId headers, a user token; each business activates our source",
      sandbox: "site -99, reset nightly",
      built: true,
    },
    site: "mindbody-site",
    link: "mindbody-link",
    founders:
      "Open a Mindbody developer account, add MINDBODY_API_KEY and a user token; each studio activates us.",
    terms:
      "The API is the sanctioned route per business. Counsel to read its consumer terms on automated booking.",
  },
  {
    id: "square-appointments",
    name: "Square Appointments",
    category: "beauty",
    countries: ["US", "AU"],
    api: {
      kind: "api",
      adapterId: "square-appointments",
      env: ["SQUARE_APPOINTMENTS_ACCESS_TOKEN"],
      auth: "OAuth: each seller authorises our app with buyer-level appointment permissions",
      sandbox: "connect.squareupsandbox.com",
      built: true,
    },
    site: "square-appointments-site",
    link: "square-appointments-link",
    founders:
      "Create a Square developer app, add the sandbox token; for real sellers, each one authorises the app by OAuth.",
    terms:
      "Square's developer terms govern the API. The seller's own booking page is public; counsel to read its terms on automated booking.",
  },
  {
    id: "timely",
    name: "Timely",
    category: "beauty",
    countries: ["AU"],
    site: "timely-site",
    link: "timely-link",
    founders:
      "No public API found; ask Timely (help@gettimely.com) for partner access.",
    terms: "Counsel to read its terms on automated booking.",
  },
  {
    id: "urban-company",
    name: "Urban Company",
    category: "home",
    countries: ["IN"],
    site: "urban-company-site",
    link: "urban-company-link",
    founders: "No public or partner API found; ask Urban Company for one.",
    terms:
      "Counsel to read its terms on automated access. Sign-in is by a one-time code, always handed to the person.",
  },
  {
    id: "airtasker",
    name: "Airtasker",
    category: "home",
    countries: ["AU"],
    site: "airtasker-site",
    link: "airtasker-link",
    founders: "No public API found; ask Airtasker for partner access.",
    terms:
      "Counsel to read its community guidelines and terms on automated posting.",
  },
  {
    id: "hipages",
    name: "hipages",
    category: "home",
    countries: ["AU"],
    site: "hipages-site",
    link: "hipages-link",
    founders: "No public API found; ask hipages for partner access.",
    terms: "Counsel to read its terms on automated job posting.",
  },
  {
    id: "thumbtack",
    name: "Thumbtack",
    category: "home",
    countries: ["US"],
    api: {
      kind: "partner",
      auth: "Partner API v4, OAuth 2.0 credentials by approval (pro search, requests, on-demand booking); no public sandbox",
      sandbox: "none published",
      built: false,
    },
    site: "thumbtack-site",
    link: "thumbtack-link",
    founders:
      "Request demand-side access (developers.thumbtack.com, Request Access); ask for booking scopes and a sandbox.",
    terms:
      "Its own guidance sends users without API access to Thumbtack.com to book. Counsel to read its terms on automated use of an account.",
  },
  {
    id: "taskrabbit",
    name: "Taskrabbit",
    category: "home",
    countries: ["US"],
    api: {
      kind: "partner",
      auth: "Partner API (estimate, availability, catalog, book, retrieve, reschedule, cancel), by partner approval",
      sandbox: "by partner approval",
      built: false,
    },
    site: "taskrabbit-site",
    link: "taskrabbit-link",
    founders:
      "Apply through developer.taskrabbit.com for the Home Services API; its docs say it is still rolling out to partners.",
    terms: "Counsel to read its terms on automated booking.",
  },
  {
    id: "angi",
    name: "Angi",
    category: "home",
    countries: ["US"],
    site: "angi-site",
    link: "angi-link",
    founders:
      "No consumer API: Angi's integrations push leads to a pro's CRM. Nothing to sign.",
    terms: "Counsel to read its terms on automated requests.",
  },
  {
    id: "reserve-with-google",
    name: "Reserve with Google (appointments)",
    category: "beauty",
    countries: ["US", "AU", "IN"],
    api: {
      kind: "partner",
      auth: "Actions Center is merchant-side: Google calls a booking partner's server. No interface for a consumer's agent",
      sandbox: "not applicable",
      built: false,
    },
    link: "reserve-with-google-link",
    founders:
      "Nothing to sign. A place's Maps page shows Book online where it takes bookings through Google; its booking partner's site is then the route.",
    terms:
      "Google's booking flow sits inside Maps; the browser does not drive it. The link only.",
  },
];

/** What the doctor says is missing for each provider, given the variables that are set. */
export function appointmentDoctor(
  env: Readonly<Record<string, string | undefined>>
) {
  return appointmentProviders.map((provider) => {
    const api = provider.api;
    const missing = api?.built
      ? (api.env ?? []).filter((name) => !env[name]?.trim())
      : [];
    const best =
      api?.built && missing.length === 0
        ? "api"
        : provider.site
          ? "site"
          : "link";
    return {
      id: provider.id,
      best,
      missing,
      todo: api?.built && missing.length === 0 ? undefined : provider.founders,
    };
  });
}
