/**
 * Every appointment provider's own page, opened on the person's phone with the service and the
 * place filled in where its address takes them, so they finish with a tap (decision APT11). Each
 * is a vendor of its own with a declaration of its own; nothing is sent from here. The addresses
 * were opened read-only on 2026-11-14 by `scripts/appointments-anchors.ts`, one request each.
 */
import type { AppointmentQuery } from "@core/ports/booking/appointments";

export interface LinkVendor {
  readonly id: string;
  readonly name: string;
  readonly legalEntity: string;
  readonly jurisdiction: string;
  /** ISO 3166 alpha-2 markets where it takes bookings. */
  readonly countries: readonly string[];
  readonly link: (query: AppointmentQuery) => string;
  /** Where the link's shape is documented or was read. */
  readonly evidence: string;
  /** Its terms page, for counsel and the read-only check. */
  readonly terms: string;
}

const slug = (words: string) =>
  words
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

const withParams = (
  base: string,
  params: Record<string, string | undefined>
) => {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  return url.href;
};

/** Booksy's own category slugs, by the words people use. */
const booksyCategories: readonly (readonly [RegExp, string])[] = [
  [/barber|beard|fade/iu, "barber-shop"],
  [/nail|mani|pedi/iu, "nail-salon"],
  [/hair|cut|colou?r|blow/iu, "hair-salon"],
  [/massage/iu, "massage"],
  [/brow|lash/iu, "eyebrows-lashes"],
];

const place = (query: AppointmentQuery) =>
  [query.provider ?? query.service, query.near].filter(Boolean).join(" ");

/** Google Maps' documented, keyless search URL: a place's page shows "Book online" where it takes bookings through Google. */
const mapsLink = (query: AppointmentQuery) =>
  withParams("https://www.google.com/maps/search/", {
    api: "1",
    query: place(query),
  });

