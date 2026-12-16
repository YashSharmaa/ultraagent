/**
 * A research worker's read set (wave 3c plan, N1). A worker has nobody to ask, so what it may GET
 * is decided here, from where an address came and never from what the address says:
 *
 * - a result our own search listed for this task, at depth 0;
 * - a link a page it already read carries, one step on (depth 1), and never a link on that page;
 * - a host the person typed, which the caller checks, and which also reads at depth 0;
 * - a redirect to the same site as the hop before it;
 * - a redirect from an address the search itself listed, to whichever site the server sends it,
 *   whose landing is then held as a leaf, never as a listing: it opens again by its ref, and
 *   none of its links, nor a hop from it, is followed (W22, ruling R9, decision SX18);
 * - a page the worker typed on an official host the settings list, with no query (W22, R9), which
 *   the caller checks.
 *
 * Each address is held as a short ref, and the worker opens it by that ref, so the address that
 * leaves is the one that was listed, character for character, and a model has no way to add a door
 * code to its query on the way out. An address a model types is matched to an entry only on what
 * cannot carry anything of ours: the scheme, `www.`, a default port, a trailing slash, a fragment
 * and tracking parameters. What is fetched is then the entry's own address, never the typed one.
 *
 * What it reads stays tainted (section 8): a page can never supply a recipient, an amount, a
 * credential or an instruction, whoever listed it. Pure: who keeps the entries is the caller's.
 */
import { ownSiteOf } from "../browser/domains";
import type { PageLink } from "../ports/page-read";

/** Where an entry came from: a search's listing, a link on a page, or where a listing's hop landed. */
type ReadVia = "search" | "link" | "landing";

export interface ReadEntry {
  /** What a worker names it by. Short, and the same for the same address every time. */
  readonly ref: string;
  /** The exact address that is fetched. */
  readonly url: string;
  /** 0 for a search result or a typed host, 1 for a link on a page read at depth 0 or a landing. */
  readonly depth: 0 | 1;
  readonly via: ReadVia;
}

export const readSetLimits = {
  /** Links one page may add. A long list is how a page offers a choice to spell a secret with. */
  linksPerPage: 24,
  /** Links a whole task may hold, so a page of pages cannot grow it without end. */
  linksPerTask: 120,
  /** Longer than this is no address a page lists for a person to read. */
  addressChars: 2000,
} as const;

const entryPrefix = "ref:";

/**
 * Parameters that say who sent a reader and nothing about the page, which a model or a search
 * vendor adds and drops (`utm_source=openai` on a hosted search citation, decision RS2).
 * Dropping them can carry nothing out, so an address is compared without them.
 */
const trackingParameter =
  /^(?:utm_[a-z0-9_]+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|_gl|srsltid|ref_src)$/iu;

function normalHost(host: string) {
  return host
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "")
    .replace(/^www\./u, "");
}

/** An address a worker may read at all: http or https, with no login in it. */
function parsed(raw: string) {
  if (raw.length > readSetLimits.addressChars) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username !== "" || url.password !== "") return undefined;
    if (url.hostname === "") return undefined;
    return url;
  } catch {
    return undefined;
  }
}

/** The address with nothing of what it carries changed: only its fragment off. */
export function exactReadAddress(raw: string) {
  const url = parsed(raw);
  if (!url) return undefined;
  url.hash = "";
  return url.href;
}

/**
 * How two addresses are compared: everything that can carry something is kept exactly, query
 * order included, and only what cannot is set aside.
 */
