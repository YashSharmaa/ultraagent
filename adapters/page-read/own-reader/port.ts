/**
 * Reads a public page from this deployment, in memory. Every address is checked before
 * any request and again after each redirect, because a fetch tool is the classic way for
 * a web page or a person to reach private addresses from inside the network.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl, ResolvedAddress } from "@core/ports/common";
import { readAllBytes } from "@core/ports/read-body";
import {
  decodeEntities as decodeEveryEntity,
  pageMediaOf,
  rawMediaOfMarkup,
} from "@core/ports/page-media";
import {
  isBlockPage,
  isRobotCheck,
  pageFileTypes,
  pageReadStopped,
  PageStatusError,
  pictureFailureCodes,
  RateLimitedError,
  retryAfterMsOf,
  TurnedAwayError,
} from "@core/ports/page-read";
import { picturesOfMarkup } from "@core/ports/page-pictures";
import type {
  PageLink,
  PageReadPort,
  PageReadRequest,
  PageTable,
  ReadablePage,
} from "@core/ports/page-read";

const defaultMaxBytes = 2 * 1024 * 1024;
const maxRedirects = 5;
const pageLimitMs = 12_000;
/** What a 503 answers with, and the most of its own page read to tell a robot check (SXSY3-15). */
const robotCheckStatus = 503;
const robotCheckBytes = 40_000;
/** The one way this reader names itself, for pages and pictures alike. Nothing pretends. */
const userAgent = "Mozilla/5.0 (compatible; PageReader/1.0)";
/** What a picture may be, as the site states it. The caller reads the bytes as well. */
const pictureTypes = /^image\/(?:jpeg|jpg|pjpeg|png|webp|gif|avif)$/u;
/** Less text than this may be a shell or a block page, so the next reader should try. */
const thinPageChars = 200;
/**
 * What a page says in place of itself when it waits for a script or a check. A thin page saying
 * one of these is not the page.
 */
const shellWords =
  /\b(?:enable javascript|javascript is (?:disabled|required|off)|checking your browser|just a moment|verify (?:that )?you are (?:a )?human|are you a (?:human|robot)|access denied|request (?:was )?blocked|captcha|loading\.{2,3})/iu;

/** A 429, with how long the site asked to be left alone when it said (decision SH2). */
function tooMany(response: Response) {
  return new RateLimitedError(
    "site",
    "The site asked for fewer requests.",
    retryAfterMsOf(response.headers.get("retry-after"), Date.now())
  );
}

/**
 * The site said no to the reader rather than to the page: 401, 403 or 451, or a challenge put up
 * in place of the page (Cloudflare marks one with `cf-mitigated`). Never worked round here; above
 * it, a shop's page is tried once in a real browser, and never a 451 (SXSY3-1).
 */
function turnsAway(response: Response) {
  return (
    response.status === 401 ||
    response.status === 403 ||
    response.status === 451 ||
    response.headers.get("cf-mitigated")?.toLowerCase() === "challenge"
  );
}

function refused(detail: string) {
  return new PortError("page_read.refused", `Refused to read: ${detail}.`);
}

/** Ranges of the IPv4 space that are not somewhere on the public internet. */
const notGlobalV4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

/** Azure's wire server and its DNS. Public by number, and the metadata service in practice. */
const providerInternalV4: ReadonlySet<string> = new Set(["168.63.129.16"]);

function v4Number(address: string) {
  const [a = 0, b = 0, c = 0, d = 0] = address.split(".").map(Number);
  return a * 2 ** 24 + b * 2 ** 16 + c * 2 ** 8 + d;
}

function v4IsGlobal(address: string) {
  if (providerInternalV4.has(address)) return false;
  const value = v4Number(address);
  return !notGlobalV4.some(([network, bits]) => {
    const size = 2 ** (32 - bits);
    const start = v4Number(network);
    return value >= start && value < start + size;
  });
}

