import { PortError } from "./common";
import type { Ctl } from "./common";
import type { PageMedia } from "./page-media";

export interface PageReadRequest {
  /** http or https only. Adapters refuse private and metadata addresses. */
  readonly url: string;
  readonly maxBytes?: number;
  /**
   * Read it now, past the short cache of pages (RS4), as a monitor's check does: what it is for
   * is the page as it is at this moment (MN5). Still held to every site's rate limit.
   */
  readonly fresh?: boolean | undefined;
  /**
   * Asked before each redirect is followed, with where it is and where it would go. A no
   * ends the read with `pageReadStopped`, and nothing reaches that address. An adapter that
   * cannot stop at a hop, because someone else's service follows them, has to refuse a
   * request that carries this.
   */
  readonly mayFollow?:
    | ((from: string, to: string) => boolean | Promise<boolean>)
    | undefined;
}

/** A redirect `mayFollow` said no to. Not retryable: the next reader would only follow it. */
export const pageReadStopped = "page_read.redirect_stopped";

/** The site asked for fewer requests, or our own pacing held the read back. Never retried. */
export const pageReadRateLimited = "page_read.rate_limited";

/**
 * The site turned the reader away: 401, 403 or 451, or a challenge page put up in place of the
 * page. No reader works round one (decision 14); a shop's page is tried once more in a real
 * browser, and never on a legal notice (SXSY3-1); a person can open it themselves.
 */
export const pageReadTurnedAway = "page_read.turned_away";

/**
 * The site turned the reader away (`pageReadTurnedAway`), as a reader of ours saw it: `legal` where
 * it answered 451, unavailable for legal reasons. A shop's page turned away is tried once more in
 * a real browser (decision SXSY3-1), and only where a reader of ours says why: a legal notice never
 * is, and nor is a refusal no reader of ours explained.
 */
export class TurnedAwayError extends PortError {
  readonly legal: boolean;
  /**
   * The status the site answered with, where a reader of ours saw one: a 401 asks for a sign-in,
   * which is the person's to open and never a browser's (SXSY3-14). Undefined for a block page
   * served as the page.
   */
  readonly status: number | undefined;

  constructor(
    message: string,
    legal: boolean,
    options: {
      readonly retryable?: boolean;
      readonly status?: number | undefined;
    } = {}
  ) {
    super(pageReadTurnedAway, message, options);
    this.name = "TurnedAwayError";
    this.legal = legal;
    this.status = options.status;
  }
}

/**
 * A block page some sites serve with a 200 in place of the page (W22, ruling R9): an F5 rejection
 * ("Request Rejected", "The requested URL was rejected"), an Akamai denial ("Access Denied", "You
 * don't have permission to access"), a Cloudflare block ("Attention Required! | Cloudflare",
 * "Sorry, you have been blocked"). Read only on a short page, where its title or its own sentence
 * is the page's whole message: a long page that mentions such words is a page about them. Every
 * reader's result passes it on the gated port, so whichever reader brought one, it is the site
 * turning the reader away (decision SX24).
 */
const blockTitles =
  /^(?:request rejected|access denied|attention required! \| cloudflare|sorry, you have been blocked)$/iu;