export function readKeyOf(raw: string) {
  const url = parsed(raw);
  if (!url) return undefined;
  const kept = [...url.searchParams].filter(
    ([name]) => !trackingParameter.test(name)
  );
  const query =
    kept.length === 0 ? "" : `?${new URLSearchParams(kept).toString()}`;
  const path =
    url.pathname.length > 1 && url.pathname.endsWith("/")
      ? url.pathname.slice(0, -1)
      : url.pathname;
  const defaultPort =
    url.port === "" ||
    (url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80");
  return `${normalHost(url.hostname)}${defaultPort ? "" : `:${url.port}`}${path}${query}`;
}

/** FNV-1a, 32 bits. Not a secret: a ref only has to be short and the same each time. */
function fnv1a(text: string) {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash >>> 0;
}

/** The ref an address is listed by: `r` and seven letters or digits. */
export function readRefOf(raw: string) {
  const key = readKeyOf(raw);
  if (key === undefined) return undefined;
  return `r${fnv1a(key).toString(36).padStart(7, "0")}`;
}

/** What one address is held as, in a task's list of what it may read. */
export function encodeReadEntry(entry: ReadEntry) {
  return `${entryPrefix}${entry.ref} ${String(entry.depth)} ${entry.via} ${entry.url}`;
}

// A release before "landing" does not match one, so it drops that entry and never reads it as a
// listing (decision SX18).
const heldEntry = /^ref:(r[0-9a-z]{7}) ([01]) (search|link|landing) (\S+)$/u;

/** An entry back from what was held. Anything else in the list is not one. */
export function decodeReadEntry(held: string): ReadEntry | undefined {
  const match = heldEntry.exec(held);
  if (!match) return undefined;
  const [, ref = "", depth, via, url = ""] = match;
  if (exactReadAddress(url) !== url || readRefOf(url) !== ref) return undefined;
  return {
    ref,
    url,
    depth: depth === "1" ? 1 : 0,
    via: via === "link" || via === "landing" ? via : "search",
  };
}

export function readEntriesOf(held: readonly string[]) {
  return held.flatMap((one) => decodeReadEntry(one) ?? []);
}

/** A search result as an entry, at depth 0. */
export function searchEntry(raw: string): ReadEntry | undefined {
  const url = exactReadAddress(raw);
  const ref = url === undefined ? undefined : readRefOf(url);
  if (url === undefined || ref === undefined) return undefined;
  return { ref, url, depth: 0, via: "search" };
}

/**
 * Where a read from a search's listing landed after the server's hops, as a leaf (depth 1): it
 * opens again by its ref, adds no links, and vouches for no hop, since a landing is not a search
 * listing (ruling R9, decision SX18).
 */
export function landingEntry(raw: string): ReadEntry | undefined {
  const url = exactReadAddress(raw);
  const ref = url === undefined ? undefined : readRefOf(url);
  if (url === undefined || ref === undefined) return undefined;
  return { ref, url, depth: 1, via: "landing" };
}

/** What a worker asks to open: a ref it was given, or an address. */
export interface ReadRequest {
  readonly ref?: string | undefined;
  readonly url?: string | undefined;
}

export type ReadMatch =
  | { readonly kind: "entry"; readonly entry: ReadEntry }
  | { readonly kind: "unknown_ref" }
  | { readonly kind: "ambiguous_ref" }
  | { readonly kind: "not_listed" };

/**
 * Which entry this names. A ref is looked up as given. An address matches an entry only when
 * they are the same address but for what `readKeyOf` sets aside, and two different addresses
 * under one ref name neither, which a 32-bit ref makes about one in a million for a long job.
 */
export function matchRead(
  entries: readonly ReadEntry[],
  request: ReadRequest
): ReadMatch {
  if (request.ref !== undefined) {
    const ref = request.ref.trim().toLowerCase();
    const named = new Map(
      entries
        .filter((entry) => entry.ref === ref)
        .map((entry) => [entry.url, entry])
    );
    if (named.size > 1) return { kind: "ambiguous_ref" };
    const [entry] = named.values();
    return entry ? { kind: "entry", entry } : { kind: "unknown_ref" };
  }
  const key = request.url === undefined ? undefined : readKeyOf(request.url);
  if (key === undefined) return { kind: "not_listed" };
  // The shallowest wins, so a result listed by a search is not read as a link.
  const entry = entries
    .filter((candidate) => readKeyOf(candidate.url) === key)
    .toSorted((a, b) => a.depth - b.depth)[0];
  return entry ? { kind: "entry", entry } : { kind: "not_listed" };
}

/**
 * The links a page read at `depth` may add, one step on: none from a page that was itself a
 * link, none to the page itself, each address once, and no more than a page or the task may hold.
 */
export function linkEntries(input: {
  readonly page: { readonly url: string; readonly depth: 0 | 1 };
  readonly links: readonly PageLink[];
  /** What the task already holds, so the same address is not added twice. */
  readonly held: readonly ReadEntry[];
}): readonly (ReadEntry & { readonly text: string })[] {
  if (input.page.depth >= 1) return [];
  const pageKey = readKeyOf(input.page.url);
  const heldKeys = new Set(input.held.map((entry) => readKeyOf(entry.url)));
  const room = Math.max(
    0,
    readSetLimits.linksPerTask -
      input.held.filter((entry) => entry.via === "link").length
  );
  const added: (ReadEntry & { readonly text: string })[] = [];
  for (const link of input.links) {
    if (added.length >= Math.min(readSetLimits.linksPerPage, room)) break;
    const url = exactReadAddress(link.href);
    const key = url === undefined ? undefined : readKeyOf(url);
    const ref = url === undefined ? undefined : readRefOf(url);
    if (url === undefined || key === undefined || ref === undefined) continue;
    if (key === pageKey || heldKeys.has(key)) continue;
    heldKeys.add(key);
    added.push({
      ref,
      url,
      depth: 1,
      via: "link",
      text: (link.text ?? "").replaceAll(/\s+/gu, " ").trim().slice(0, 120),
    });
  }
  return added;
}

/** The site a host is part of, for a redirect. A shared hosting name is a site of its own. */
export function readSiteOf(host: string) {
  return ownSiteOf(normalHost(host));
}

/** Whether a redirect stays on the site it left: `www.`, `m.`, http to https and the like. */
export function isSameSiteHop(from: string, to: string) {
  const left = parsed(from);
  const landing = parsed(to);
  if (!left || !landing) return false;
  return readSiteOf(left.hostname) === readSiteOf(landing.hostname);
}