/** Eight sixteen-bit groups, however it was written. */
function v6Groups(address: string) {
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/u.exec(address);
  let written = address.toLowerCase();
  if (dotted) {
    const value = v4Number(dotted[2] ?? "");
    written = `${dotted[1] ?? ""}${Math.floor(value / 65_536).toString(16)}:${(value % 65_536).toString(16)}`;
  }
  const [head = "", tail] = written.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const missing = 8 - front.length - back.length;
  return [...front, ...Array.from({ length: missing }, () => "0"), ...back].map(
    (group) => Number.parseInt(group, 16)
  );
}

/**
 * Only 2000::/3 is the public IPv6 internet, so everything else is refused by not being on
 * the list: NAT64, IPv4-compatible, site-local, multicast, and whatever is invented next.
 * Inside it, 6to4 and Teredo reach an IPv4 address nobody here has looked at, and the
 * documentation range goes nowhere. A mapped IPv4 address is judged as that address.
 */
function v6IsGlobal(address: string) {
  const groups = v6Groups(address);
  const [first = 0, second = 0] = groups;
  const isMapped =
    groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xff_ff;
  if (isMapped) {
    const [, , , , , , high = 0, low = 0] = groups;
    return v4IsGlobal([high >> 8, high & 255, low >> 8, low & 255].join("."));
  }
  if (first < 0x20_00 || first > 0x3f_ff) return false;
  if (first === 0x20_02) return false;
  return !(first === 0x20_01 && (second === 0 || second === 0x0d_b8));
}

/** Somewhere on the public internet. Anything this cannot read is not. */
function isGlobalUnicast(address: string) {
  const version = isIP(address);
  if (version === 4) return v4IsGlobal(address);
  if (version === 6) return v6IsGlobal(address);
  return false;
}

function privateName(host: string) {
  return (
    // One label is a name on a private network, and a resolver will happily answer it.
    !host.includes(".") ||
    /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|corp|home|lan|arpa)$/u.test(
      host
    )
  );
}

type ResolveHost = (host: string) => Promise<readonly ResolvedAddress[]>;

/** The system's resolver, for a check made with no egress of its own. */
const systemResolver: ResolveHost = async (host) => {
  const addresses = await lookup(host, { all: true });
  return addresses.flatMap(({ address, family }): readonly ResolvedAddress[] =>
    family === 4 || family === 6 ? [{ address, family }] : []
  );
};

/**
 * Http or https to a public address only. A name is resolved here, once, and what comes
 * back is the only address a request may go to. A name that will not resolve is refused,
 * because the cheapest DNS rebinding there is answers the check with a failure.
 */
async function publicTarget(raw: string, resolve: ResolveHost | undefined) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw refused("that is not an address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw refused("only http and https can be read");
  }
  if (url.username || url.password) {
    throw refused("an address cannot carry a login");
  }
  const host = url.hostname
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "")
    .toLowerCase();
  if (isIP(host) !== 0) {
    if (!isGlobalUnicast(host)) throw refused("that is a private address");
    return { url, to: undefined };
  }
  if (privateName(host)) throw refused("that is a private address");
  if (!resolve) throw refused("this name cannot be checked here");
  const addresses = await resolve(host).catch(() => {
    throw refused("that name does not resolve");
  });
  const [first] = addresses;
  if (!first || !addresses.every(({ address }) => isGlobalUnicast(address))) {
    throw refused("that name points at a private address");
  }
  return { url, to: first };
}

/** Http or https to a public address only, whatever the name resolves to. */
export async function assertPublicUrl(
  raw: string,
  resolve: ResolveHost = systemResolver
) {
  return (await publicTarget(raw, resolve)).url;
}

