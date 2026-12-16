import { PortError } from "@core/ports/common";
import {
  isBlockPage,
  isRateLimited,
  pageReadStopped,
  RateLimitedError,
  TurnedAwayError,
} from "@core/ports/page-read";
import type {
  PageFileRequest,
  PageReadPort,
  PageReadRequest,
  PictureRequest,
} from "@core/ports/page-read";
import { siteRateLimits } from "@core/net/ratelimit";
import { pageKey } from "@core/research/cache";
import { readSiteOf } from "@core/research/read-set";
import { noteWebRead } from "../sends";
import type { PortGate } from "../gate";
import type { CachedPage, ResearchShared } from "../research";

function siteOfAddress(url: string) {
  return URL.canParse(url) ? readSiteOf(new URL(url).hostname) : undefined;
}

async function waitFor(ms: number, signal: AbortSignal) {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new PortError("page_read.aborted", "The read was stopped."));
      },
      { once: true }
    );
  });
}

/**
 * Take this address's turn at its site's budget, or refuse. A refusal says whose limit it was: the
 * site's, while it is left alone after a 429, or our own pacing (decision SH2).
 */
async function takeTurn(
  research: ResearchShared,
  site: string,
  subject: string | undefined,
  signal: AbortSignal
) {
  const verdict = research.sites.take(site, subject, research.now());
  if (!verdict.go) {
    throw new RateLimitedError(
      verdict.closed ? "site" : "us",
      verdict.closed
        ? "That site asked for fewer requests a moment ago, so it is being left alone."
        : "That site has been read a lot just now."
    );
  }
  await waitFor(verdict.waitMs, signal);
}

/** A site that answered 429 is left alone, for as long as it asked when it said (SH2). */
function noteTooMany(research: ResearchShared, site: string, cause: unknown) {
  if (!isRateLimited(cause)) return;
  // Our own refusal is not the site's word, and closes nothing.
  if (cause instanceof RateLimitedError && cause.by === "us") return;
  const asked =
    cause instanceof RateLimitedError ? cause.retryAfterMs : undefined;
  research.sites.backOff(
    site,
    research.now(),
    Math.max(asked ?? 0, siteRateLimits.backOffMs)
  );
}

/** Ask each redirect a page took again, of whoever reads it now, as their own read would. */
async function askHops(request: PageReadRequest, held: CachedPage) {
  for (const [from, to] of held.hops) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each hop is asked in order, as a read asks them.
    if (request.mayFollow && !(await request.mayFollow(from, to))) {
      throw new PortError(pageReadStopped, "A redirect was not followed.");
    }
  }
}

/**
 * The read as it goes: its own question at each redirect, after the site table's, so no hop lands
 * on a site held back from automation (LinkedIn until N21, a `blocked` bank; XD3). A read that asks
 * nothing is left asking nothing, since a reader that cannot stop at a hop refuses one that asks:
 * where it ended is checked when it comes back.
 */
function heldToTheTable(
  gate: PortGate,
  request: PageReadRequest
): PageReadRequest {
  const asked = request.mayFollow;
  if (!asked) return request;
  return {
    ...request,
    mayFollow: async (from, to) =>
      (await gate.readMayGo(to)) && (await asked(from, to)),
  };
}

/**
 * A picture's or a file's fetch, asked at each redirect of the site table first and then of the
 * caller's own question, as a page read is (finding 85, A2B12). Their readers follow redirects
 * themselves, so they always ask.
 */
function heldAtEveryHop<T extends PictureRequest | PageFileRequest>(
  gate: PortGate,
  request: T
): T {
  const asked = request.mayFollow;
  return {
    ...request,
    mayFollow: async (from: string, to: string) =>
      (await gate.readMayGo(to)) &&
      (asked === undefined || (await asked(from, to))),
  };
}

async function landedWhereItMay(
  gate: PortGate,
  page: { readonly url: string }
) {
  if (!(await gate.readMayGo(page.url))) {
    throw new PortError(pageReadStopped, "A redirect was not followed.");
  }
}