export const linkVendors: readonly LinkVendor[] = [
  {
    id: "zocdoc-link",
    name: "Zocdoc",
    legalEntity: "Zocdoc, Inc.",
    jurisdiction: "US",
    countries: ["US"],
    link: (query) =>
      withParams("https://www.zocdoc.com/search", {
        address: query.near,
        search_query: query.provider ?? query.service,
      }),
    evidence: "https://www.zocdoc.com/business/welcome-agents.md",
    terms: "https://www.zocdoc.com/about/terms",
  },
  {
    id: "hotdoc-link",
    name: "HotDoc",
    legalEntity: "HotDoc Pty Ltd",
    jurisdiction: "AU",
    countries: ["AU"],
    link: (query) =>
      withParams("https://www.hotdoc.com.au/search", {
        in: query.near,
        purpose: query.service,
      }),
    evidence: "https://www.hotdoc.com.au/",
    terms: "https://practices.hotdoc.com.au/?p=15770",
  },
  {
    id: "healthengine-link",
    name: "HealthEngine",
    legalEntity: "HealthEngine Pty Ltd",
    jurisdiction: "AU",
    countries: ["AU"],
    link: (query) =>
      withParams("https://healthengine.com.au/search", {
        q: query.provider ?? query.service,
        location: query.near,
      }),
    evidence: "https://healthengine.com.au/",
    terms: "https://healthengine.com.au/terms",
  },
  {
    id: "practo-link",
    name: "Practo",
    legalEntity: "Practo Technologies Private Limited",
    jurisdiction: "IN",
    countries: ["IN"],
    link: (query) =>
      `https://www.practo.com/${slug(query.near ?? "bangalore")}/${slug(query.service)}`,
    evidence: "https://www.practo.com/",
    terms: "https://www.practo.com/company/terms",
  },
  {
    id: "apollo247-link",
    name: "Apollo 24|7",
    legalEntity: "Apollo HealthCo Limited",
    jurisdiction: "IN",
    countries: ["IN"],
    link: (query) =>
      `https://www.apollo247.com/specialties/${slug(query.service)}`,
    evidence: "https://www.apollo247.com/",
    terms: "https://www.apollo247.com/terms",
  },
  {
    id: "fresha-link",
    name: "Fresha",
    legalEntity: "Fresha.com SV Ltd",
    jurisdiction: "GB",
    countries: ["US", "AU", "IN"],
    link: (query) =>
      withParams("https://www.fresha.com/search", {
        query: query.provider ?? query.service,
        location: query.near,
      }),
    evidence: "https://www.fresha.com/",
    terms: "https://terms.fresha.com/",
  },
  {
    id: "booksy-link",
    name: "Booksy",
    legalEntity: "Booksy Inc.",
    jurisdiction: "US",
    countries: ["US"],
    // Booksy's search pages are by category; a service with none of its own opens its home search.
    link: (query) => {
      const category = booksyCategories.find(([words]) =>
        words.test(query.service)
      )?.[1];
      return category
        ? `https://booksy.com/en-us/s/${category}`
        : "https://booksy.com/en-us/";
    },
    evidence: "https://booksy.com/en-us/",
    terms: "https://booksy.com/en-us/p/terms",
  },
  {
    id: "vagaro-link",
    name: "Vagaro",
    legalEntity: "Vagaro, Inc.",
    jurisdiction: "US",
    countries: ["US", "AU"],
    link: (query) =>
      `https://www.vagaro.com/listings/${slug(query.service)}${query.near ? `/${slug(query.near)}` : ""}`,
    evidence: "https://www.vagaro.com/",
    terms: "https://vagaro.com/pro/user-agreement",
  },
  {
    id: "mindbody-link",
    name: "Mindbody",
    legalEntity: "Mindbody, Inc.",
    jurisdiction: "US",
    countries: ["US", "AU"],
    link: (query) =>
      withParams("https://www.mindbodyonline.com/explore/search", {
        q: query.provider ?? query.service,
        location: query.near,
      }),
    evidence: "https://www.mindbodyonline.com/explore",
    terms: "https://company.mindbodyonline.com/legal/terms-of-service",
  },
  {
    id: "square-appointments-link",
    name: "Square Appointments",
    legalEntity: "Block, Inc.",
    jurisdiction: "US",
    countries: ["US", "AU"],
    // No marketplace: each seller has its own booking page, which its Maps listing links to.
    link: mapsLink,
    evidence:
      "https://developers.google.com/maps/documentation/urls/get-started",
    terms: "https://squareup.com/legal/general/developers",
  },
  {
    id: "timely-link",
    name: "Timely",
    legalEntity: "Timely Limited",
    jurisdiction: "NZ",
    countries: ["AU"],
    // No marketplace: each business has its own Timely booking page, linked from its listing.
    link: mapsLink,
    evidence:
      "https://developers.google.com/maps/documentation/urls/get-started",
    terms: "https://www.gettimely.com/terms/",
  },
  {
    id: "urban-company-link",
    name: "Urban Company",
    legalEntity: "Urban Company Limited",
    jurisdiction: "IN",
    countries: ["IN"],
    link: (query) =>
      `https://www.urbancompany.com/${slug(query.near ?? "bangalore")}`,
    evidence: "https://www.urbancompany.com/",
    terms: "https://www.urbancompany.com/terms",
  },
  {
    id: "airtasker-link",
    name: "Airtasker",
    legalEntity: "Airtasker Limited",
    jurisdiction: "AU",
    countries: ["AU"],
    // Airtasker's post-a-task page; its pages answered 403 to a scripted read on 2026-11-14.
    link: (query) =>
      withParams("https://www.airtasker.com/au/post-a-task/", {
        title: query.service,
      }),
    evidence: "https://www.airtasker.com/",
    terms: "https://www.airtasker.com/terms/",
  },
  {
    id: "hipages-link",
    name: "hipages",
    legalEntity: "hipages Group Holdings Ltd",
    jurisdiction: "AU",
    countries: ["AU"],
    link: (query) => `https://hipages.com.au/find/${slug(query.service)}`,
    evidence: "https://hipages.com.au/",
    terms: "https://hipages.com.au/terms",
  },
  {
    id: "thumbtack-link",
    name: "Thumbtack",
    legalEntity: "Thumbtack, Inc.",
    jurisdiction: "US",
    countries: ["US"],
    link: (query) =>
      withParams("https://www.thumbtack.com/search/", {
        search_query: query.service,
        zip_code: query.near,
      }),
    evidence: "https://www.thumbtack.com/",
    terms: "https://www.thumbtack.com/terms/",
  },
  {
    id: "taskrabbit-link",
    name: "Taskrabbit",
    legalEntity: "Taskrabbit, Inc.",
    jurisdiction: "US",
    countries: ["US"],
    link: () => "https://www.taskrabbit.com/services",
    evidence: "https://www.taskrabbit.com/",
    terms: "https://www.taskrabbit.com/terms",
  },
  {
    id: "angi-link",
    name: "Angi",
    legalEntity: "Angi Inc.",
    jurisdiction: "US",
    countries: ["US"],
    link: (query) => `https://www.angi.com/nearme/${slug(query.service)}/`,
    evidence: "https://www.angi.com/",
    terms: "https://www.angi.com/companylist/terms.htm",
  },
  {
    id: "reserve-with-google-link",
    name: "Google Maps",
    legalEntity: "Google LLC",
    jurisdiction: "US",
    countries: ["US", "AU", "IN"],
    // Reserve with Google's appointment side is reached on the place's Maps page ("Book online").
    link: mapsLink,
    evidence:
      "https://developers.google.com/maps/documentation/urls/get-started",
    terms: "https://policies.google.com/terms",
  },
];