function decodeEntities(text: string) {
  return text
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** Links a reader hands on, at most. A page with more is a list, and its first ones say enough. */
const maxLinks = 200;

/**
 * The http and https links a page's own markup carries, resolved against where it was read,
 * each once and with no fragment. A link in its text that no anchor makes is not one.
 */
function linksOfHtml(html: string, base: string): PageLink[] {
  const cleaned = html.replaceAll(
    /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/giu,
    " "
  );
  const seen = new Set<string>();
  const links: PageLink[] = [];
  for (const match of cleaned.matchAll(
    /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/giu
  )) {
    if (links.length >= maxLinks) break;
    const raw = decodeEntities(match[1] ?? match[2] ?? match[3] ?? "").trim();
    let href: string;
    try {
      const url = new URL(raw, base);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      url.hash = "";
      href = url.href;
    } catch {
      continue;
    }
    if (seen.has(href)) continue;
    seen.add(href);
    const text = decodeEntities((match[4] ?? "").replaceAll(/<[^>]+>/gu, " "))
      .replaceAll(/\s+/gu, " ")
      .trim();
    links.push({ href, text: text === "" ? undefined : text });
  }
  return links;
}

/** The most tables a page hands on, and the most of a table. Its pictures: `picturesOfMarkup`. */
const maxTables = 12;
const maxRows = 80;
const maxCells = 16;
const maxCellChars = 300;

function cellText(markup: string) {
  return decodeEveryEntity(markup.replaceAll(/<[^>]+>/gu, " "))
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, maxCellChars);
}

/**
 * The page's tables as rows of cell words, in its own order, so a worker reads a price list or a
 * timetable as one (harness 2.10). A table inside a table is read as its own, and capped like one.
 */
function tablesOfHtml(html: string): PageTable[] {
  const cleaned = html.replaceAll(
    /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/giu,
    " "
  );
  const tables: PageTable[] = [];
  for (const match of cleaned.matchAll(
    /<table\b[^>]*>([\s\S]*?)<\/table\s*>/giu
  )) {
    if (tables.length >= maxTables) break;
    const body = match[1] ?? "";
    const caption = /<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/iu.exec(
      body
    )?.[1];
    const rows: string[][] = [];
    for (const row of body.matchAll(
      /<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/tbody|<\/thead|<\/tfoot|$)/giu
    )) {
      if (rows.length >= maxRows) break;
      const cells = [
        ...(row[1] ?? "").matchAll(
          /<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr|$)/giu
        ),
      ]
        .slice(0, maxCells)
        .map((cell) => cellText(cell[1] ?? ""));
      if (cells.some((cell) => cell !== "")) rows.push(cells);
    }
    if (rows.length > 0) {
      tables.push({
        caption: caption === undefined ? undefined : cellText(caption),
        rows,
      });
    }
  }
  return tables;
}

function textOfHtml(html: string) {
  const title = /<title[^>]*>([^<]*)<\/title>/iu.exec(html)?.[1];
  const text = decodeEntities(
    html
      .replaceAll(
        /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/giu,
        " "
      )
      .replaceAll(/<!--[\s\S]*?-->/gu, " ")
      .replaceAll(/<\/(p|div|li|h[1-6]|tr|section|article|br)\s*>/giu, "\n")
      .replaceAll(/<[^>]+>/gu, " ")
  )
    .replaceAll(/[ \t]+/gu, " ")
    .replaceAll(/\s*\n\s*/gu, "\n")
    .trim();
  return { title: title ? decodeEntities(title).trim() : undefined, text };
}

/**
 * Whether what was read is the page and not a shell (wave 6 leftover 20). A page with little text
 * is complete when its markup is little more than that text: a bank's four-line rates page says
 * all it has. It is a shell when it says nothing, says it waits for a script or a check, or its
 * markup is mostly scripts the reader does not run, and then the next reader should try.
 */
function readWhole(raw: string, text: string, html: boolean) {
  if (text.length >= thinPageChars) return true;
  if (text.trim() === "" || shellWords.test(text)) return false;
  if (!html) return true;
  const scripts = [...raw.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)]
    .map((match) => match[1]?.length ?? 0)
    .reduce((sum, size) => sum + size, 0);
  return scripts <= Math.max(2000, text.length * 4);
}

/** Read only as much as asked for. A huge page ends here, not in memory. */
async function readCapped(response: Response, maxBytes: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A body is read one chunk at a time. */
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size >= maxBytes) await reader.cancel();
  /* oxlint-enable eslint/no-await-in-loop */
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