export function gatedPageReadPort(
  gate: PortGate,
  research?: ResearchShared
): PageReadPort {
  return {
    read: (given, ctl) =>
      gate.call(
        "page-read",
        { readAddress: given.url },
        ctl,
        async (port, adapter, watched, note) => {
          const request = heldToTheTable(gate, given);
          const subject = ctl.correlationHash;
          // Every parameter of the read but the question asked at each redirect, which is asked
          // again of each hop the cached read took, so a cached page reaches nobody a hop would not.
          const key =
            research && subject !== undefined && request.fresh !== true
              ? pageKey(request, { market: ctl.market, adapter, subject })
              : undefined;
          const cached =
            key === undefined
              ? undefined
              : research?.pages.get(key, research.now());
          let page = cached?.page;
          if (cached) await askHops(request, cached);
          // The same page already on its way for the same person is waited for, not asked again.
          const joined =
            page || key === undefined ? undefined : research?.reading.get(key);
          if (!page && joined) {
            const held = await joined.catch((cause: unknown) => {
              // Its rate limit is this read's too. Anything else, such as the first reader giving
              // up, and this one reads for itself.
              if (isRateLimited(cause)) throw cause;
              return undefined;
            });
            if (held) {
              await askHops(request, held);
              page = held.page;
            }
          }
          if (!page) {
            const site = siteOfAddress(request.url);
            const fetched = (async (): Promise<CachedPage> => {
              if (research && site !== undefined) {
                await takeTurn(research, site, subject, watched.signal);
              }
              const hops: (readonly [string, string])[] = [];
              const asked = request.mayFollow;
              try {
                // Only a read that asks gets asked, since a reader that cannot ask refuses one that does.
                const read = await port.read(
                  asked
                    ? {
                        ...request,
                        mayFollow: async (from, to) => {
                          const yes = await asked(from, to);
                          if (yes) hops.push([from, to]);
                          return yes;
                        },
                      }
                    : request,
                  watched
                );
                // A site's block page served as a page is the site turning the reader away,
                // whichever reader brought it: the next reader tries, and it is never kept or
                // handed back as read (W22, ruling R9, decision SX24).
                if (isBlockPage(read.title, read.text)) {
                  throw new TurnedAwayError(
                    "The site served its block page in place of the page.",
                    false,
                    { retryable: true }
                  );
                }
                return { page: read, hops };
              } catch (error) {
                if (research && site !== undefined) {
                  noteTooMany(research, site, error);
                }
                throw error;
              }
            })();
            if (research && key !== undefined) {
              research.reading.set(key, fetched);
              void fetched
                .finally(() => {
                  if (research.reading.get(key) === fetched) {
                    research.reading.delete(key);
                  }
                })
                .catch(() => undefined);
            }
            const held = await fetched;
            page = held.page;
            await landedWhereItMay(gate, page);
            if (key !== undefined && subject !== undefined && page.complete) {
              research?.pages.set(key, subject, held, research.now());
            }
          }
          // A page held from before, or by another read, is checked where it ended, as a new one is.
          await landedWhereItMay(gate, page);
          gate.sends.noteSources("web", [request.url], watched);
          noteWebRead(gate.ledger, "page", watched);
          // A keyed hash of the domain, so a span can be grouped and nobody can read it.
          if (URL.canParse(request.url)) {
            note({
              web_domain_ref: gate.ledger.traceRef(
                "web_domain",
                new URL(request.url).hostname
              ),
            });
          }
          return page;
        }
      ),
    // A picture a page named, fetched here and never by their phone (wave 3d, T). It takes a turn
    // at its site's budget as a read does, so a card of six logos from one host is paced too.
    fetchPicture: (request, ctl) =>
      gate.call(
        "page-read",
        { readAddress: request.url },
        ctl,
        async (port, _adapter, watched, note) => {
          const site = siteOfAddress(request.url);
          if (research && site !== undefined) {
            await takeTurn(research, site, ctl.correlationHash, watched.signal);
          }
          // Each redirect asked of the site table as a page read's is, and where it ended checked,
          // so no picture comes from a site held back (A2B12).
          const picture = await port
            .fetchPicture(heldAtEveryHop(gate, request), watched)
            .catch((cause: unknown) => {
              // A picture's 429 leaves its host alone too: the live run's photos met the limit.
              if (research && site !== undefined) {
                noteTooMany(research, site, cause);
              }
              throw cause;
            });
          if (URL.canParse(request.url)) {
            note({
              web_domain_ref: gate.ledger.traceRef(
                "web_domain",
                new URL(request.url).hostname
              ),
            });
          }
          await landedWhereItMay(gate, picture);
          return picture;
        }
      ),
    // A file a page links to, for a code job (plan 2, bring_page_file), paced at its site's budget
    // as a read is. A reader that cannot fetch files passes it to the next.
    fetchFile: (request, ctl) =>
      gate.call(
        "page-read",
        { readAddress: request.url },
        ctl,
        async (port, _adapter, watched, note) => {
          if (!port.fetchFile) {
            throw new PortError(
              "page_read.unsupported",
              "This reader does not fetch files.",
              { retryable: true }
            );
          }
          const site = siteOfAddress(request.url);
          if (research && site !== undefined) {
            await takeTurn(research, site, ctl.correlationHash, watched.signal);
          }
          const file = await port
            .fetchFile(heldAtEveryHop(gate, request), watched)
            .catch((cause: unknown) => {
              if (research && site !== undefined)
                noteTooMany(research, site, cause);
              throw cause;
            });
          if (URL.canParse(request.url)) {
            note({
              web_domain_ref: gate.ledger.traceRef(
                "web_domain",
                new URL(request.url).hostname
              ),
            });
          }
          await landedWhereItMay(gate, file);
          return file;
        }
      ),
  };
}
