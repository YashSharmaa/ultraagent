/**
 * Where a browser may go on someone's behalf, by site. The table is in the control plane, and a
 * site the browser was stopped at by the site itself is held here too, so the next job does not
 * walk into the same wall. A site nobody listed is `allow`, and every other rule still applies.
 *
 * These are readings of each site's terms and of the law around them, for counsel, and not a
 * statement that anything is permitted.
 */
import { z } from "zod";

const domainPolicies = [
  "allow",
  "deep_link_only",
  "human_only",
  "blocked",
] as const;
export const domainPolicySchema = z.enum(domainPolicies);
export type DomainPolicy = z.infer<typeof domainPolicySchema>;

/** A host as a table keys it: lower case, no port, no trailing dot, and no `www.`. */
export const domainKeySchema = z
  .string()
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u);

/** How strict each is, so the stricter of two always wins. */
function rank(policy: DomainPolicy) {
  return domainPolicies.indexOf(policy);
}

export function stricterOf(left: DomainPolicy, right: DomainPolicy) {
  return rank(left) >= rank(right) ? left : right;
}

function normalHost(host: string) {
  return host
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "")
    .replace(/^www\./u, "");
}

export function hostOfAddress(address: string) {
  try {
    return normalHost(new URL(address).hostname);
  } catch {
    return undefined;
  }
}

/**
 * Second-level suffixes under which a site is the label before them, so `bbc.co.uk` and
 * `example.com.au` are one site each. A hand list, not the Public Suffix List, whose data is
 * MPL-2.0 (outside MIT, Apache and BSD, so it waits on counsel).
 *
 * A suffix missed here is not harmless (audit of wave 3c, VA2): it merges every registrant under
 * it into one site, and one site is what trusts a redirect (RS1), a write heard as the page's own
 * (AV1), the per-site budget (IW1), a recipe's scope, a yes to share details and `bookAt`. So the
 * launch markets' second levels are listed in full, and under any two-letter country code a
 * generic second level (`com`, `co`, `gov`, `edu`, `ac` and the like) is a suffix too. Splitting
 * too finely only makes two hosts of one registrant look like two sites, which is the strict side.
 */
const twoLevelSuffixes: ReadonlySet<string> = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "ltd.uk",
  "plc.uk",
  "net.uk",
  "sch.uk",
  "nhs.uk",
  "police.uk",
  // Australia: every second level the registry opens or reserves.
  "com.au",
  "net.au",
  "org.au",
  "gov.au",
  "edu.au",
  "asn.au",
  "id.au",
  "csiro.au",
  // India: every second level of .in.
  "co.in",
  "net.in",
  "org.in",
  "gov.in",
  "ac.in",
  "edu.in",
  "res.in",
  "nic.in",
  "ind.in",
  "firm.in",
  "gen.in",
  "mil.in",
  // The levels the Reserve Bank opened for banks and other financial firms, each its own site.
  "bank.in",
  "fin.in",
  // Canada: the provinces and territories, and the federal government.
  "ab.ca",
  "bc.ca",
  "mb.ca",
  "nb.ca",
  "nf.ca",
  "nl.ca",
  "ns.ca",
  "nt.ca",
  "nu.ca",
  "on.ca",
  "pe.ca",
  "qc.ca",
  "sk.ca",
  "yk.ca",
  "gc.ca",
  // The United States: federal and military levels under .us are rare, the states are not.
  "fed.us",
  "co.jp",
  "ne.jp",
  "or.jp",
  "ac.jp",
  "go.jp",
  "co.kr",
  "or.kr",
  "com.br",
  "com.mx",
  "com.tr",
  "com.sg",
  "co.nz",
  "co.za",
  "com.cn",
  "com.hk",
]);

/**
 * Generic second levels that registries under two-letter country codes use for open or public
 * registration: `com.ng`, `gov.bd`, `edu.pk`, `co.ke`. Under a ccTLD these are always suffixes.
 */
const genericSecondLevels: ReadonlySet<string> = new Set([
  "com",
  "co",
  "net",
  "org",
  "gov",
  "gob",
  "gouv",
  "govt",
  "edu",
  "ac",
  "mil",
  "nic",
  "or",
  "ne",
  "go",
  "sch",
  "res",
  "ltd",
  "plc",
  "nom",
  "info",
  "biz",
]);

/** The states and DC under `.us`, where `<state>.us` is a suffix. */
const usStates =
  /^(?:a[klrsz]|c[aot]|d[ce]|fl|ga|hi|i[adln]|k[sy]|la|m[adeinost]|n[cdehjmvy]|o[hkr]|pa|ri|s[cd]|t[nx]|ut|v[at]|w[aivy])$/u;

/** Whether the last two labels are a second-level suffix. */
function twoLevel(second: string, top: string) {
  if (twoLevelSuffixes.has(`${second}.${top}`)) return true;
  if (top === "us") return usStates.test(second);
  return /^[a-z]{2}$/u.test(top) && genericSecondLevels.has(second);
}

/** The site a host belongs to, for the rule that one job stays on one site. */
export function siteOf(host: string) {
  const name = normalHost(host);
  // An address is its own site: it has no name to share with anything.
  if (/^[\d.]+$/u.test(name) || name.includes(":")) return name;
  const labels = name.split(".");
  if (labels.length <= 2) return labels.join(".");
  const [second = "", top = ""] = labels.slice(-2);
  return twoLevel(second, top)
    ? labels.slice(-3).join(".")
    : labels.slice(-2).join(".");
}

/** The most characters of a site's name said back to the worker in our words (BW46). */
export const sayableSiteChars = 24;