/**
 * Every byte, or a failure past the cap: a picture cut short is not the picture. The one capped
 * read in `core/ports/read-body.ts`, which every connector reads an answer through too (RLY9).
 */
async function readAll(response: Response, maxBytes: number) {
  return readAllBytes(response, maxBytes, {
    code: pictureFailureCodes.tooLarge,
    message: "That picture is larger than this deployment fetches.",
  });
}

/** A page's origin alone, as a browser's referrer to another site, or none for no web page. */
function originOf(page: string | undefined) {
  if (page === undefined) return undefined;
  try {
    const parsed = new URL(page);
    return /^https?:$/u.test(parsed.protocol) ? `${parsed.origin}/` : undefined;
  } catch {
    return undefined;
  }
}

export function createOwnReaderPort(deps: AdapterDeps): PageReadPort {
  async function follow(
    request: Pick<PageReadRequest, "url" | "mayFollow">,
    ctl: Ctl,
    options: {
      readonly limitMs: number;
      readonly accept: string;
      readonly referer?: string | undefined;
    } = {
      limitMs: pageLimitMs,
      accept: "text/html,text/plain;q=0.9,*/*;q=0.5",
    }
  ) {
    const signal = AbortSignal.any([
      ctl.signal,
      AbortSignal.timeout(options.limitMs),
    ]);
    let current = request.url;
    /* oxlint-disable eslint/no-await-in-loop -- Redirects are followed one at a time, each one checked. */
    for (let hops = 0; hops <= maxRedirects; hops += 1) {
      const { url, to } = await publicTarget(
        current,
        deps.pinnedEgress?.resolve
      );
      const asked = { accept: options.accept, "user-agent": userAgent };
      const init: RequestInit = {
        redirect: "manual",
        signal,
        headers:
          options.referer === undefined
            ? asked
            : { ...asked, referer: options.referer },
      };
      const response = await (
        to && deps.pinnedEgress
          ? deps.pinnedEgress.fetch(url, init, to)
          : deps.fetch(url, init)
      ).catch((cause: unknown) => {
        throw new PortError(
          "page_read.unreachable",
          "The page could not be reached.",
          { retryable: true, cause }
        );
      });
      const next = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && next) {
        const target = new URL(next, url).href;
        if (request.mayFollow && !(await request.mayFollow(url.href, target))) {
          await response.body?.cancel();
          throw new PortError(pageReadStopped, "A redirect was not followed.");
        }
        current = target;
        continue;
      }
      return { response, url: url.href };
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw new PortError("page_read.too_many_redirects", "Too many redirects.", {
      retryable: true,
    });
  }

  return {
    async read(request, ctl) {
      const { response, url } = await follow(request, ctl);
      if (response.status === 429) {
        // The site asked us to slow down. The next reader would only ask it again.
        await response.body?.cancel();
        throw tooMany(response);
      }
      if (turnsAway(response)) {
        await response.body?.cancel();
        // A 451 is a legal notice, which nothing tries another way (SXSY3-1).
        throw new TurnedAwayError(
          `The site turned the reader away (${String(response.status)}).`,
          response.status === 451,
          { retryable: true, status: response.status }
        );
      }
      if (!response.ok) {
        // A 503's own short page is read, so a robot check's is told from an outage's (SXSY3-15);
        // no other error answer's body is read (SXSF-18).
        let robotCheck = false;
        if (response.status === robotCheckStatus) {
          robotCheck = isRobotCheck(
            await readCapped(response, robotCheckBytes).catch(() => "")
          );
        } else {
          await response.body?.cancel();
        }
        // With its status, so a robot check's 503 is told from a page that is gone (SXSF-8).
        throw new PageStatusError(
          response.status,
          `The page answered ${String(response.status)}.`,
          { retryable: true, robotCheck }
        );
      }
      const mediaType =
        response.headers.get("content-type")?.split(";")[0]?.trim() ??
        "text/html";
      if (!/^(?:text\/|application\/(?:xhtml|json|xml))/u.test(mediaType)) {
        throw new PortError(
          "page_read.media_type",
          "This is not a page that can be read as text.",
          { retryable: true }
        );
      }
      const raw = await readCapped(
        response,
        request.maxBytes ?? defaultMaxBytes
      );
      const html = mediaType.includes("html");
      const { title, text } = html
        ? textOfHtml(raw)
        : { title: undefined, text: raw };
      // The site's refusal served as a page is the site turning the reader away, so the next
      // reader tries and nothing lists it as read (W22).
      if (html && isBlockPage(title, text)) {
        throw new TurnedAwayError(
          "The site served its block page in place of the page.",
          false,
          { retryable: true }
        );
      }
      const markup = html ? rawMediaOfMarkup(raw, url) : undefined;
      const page: ReadablePage = {
        url,
        title,
        text,
        mediaType,
        complete: readWhole(raw, text, html),
        links: html ? linksOfHtml(raw, url) : undefined,
        media: markup === undefined ? undefined : pageMediaOf(markup),
        // Every picture its markup or its gallery's data lists, at every size (decision HX121).
        images: html ? picturesOfMarkup(raw, url) : undefined,
        tables: html ? tablesOfHtml(raw) : undefined,
      };
      return page;
    },

    async fetchPicture(request, ctl) {
      const { response, url } = await follow(
        { url: request.url, mayFollow: request.mayFollow },
        ctl,
        {
          limitMs: request.maxMs,
          accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9",
          referer: originOf(request.page),
        }
      );
      if (response.status === 429) {
        await response.body?.cancel();
        throw tooMany(response);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "page_read.status",
          `The picture answered ${String(response.status)}.`
        );
      }
      const mediaType = (
        response.headers.get("content-type")?.split(";")[0]?.trim() ?? ""
      ).toLowerCase();
      if (!pictureTypes.test(mediaType)) {
        await response.body?.cancel();
        throw new PortError(
          pictureFailureCodes.notPicture,
          "That address is not a picture this deployment fetches."
        );
      }
      const declared = Number(response.headers.get("content-length") ?? "");
      if (Number.isFinite(declared) && declared > request.maxBytes) {
        await response.body?.cancel();
        throw new PortError(
          pictureFailureCodes.tooLarge,
          "That picture is larger than this deployment fetches."
        );
      }
      return {
        url,
        mediaType,
        bytes: await readAll(response, request.maxBytes),
      };
    },

    // A file a page links to (bring_page_file): a PDF, a sheet, a document, a CSV or a picture,
    // checked at every hop as a page is, and never cut short.
    async fetchFile(request, ctl) {
      const { response, url } = await follow(
        { url: request.url, mayFollow: request.mayFollow },
        ctl,
        {
          limitMs: request.maxMs,
          accept: "*/*",
        }
      );
      if (response.status === 429) {
        await response.body?.cancel();
        throw tooMany(response);
      }
      if (turnsAway(response)) {
        await response.body?.cancel();
        throw new TurnedAwayError(
          `The site turned the reader away (${String(response.status)}).`,
          response.status === 451
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "page_read.status",
          `The file answered ${String(response.status)}.`
        );
      }
      const mediaType = (
        response.headers.get("content-type")?.split(";")[0]?.trim() ?? ""
      ).toLowerCase();
      if (!pageFileTypes.test(mediaType)) {
        await response.body?.cancel();
        throw new PortError(
          "page_read.not_a_file",
          "That address is not a file this deployment fetches."
        );
      }
      const declared = Number(response.headers.get("content-length") ?? "");
      if (Number.isFinite(declared) && declared > request.maxBytes) {
        await response.body?.cancel();
        throw new PortError(
          pictureFailureCodes.tooLarge,
          "That file is larger than this deployment fetches."
        );
      }
      return {
        url,
        mediaType,
        bytes: await readAll(response, request.maxBytes),
      };
    },
  };
}