const blockWords =
  /\b(?:the requested url was rejected\. please consult with your administrator|you don'?t have permission to access .{1,300} on this server|sorry, you have been blocked\b[\s\S]{0,400}cloudflare ray id)/iu;
/** Longer than this is a page with something of its own to say. */
const blockPageChars = 1500;

export function isBlockPage(title: string | undefined, text: string) {
  if (text.length > blockPageChars) return false;
  return blockTitles.test((title ?? "").trim()) || blockWords.test(text);
}

/**
 * A read that did not go because of a rate limit (decision SH2). `site` when the site itself
 * answered 429, or was left alone because it did a moment ago; `us` when our own per-site budget
 * held it back. Not retryable: the next reader would only ask the same site again.
 */
export class RateLimitedError extends PortError {
  readonly by: "site" | "us";
  /** How long the site asked to be left alone, when it said (`Retry-After`). */
  readonly retryAfterMs: number | undefined;

  constructor(by: "site" | "us", message: string, retryAfterMs?: number) {
    super(pageReadRateLimited, message);
    this.name = "RateLimitedError";
    this.by = by;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Why a store is not being read just now, from a read's failure: it asked us to slow down (or was
 * left alone after it did), or it turned the reader away. Undefined for anything else, including
 * our own pacing, which is ours to say nothing about.
 */
export function storeRefusalOf(
  cause: unknown
): "rate_limited" | "turned_away" | undefined {
  if (!(cause instanceof PortError)) return undefined;
  if (cause.code === pageReadTurnedAway) return "turned_away";
  if (cause.code !== pageReadRateLimited) return undefined;
  return cause instanceof RateLimitedError && cause.by === "us"
    ? undefined
    : "rate_limited";
}

/**
 * Whether a read the site refused may be tried once in a real browser (SXSY3-1): the site's own 429,
 * or its turning a reader of ours away for anything but a legal notice or a 401's sign-in wall,
 * which is the person's to open, in no browser of ours or hosted (the SXSY3-14 cold check). Our own
 * pacing and a refusal no reader of ours explained never are.
 */
export function browserMayRetry(cause: unknown) {
  if (cause instanceof TurnedAwayError) {
    return !cause.legal && cause.status !== 401;
  }
  return cause instanceof RateLimitedError && cause.by === "site";
}

/**
 * Why a public page the plain reader could not read is opened once more in our own browser, on a
 * job of any kind (SXSY3-14, SXSY3-15): the site turned the reader away (a 403, a challenge, a short
 * block page), its 503 was a robot check's (`PageStatusError.robotCheck`), or it asked the reader to
 * slow down for a stated while (`retryAfterMs`, which the caller holds to what fits a step). Never
 * a 451 legal notice, a 401's sign-in wall (the person's to open), our own pacing, a 429 that
 * named no wait, a page that is gone, a plain server error, or a refusal no reader of ours
 * explained. Undefined for all of those. Pure: a code's reading of the reader's own error.
 */
export function openAgainWhy(
  cause: unknown
): "turned_away" | "robot_check" | "rate_limited" | undefined {
  if (cause instanceof TurnedAwayError) {
    return cause.legal || cause.status === 401 ? undefined : "turned_away";
  }
  if (cause instanceof PageStatusError) {
    return cause.status === robotCheckStatus && cause.robotCheck
      ? "robot_check"
      : undefined;
  }
  return cause instanceof RateLimitedError &&
    cause.by === "site" &&
    cause.retryAfterMs !== undefined
    ? "rate_limited"
    : undefined;
}

/**
 * What a failed read allows a real browser, read once from the reader's own error (SXSY3-14):
 * `shops` the shops' try (`browserMayRetry`), `why` our own browser's once more on any job
 * (`openAgainWhy`), and `waitMs` the site's stated wait where it asked for one. Pure.
 */
export interface BrowserTry {
  readonly shops: boolean;
  readonly why: ReturnType<typeof openAgainWhy>;
  readonly waitMs: number | undefined;
}

export function browserTryOf(cause: unknown): BrowserTry {
  return {
    shops: browserMayRetry(cause),
    why: openAgainWhy(cause),
    waitMs:
      cause instanceof RateLimitedError && cause.by === "site"
        ? cause.retryAfterMs
        : undefined,
  };
}

/** Whether a read stopped on any rate limit, the site's or ours: the next read should not go. */
export function isRateLimited(cause: unknown) {
  return cause instanceof PortError && cause.code === pageReadRateLimited;
}

/**
 * The site answered with an error status of its own in place of the page: neither a refusal
 * (`pageReadTurnedAway`) nor a rate limit. A store's robot check served as a 503 is one, and so is
 * a page that is gone (404, 410) or a passing server error (500, 502, 504).
 */
export const pageReadStatus = "page_read.status";

/** The site's own error answer in place of the page (`pageReadStatus`), with the status it gave. */
export class PageStatusError extends PortError {
  readonly status: number;
  /**
   * The answer's own words were a robot check's (`isRobotCheck`), read from the short page a 503
   * carries (SXSY3-15): a site that took the reader for a robot, and no outage. False for any
   * other status, and where a reader read no words.
   */
  readonly robotCheck: boolean;

  constructor(
    status: number,
    message: string,
    options: {
      readonly retryable?: boolean;
      readonly robotCheck?: boolean | undefined;
    } = {}
  ) {
    super(pageReadStatus, message, options);
    this.name = "PageStatusError";
    this.status = status;
    this.robotCheck = options.robotCheck === true;
  }
}

/** What a store's robot check answers with in place of its page: Amazon's answers 503. */
const robotCheckStatus = 503;

/**
 * What a robot check says in place of the page (SXSY3-15): Amazon's "make sure you're not a robot"
 * and "automated access", a challenge's "verify you are human", "unusual traffic", and the marks
 * the common bot walls leave in their pages (DataDome, PerimeterX, Imperva's Incapsula, Akamai's
 * and Cloudflare's challenge scripts). Read only on an error answer's own short page: an outage's
 * page says none of them.
 */
const robotWords =
  /\b(?:not a robot|are you a (?:human|robot)|automated (?:access|queries|requests|traffic)|unusual traffic|verify (?:that )?you(?: are|'re) (?:a )?human|human verification|captcha|bot (?:detection|protection)|checking your browser|just a moment\.\.\.|enable javascript and cookies to continue|request (?:was )?blocked)\b|captcha-delivery\.com|px-captcha|_incapsula_resource|\/cdn-cgi\/challenge-platform\/|_abck|cf-chl-/iu;

/** Longer than this is a page of its own, whatever words it carries (SXSY3-15). */
const robotPageChars = 40_000;

/** Whether an error answer's own page is a robot check's (SXSY3-15). Pure. */
export function isRobotCheck(page: string) {
  return page.length <= robotPageChars && robotWords.test(page);
}

/**
 * Whether a read stopped on the answer a store's robot check gives in place of its page, a 503.
 * For a store they named it counts as the store refusing the reader (the round-2 diagnosis's y3
 * fold-in, SXSF-8), so it is said with its link like any refusal: the acceptance run's 37 never named
 * Amazon. A page that is gone (404, 410) or another server error (500, 502, 504) is a page that
 * could not be read, and nothing more: counted as refusals, one stale product link or one passing
 * error dropped the store they named for the whole job, with words untrue to the worker and to them
 * (step F's cold check). A robot check's block page served as the page is already the site turning
 * the reader away (`isBlockPage`), whatever reader brought it.
 */
export function answeredAsRobotCheck(cause: unknown) {
  return cause instanceof PageStatusError && cause.status === robotCheckStatus;
}

/**
 * `Retry-After` as milliseconds: whole seconds, or an HTTP date. Undefined when absent or not
 * one of those, and never below zero.
 */
export function retryAfterMsOf(header: string | null, now: number) {
  if (header === null) return undefined;
  const value = header.trim();
  if (/^\d{1,7}$/u.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** A link a page carries, as its own markup wrote it, resolved against the page's address. */
export interface PageLink {
  readonly href: string;
  readonly text?: string | undefined;
}

export interface ReadablePage {
  readonly url: string;
  readonly title?: string | undefined;
  readonly text: string;
  readonly mediaType: string;
  /** False when the page returned a shell or block, so the next reader should try. */
  readonly complete: boolean;
  /**
   * The http and https links in its markup, in page order, each once. A reader that cannot see
   * markup leaves this out, and then nothing on the page can be opened from it.
   */
  readonly links?: readonly PageLink[] | undefined;
  /**
   * What the page says it is for, from its own markup: name, price, store and its own pictures
   * (`core/ports/page-media.ts`). A reader that cannot see markup leaves this out.
   */
  readonly media?: PageMedia | undefined;
  /**
   * Every picture its markup shows, in page order, each once, with the words it gives for each, so
   * one particular picture can be picked and fetched by the address the page itself names (plan 2,
   * "browse and pick images"). A reader that cannot see markup leaves this out.
   */
  readonly images?: readonly PageImage[] | undefined;
  /** Its tables, as its markup lays them out: rows of each cell's words. */
  readonly tables?: readonly PageTable[] | undefined;
}

/** A picture on a page, as the page's own markup has it. */
export interface PageImage {
  /** An absolute http or https address, resolved against the page's. */
  readonly src: string;
  readonly alt?: string | undefined;
  /** Its own pixels, where the markup says; 0 where not. */
  readonly width: number;
  readonly height: number;
  /**
   * The same picture at the other sizes the page lists it (its `srcset`, a lazy loader's address,
   * a gallery's data), where `src` is the largest (`core/ports/page-pictures.ts`, decision HX121).
   */
  readonly also?: readonly string[] | undefined;
}

/** A table on a page: its caption, and its rows of cell words. */
export interface PageTable {
  readonly caption?: string | undefined;
  readonly rows: readonly (readonly string[])[];
}

/**
 * A file a page links to, fetched on this server: a PDF, a sheet, a document, a CSV or a picture
 * (plan 2, `bring_page_file`). Checked as a page's address is, at every redirect.
 */
export interface PageFileRequest {
  readonly url: string;
  /** Over this the fetch stops and fails: a file is never cut short and handed on. */
  readonly maxBytes: number;
  readonly maxMs: number;
  /** Asked before each redirect, as a page read's is (`PageReadRequest.mayFollow`). */
  readonly mayFollow?: PageReadRequest["mayFollow"];
}

export interface FetchedPageFile {
  /** Where it was in the end, after any redirect. */
  readonly url: string;
  /** What the site said it is. The caller reads the bytes to know. */
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** The kinds of file `fetchFile` takes, as a site states them. The caller reads the bytes too. */
export const pageFileTypes =
  /^(?:application\/pdf|text\/csv|text\/plain|text\/tab-separated-values|application\/json|application\/zip|application\/vnd\.openxmlformats-officedocument\.(?:spreadsheetml\.sheet|wordprocessingml\.document|presentationml\.presentation)|application\/vnd\.ms-excel|application\/octet-stream|image\/(?:jpeg|jpg|pjpeg|png|webp|gif|avif|heic|tiff))$/u;

/** A picture a page named, fetched on this server so nobody's phone ever asks the site for it. */
export interface PictureRequest {
  /** http or https only, checked as a page's address is, at every redirect. */
  readonly url: string;
  /** Over this the fetch stops and fails: a picture is never cut short and sent. */
  readonly maxBytes: number;
  /** The whole fetch, redirects and all. */
  readonly maxMs: number;
  /** Asked before each redirect, as a page read's is (`PageReadRequest.mayFollow`). */
  readonly mayFollow?: PageReadRequest["mayFollow"];
  /**
   * The page that names it, whose origin alone goes as the referrer, as a browser sends one to
   * another site (OPA5): a site that serves its pictures only to its own pages gives them.
   */
  readonly page?: string | undefined;
}

export interface FetchedPicture {
  /** Where it was in the end, after any redirect. */
  readonly url: string;
  /** What the site said it is. The caller reads the bytes to know. */
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** Codes a picture fetch fails with, beside the reader's own. */
export const pictureFailureCodes = {
  tooLarge: "page_read.picture_too_large",
  notPicture: "page_read.not_a_picture",
} as const;

export interface PageReadPort {
  read(request: PageReadRequest, ctl: Ctl): Promise<ReadablePage>;
  /**
   * One picture's bytes, as the site sent them. A reader that only reads text through someone
   * else's service throws `PortUnsupportedError`, so the chain moves on.
   */
  fetchPicture(request: PictureRequest, ctl: Ctl): Promise<FetchedPicture>;
  /**
   * One file a page links to, as the site sent it (plan 2, `bring_page_file`). A reader that cannot
   * fetch files leaves it out, and the chain moves on.
   */
  fetchFile?(request: PageFileRequest, ctl: Ctl): Promise<FetchedPageFile>;
}