/**
 * A site's name as our words say it back to the worker (BW46): its registrable domain alone
 * (`siteOf`), never the rest of the host, and where that is longer than `sayableSiteChars`, its
 * first label cut short and marked so. A host is the page's own choice of up to 253 characters, so
 * a long one is the page's words, and those reach the model only through the screen.
 */
export function sayableSite(host: string) {
  const site = siteOf(host);
  if (site.length <= sayableSiteChars) return site;
  const dot = site.indexOf(".");
  const rest = dot === -1 ? "" : site.slice(dot);
  const label = dot === -1 ? site : site.slice(0, dot);
  const keep = Math.max(1, sayableSiteChars - rest.length - 1);
  return `${label.slice(0, keep)}…${rest}`;
}

/**
 * Hosting suffixes where one name is a stranger to the next: `alice.github.io` is not
 * `bob.github.io`. `siteOf` treats them as one site, which suits its one-site rule and would
 * loosen a redirect rule, so under these the site is the whole host.
 */
const sharedHostingSuffixes: readonly string[] = [
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "netlify.app",
  "herokuapp.com",
  "web.app",
  "firebaseapp.com",
  "appspot.com",
  "blogspot.com",
  "wordpress.com",
  "azurewebsites.net",
  "cloudfront.net",
  "amazonaws.com",
  "onrender.com",
  "fly.dev",
  "glitch.me",
  "substack.com",
  "medium.com",
  "notion.site",
  "wixsite.com",
  "squarespace.com",
  "myshopify.com",
];

/**
 * The site a host is, where a stranger on the same shared hosting name must not count as the same
 * site: `alice.github.io` is not `bob.github.io`. Under a shared hosting suffix the site is the
 * whole host; anywhere else it is `siteOf`'s. For a secret saved for one site (cold audit 144).
 */
export function ownSiteOf(host: string) {
  const name = normalHost(host);
  if (
    sharedHostingSuffixes.some(
      (suffix) => name === suffix || name.endsWith(`.${suffix}`)
    )
  ) {
    return name;
  }
  return siteOf(name);
}

export interface DomainVerdict {
  readonly policy: DomainPolicy;
  /** The table entry or the stop that decided it, when one did. */
  readonly matched?: string | undefined;
  readonly from?: "table" | "stop" | undefined;
}

/**
 * What a host gets, from the table and from the stops: the strictest entry that covers it, where
 * an entry covers itself and every name beneath it.
 */
export function domainPolicyFor(
  host: string,
  table: Readonly<Record<string, DomainPolicy>>,
  stops: readonly { readonly domain: string; readonly policy: DomainPolicy }[]
): DomainVerdict {
  const name = normalHost(host);
  const covers = (key: string) => name === key || name.endsWith(`.${key}`);
  let verdict: DomainVerdict = { policy: "allow" };
  for (const [key, policy] of Object.entries(table)) {
    if (covers(key) && rank(policy) > rank(verdict.policy)) {
      verdict = { policy, matched: key, from: "table" };
    }
  }
  for (const stop of stops) {
    if (covers(stop.domain) && rank(stop.policy) > rank(verdict.policy)) {
      verdict = { policy: stop.policy, matched: stop.domain, from: "stop" };
    }
  }
  return verdict;
}

/** What the browser does there. A deep link is handed to the person, who goes themselves. */
export function browsingAllowed(policy: DomainPolicy) {
  return policy === "allow";
}

/**
 * The sites a table search in this market starts on (C3): the file's own list for it, less any the
 * domain table or its stops keep the browser off, so a job is never told to start on a site that
 * hands back only a link, as the browser was told to start on Zomato's listing (18).
 */
export function tableListingsFor(
  browser: {
    readonly tableListings: Readonly<Record<string, readonly string[]>>;
    readonly domains: Readonly<Record<string, DomainPolicy>>;
    readonly stops: readonly {
      readonly domain: string;
      readonly policy: DomainPolicy;
    }[];
  },
  market: string
): readonly string[] {
  const listed = Object.hasOwn(browser.tableListings, market)
    ? (browser.tableListings[market] ?? [])
    : [];
  return listed.filter((site) =>
    browsingAllowed(
      domainPolicyFor(site, browser.domains, browser.stops).policy
    )
  );
}

/**
 * Sites nothing automated opens or reads, whatever a table or a row says: LinkedIn, whose terms bar
 * bots, until the founders confirm N21 (8G; decisions IV11 and XD3). The file's table holds them as
 * `blocked` too; confirming N21 is a reviewed change to this list, never a row.
 */
const neverAutomated = {
  "linkedin.com": "blocked",
  "lnkd.in": "blocked",
} as const satisfies Readonly<Record<string, DomainPolicy>>;

/** The site table as a read sees it: the file's entries and the stops sites put us on. */
export interface SiteTable {
  readonly domains: Readonly<Record<string, DomainPolicy>>;
  readonly stops: readonly {
    readonly domain: string;
    readonly policy: DomainPolicy;
  }[];
}

/**
 * Why nothing automated may read this address (a fetch, a watch's look, a worker's or an
 * automation's read), or nothing when it may: `blocked`, the table's word for a site whose terms
 * bar any automation. `deep_link_only` and `human_only` are about doing, not finding: a site that
 * turned our browser away, or one whose booking is theirs to do, is still read as a page. An
 * address with no host is not decided here.
 */
export function readHeldBack(
  address: string,
  sites?: SiteTable
): DomainVerdict | undefined {
  const host = hostOfAddress(address);
  if (!host) return undefined;
  const verdict = domainPolicyFor(
    host,
    { ...sites?.domains, ...neverAutomated },
    sites?.stops ?? []
  );
  return verdict.policy === "blocked" ? verdict : undefined;
}
