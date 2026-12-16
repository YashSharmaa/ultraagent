import { PortError } from "./common";
import type { Ctl } from "./common";
import type { BrowserHolder, LiveView, LiveViewRequest } from "./browser-live";
import type { FoundVia, SeeChannel, SeeTrace } from "./browser-page";
import type { RawPageMedia } from "./page-media";
import { hostOfAddress, ownSiteOf, readHeldBack } from "../browser/domains";
import type { SiteTable } from "../browser/domains";

export class BrowserGoneError extends PortError {
  constructor(sessionId: string) {
    super("browser.gone", `Browser session "${sessionId}" no longer exists.`);
    this.name = "BrowserGoneError";
  }
}

export class ProfileWriterConflictError extends PortError {
  constructor(workspaceId: string) {
    super(
      "browser.profile_writer_conflict",
      `Workspace "${workspaceId}" already has a session writing its profile.`
    );
    this.name = "ProfileWriterConflictError";
  }
}

/**
 * The browser would not go there. Said for an address that is not http or https, one that
 * points inside a network, and one that a redirect or a name tried to turn into either.
 */
export class BrowserRefusedError extends PortError {
  constructor(detail: string) {
    super("browser.refused", `The browser will not open that: ${detail}.`);
    this.name = "BrowserRefusedError";
  }
}

/**
 * A site's budget kept the browser from going there now, and nothing was opened: the site's own
 * 429 to the browser (`by: "site"`, for `retryInMs` more), or our own pacing (`by: "us"`). A
 * refusal like any other to every reader of `BrowserRefusedError`; the worker also keeps it on the
 * job, so the person is told whose limit it was (CO-1, CO-4).
 */
export class BrowserPacedError extends BrowserRefusedError {
  readonly by: "site" | "us";
  readonly retryInMs: number;
  readonly host: string;
  constructor(by: "site" | "us", retryInMs: number, host: string) {
    const minutes = Math.max(1, Math.ceil(retryInMs / 60_000));
    super(
      by === "site"
        ? `${host} asked for fewer visits a moment ago, so the browser leaves it alone for about ${String(minutes)} more ${minutes === 1 ? "minute" : "minutes"} and nothing was opened. Say so, with the minutes, and stop there`
        : "that site has been visited a lot just now, so nothing was opened. Say so, or try again in a minute"
    );
    this.name = "BrowserPacedError";
    this.by = by;
    this.retryInMs = retryInMs;
    this.host = host;
  }
}

/**
 * Which keyed step focus was not on its element for: one named key a press sends (`key`), or text
 * typed into a field key by key (`typing`, BW38). Each is worded as what happened to it (BW70).
 */
export type FocusMovedStep = "key" | "typing";

/** The port's own fixed words for each, which the browser service's wire carries back. */
const focusMovedWords = {
  key: "Focus was not on that element when the key would have gone, so no key was pressed. Read the page again.",
  typing:
    "Focus was not on that field while it was typed into, so the step stopped there. Read the page again.",
} as const satisfies Record<FocusMovedStep, string>;

/**
 * A key was to go to one element and focus was somewhere else when it would have gone, so it did
 * not go. A page can move focus as it likes, and a key pressed then would press what it chose.
 */
export class BrowserFocusMovedError extends PortError {
  readonly step: FocusMovedStep;
  constructor(step: FocusMovedStep = "typing") {
    super("browser.focus_moved", focusMovedWords[step]);
    this.name = "BrowserFocusMovedError";
    this.step = step;
  }

  /** The error the port's own words describe, as the wire carries them; typing otherwise. */
  static fromWords(words: string) {
    return new BrowserFocusMovedError(
      words === focusMovedWords.key ? "key" : "typing"
    );
  }
}

/** The most refs an option that was missing names, each a row the reading shows as an option. */
const mostMissingRefs = 12;
/** A ref as the reading stamps it, a frame's prefix and all: no word of the page's. */
const refForm = /^(?:f\d{1,3}:)?e\d{1,6}$/u;
/** The port's own words for a missing option, which the browser service's wire carries back. */
const optionMissingWords =
  /^Nothing there matches that, so nothing was chosen\. It shows (\d{1,4}) choices?(?:, refs ((?:(?:f\d{1,3}:)?e\d{1,6})(?:,(?:f\d{1,3}:)?e\d{1,6}){0,11}))?\.$/u;

/**
 * A select or a list had nothing matching the choice asked for (BW34). It says how many choices it
 * shows and, for a list's own rows, their refs, and never a word of them: a row's or an option's
 * words are the page's, and reach a model only through the screened reading, where each shows.
 */
export class BrowserOptionMissingError extends PortError {
  readonly count: number;
  readonly refs: readonly string[];
  constructor(count: number, refs: readonly string[] = []) {
    const shown = Math.max(0, Math.min(9999, Math.floor(count)));
    const named = refs
      .filter((ref) => refForm.test(ref))
      .slice(0, mostMissingRefs);
    super(
      "browser.option_missing",
      `Nothing there matches that, so nothing was chosen. It shows ${String(shown)} ${shown === 1 ? "choice" : "choices"}${named.length > 0 ? `, refs ${named.join(",")}` : ""}.`
    );
    this.name = "BrowserOptionMissingError";
    this.count = shown;
    this.refs = named;
  }

  /** The error the port's own words describe, as the wire carries them; a count of none otherwise. */
  static fromWords(words: string) {
    const said = optionMissingWords.exec(words);
    return new BrowserOptionMissingError(
      Number(said?.[1] ?? "0"),
      (said?.[2] ?? "").split(",").filter((ref) => ref !== "")
    );
  }
}

/**
 * Why a field took nothing, decided by code on the page and never by a model (BW27): it was not
 * shown, switched off, read-only and not opened by a press on it, covered by another element,
 * gone from the page, never still long enough to act on, or not a field at all. `not_set`: every
 * way in acted and the field still does not hold what was asked.
 */
export const fieldBlocks = [
  "hidden",
  "disabled",
  "read_only",
  "covered",
  "detached",
  "unstable",
  "not_a_field",
  "not_set",
] as const;
export type FieldBlock = (typeof fieldBlocks)[number];

const fieldCodePrefix = "browser.field_";

/** The port's code for a field that took nothing, as the browser service carries it across. */
export function fieldCodeOf(block: FieldBlock) {
  return `${fieldCodePrefix}${block}`;
}

/** The block a port error's code names, from this process's error or one off the service's wire. */
export function fieldBlockOf(cause: unknown): FieldBlock | undefined {
  if (!(cause instanceof PortError)) return undefined;
  if (!cause.code.startsWith(fieldCodePrefix)) return undefined;
  const block = cause.code.slice(fieldCodePrefix.length);
  return fieldBlocks.find((known) => known === block);
}

/**
 * A fill, a choice or a tick that no way in could make, with why as a code (BW27). Nothing was
 * typed, chosen or ticked that the page kept. The words here are the port's own; the worker says
 * what to try next in the registry's words for the code.
 */
export class BrowserFieldError extends PortError {
  readonly block: FieldBlock;
  constructor(block: FieldBlock) {
    super(
      fieldCodeOf(block),
      `That field took nothing: ${block.replaceAll("_", " ")}.`
    );
    this.name = "BrowserFieldError";
    this.block = block;
  }
}

/**
 * A wait on the page that ran out and is no field's (BW27): the step waited for something on the
 * page that never came and was stopped. The browser service carries a driver's timeout across as
 * this, never as itself failing, since it did what it was asked and the page did not answer.
 */
export const pageTimeoutCode = "browser.page_timeout";

/**
 * A driver's wait on the page that ran out, as the adapter that drives the page names it at its own
 * edge (BW35): only that, never a timeout of the browser service's own call or connection, which
 * keeps its own code. In the port's own words, never the driver's, which can quote the page.
 */
export class BrowserPageTimeoutError extends PortError {
  constructor(cause?: unknown) {
    super(
      pageTimeoutCode,
      "That step waited on the page for something that never came, and was stopped.",
      { retryable: false, cause }
    );
    this.name = "BrowserPageTimeoutError";
  }
}

/** The code of a step the page would not let the driver finish, as the adapter names it (BW34). */
export const stepFailedCode = "browser.step_failed";

/**
 * A step the driver could not finish on the page, for any reason but a wait that ran out (BW34):
 * an element gone, a frame torn down, a page that threw. In the port's own words: a driver's
 * message can carry a selector, an element's markup or the page's own text, and none of it may
 * reach a model unscreened.
 */
export class BrowserStepFailedError extends PortError {
  constructor(cause?: unknown) {
    super(
      stepFailedCode,
      "The browser could not finish that step on the page.",
      {
        retryable: false,
        cause,
      }
    );
    this.name = "BrowserStepFailedError";
  }
}

/**
 * The site itself would not let the browser in: it dropped or refused the connection, or never
 * answered. Said apart from a fault of ours, so the person hears that the site refused the browser
 * and gets the link to open themselves (wave 3d integration, decision IX1).
 */
export class BrowserSiteRefusedError extends PortError {
  constructor(host: string) {
    super(
      "browser.site_refused",
      `${host} would not let the browser in: it dropped or refused the connection. Nothing was done there. Tell them the site refused the browser and give them the link to open themselves.`
    );
    this.name = "BrowserSiteRefusedError";
  }
}

/**
 * A request of a browser held to the reader's table (`CreateBrowser.heldBack`) was to a site that
 * table holds back from every read, a redirect's hop included, and it was stopped before it left:
 * nothing there was read. Never the site's refusal (the SXSY3-14 cold check, H1).
 */
export class BrowserHeldBackError extends PortError {
  constructor() {
    super(
      "browser.held_back",
      "The browser was sent on to a site nothing automated reads, and stopped before it went there."
    );
    this.name = "BrowserHeldBackError";
  }
}

/** Whether a browser's error is that stop, from the error itself or one carried over the wire. */
export function isHeldBack(cause: unknown) {
  return cause instanceof PortError && cause.code === "browser.held_back";
}

/**
 * Whether a request to `host` goes to a site the table holds back from every read: the plain
 * reader's own rule at each hop (`readHeldBack`), by host, for an adapter's way out. Pure.
 */
export function hostHeldBack(host: string, table: SiteTable) {
  return readHeldBack(`https://${host}/`, table) !== undefined;
}

/**
 * The host a site refusal names, from the error itself or from one carried over the browser
 * service's wire, which comes back as a plain `PortError` with the same code and words.
 */
export function refusedHostOf(cause: unknown): string | undefined {
  if (!(cause instanceof PortError) || cause.code !== "browser.site_refused") {
    return undefined;
  }
  const host = /^([a-z0-9.-]+(?::\d+)?) would not let the browser in/iu.exec(
    cause.message
  )?.[1];
  return host?.toLowerCase();
}

/** Every browser this adapter may run at once is running. Nothing was started. */
export class BrowserBusyError extends PortError {
  constructor() {
    super("browser.busy", "Every browser this deployment may run is in use.", {
      retryable: true,
    });
    this.name = "BrowserBusyError";
  }
}

/**
 * The person holds this browser now, so the adapter itself refuses the agent: no reading, no
 * pressing, no picture, no debugging endpoint and no navigation until they hand it back.
 */
export class BrowserHeldError extends PortError {
  constructor() {
    super(
      "browser.held_by_person",
      "The person is using this browser. Wait for them to hand it back."
    );
    this.name = "BrowserHeldError";
  }
}

/**
 * What every browser of ours says it is, after the browser's own words, on every request from
 * every tab: an AI agent working for one person (decisions RV1 and BR1). Nothing about it hides
 * that it is automated, and `navigator.webdriver` stays true.
 */
export const agentToken =
  "AIAgentBrowser/1.0 (an AI assistant browsing for one person; reads and fills, stops before payment)";

/**
 * The user agent a browser of ours sends (decision BR1): the browser's own words, with Chromium's
 * "HeadlessChrome" product token said as "Chrome", which is what the same engine says with a
 * window, and the agent token after it, once. Nothing else is changed or invented: no other
 * browser, platform or version is claimed, and no client hint is made up.
 */
export function honestUserAgent(own: string) {
  const plain = own
    .replace(/(?<![\p{L}\p{N}])HeadlessChrome\//u, "Chrome/")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.includes("AIAgentBrowser/") ? plain : `${plain} ${agentToken}`;
}

/**
 * How a person can be handed this browser. `stream` is our own live view over the debugging
 * protocol, `vendor-url` a vendor's viewer (which sees their keys), `none` neither.
 */
export type LiveViewSupport = "stream" | "vendor-url" | "none";

export interface BrowserCapabilities {
  readonly liveView: LiveViewSupport;
  readonly nativeAutofill: boolean;
  /** Nothing model-written runs anywhere, on any adapter. This says whether fixed programs do. */
  readonly scriptsRunBesideBrowser: boolean;
  /**
   * What it says it is on every request, once it knows (decision BR1): `honestUserAgent` of the
   * browser's own words. Left out by an adapter that has not opened a browser yet.
   */
  readonly userAgent?: string | undefined;
}

export interface BrowserViewport {
  readonly width: number;
  readonly height: number;
}

export interface BrowserSession {
  readonly id: string;
  readonly createdAt: string;
  readonly active: boolean;
  /** Whether this session saves changes back to the workspace's profile. */
  readonly writable: boolean;
  readonly viewport?: BrowserViewport;
  /** Who drives it. Left out, the agent. */
  readonly heldBy?: BrowserHolder | undefined;
  /**
   * The address of the page being worked in, read as it stands: nothing pressed, dismissed or
   * read on it (BW46), for the check of where the browser stands before anything is. An adapter
   * that cannot say leaves it out, and that check then dismisses nothing.
   */
  readonly url?: string | undefined;
  /**
   * Where the page has been since this browser's latest act began (BW51): from `create`, its start
   * address's own journey; from `get`, the latest act's as it stands now. An adapter that cannot
   * tell leaves it out.
   */
  readonly journey?: Journey | undefined;
}

/**
 * Where the page has been since an act began (decision BW51), as the driver saw it, never a guess:
 * every main-frame address of the tab acted in, and of a tab opened since, each redirect hop
 * included, first to last, however each was set off (the act's own input, a redirect, the page's
 * own script, a timer, a form that sends itself, a refresh). A hop is `late` where it began after
 * the act's own settle wait and the adapter's fixed allowance: the act's journey is what came
 * before. `act` counts this browser's acts, so one act's journey is never read as the next one's.
 * `held` is set where a navigation of this journey that carried one of the person's sealed details
 * to another site was stopped before it left (BW53). `turned` is the host a press their yes bound
 * tried to send its navigation to, on none of the sites that yes named, stopped before it left
 * (BW54).
 */
export interface Journey {
  readonly act: number;
  readonly hops: readonly JourneyHop[];
  readonly held?: true | undefined;
  readonly turned?: string | undefined;
}

export interface JourneyHop {
  readonly url: string;
  readonly late: boolean;
}

/**
 * One site's sign-in, taken from a browser when the person ticked "Keep me signed in" and put
 * back into a later one. It is sealed with the vault under the person's key before anything keeps
 * it, and it never reaches a model. Cookies and `localStorage` for that origin only.
 */
export interface SignInState {
  readonly origin: string;
  readonly cookies: readonly {
    readonly name: string;
    readonly value: string;
    readonly domain: string;
    readonly path: string;
    /** Epoch seconds, or -1 for a session cookie. */
    readonly expires: number;
    readonly httpOnly: boolean;
    readonly secure: boolean;
    readonly sameSite: "Strict" | "Lax" | "None";
  }[];
  readonly localStorage: readonly {
    readonly name: string;
    readonly value: string;
  }[];
}

/** Top-level names that never reach a real business: RFC 2606 and RFC 6761. */
const reservedTopLevels: ReadonlySet<string> = new Set([
  "example",
  "test",
  "invalid",
  "localhost",
]);

/** Second-level names set aside for documentation by RFC 2606. */
const reservedNames = ["example.com", "example.net", "example.org"] as const;

/**
 * Whether a host is a test site, as `CreateBrowser.onlyTestSites` means it: a name set aside for
 * testing, or one of the listed sites or a name under it (decision RV1).
 */
export function isTestHost(host: string, testSites: readonly string[]) {
  const name = host
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "")
    .replace(/^www\./u, "");
  const covers = (key: string) => name === key || name.endsWith(`.${key}`);
  const top = name.slice(name.lastIndexOf(".") + 1);
  return (
    reservedTopLevels.has(top) ||
    reservedNames.some(covers) ||
    testSites.some(covers)
  );
}

/**
 * What a page may ask for by itself once the agent has acted on it (F95, decision CGE4): a
 * picture, a script, a frame, a beacon, a fetch or a pop-up. Until the agent first acts on a page,
 * its requests go where they go and each site is noted as one the page loads from; from the first
 * act on, a request the page makes by itself goes only to the page's own site, a site it loaded from
 * before, or one of `sites` (and every name under one). So text a model typed or chose on a page
 * cannot be carried to a site that page never used. The tab's own address is not decided here:
 * every address the agent opens is decided at the gate.
 */
export interface RequestPolicy {
  /** Hosts, each with every name beneath it, any page may reach after an act (sign-in, payment). */
  readonly sites: readonly string[];
  /**
   * How long after the agent's own press the first window it opens is that press's navigation,
   * going where the same press taking the tab there would (BRF6). Unset or 0, every pop-up is
   * held to `sites`.
   */
  readonly pressOpensWindowMs?: number | undefined;
}

/** The page's side of a request, as `pageRequestAllowed` reads it. */
export interface PageRequestContext {
  /** The address of the page that asks: the document, or a pop-up's opener. */
  readonly pageUrl: string;
  /** The sites that page loaded from before the agent first acted on it. */
  readonly loaded: ReadonlySet<string>;
}

/**
 * Whether a request a page made by itself after an act may go (F95, CGE4): `data:`, `blob:` and
 * `about:` reach no network and go; any other address goes only to the page's own site, a site
 * it loaded from before the act, or a listed site. Anything with no host is refused.
 */
export function pageRequestAllowed(
  url: string,
  policy: RequestPolicy,
  page: PageRequestContext
) {
  const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(url)?.[1]?.toLowerCase();
  if (scheme === "data" || scheme === "blob" || scheme === "about") return true;
  if (
    scheme !== "http" &&
    scheme !== "https" &&
    scheme !== "ws" &&
    scheme !== "wss"
  ) {
    return false;
  }
  const host = hostOfAddress(url);
  if (host === undefined || host === "") return false;
  // A site is `ownSiteOf`'s (BW41): one tenant of a shared hosting name is not the next.
  const site = ownSiteOf(host);
  const own = hostOfAddress(page.pageUrl);
  if (own !== undefined && own !== "" && ownSiteOf(own) === site) return true;
  if (page.loaded.has(site)) return true;
  return policy.sites.some((listed) => {
    const key = listed.toLowerCase().replace(/^www\./u, "");
    return host === key || host.endsWith(`.${key}`);
  });
}

/** The site an address is on, as `pageRequestAllowed` reads one, or nothing for no host. */
export function requestSiteOf(url: string) {
  const host = hostOfAddress(url);
  return host === undefined || host === "" ? undefined : ownSiteOf(host);
}

export interface CreateBrowser {
  readonly workspaceId: string;
  readonly persistProfile: boolean;
  /** http or https only. */
  readonly startUrl?: string;
  readonly idleTimeoutSec?: number;
  readonly viewport?: BrowserViewport;
  readonly locale?: string;
  readonly timezone?: string;
  /** Vendor-only: lets an adapter choose headless when no live view will be opened. */
  readonly takeoverExpected?: boolean;
  /** A site's sign-in the person asked to keep, put back before the first page loads. */
  readonly restore?: SignInState;
  /**
   * Set, the browser reaches test sites only, for every request it makes, redirects, pop-ups
   * and pictures included: the names set aside for testing and these sites, each with everything
   * under it (decision RV1). An adapter that cannot hold a browser to that refuses to open one.
   */
  readonly onlyTestSites?: readonly string[];
  /**
   * The market's own way out (decision BR3): an http proxy, a host and a port with no login,
   * that every request this browser makes leaves through, so a site sees the market's country.
   * Each destination is still checked and pinned first. An adapter that cannot send its traffic
   * that way refuses to open the browser rather than go out from somewhere else.
   */
  readonly egressProxy?: string | undefined;
  /**
   * The market whose way out `egressProxy` is (BR3, decision SXSY3-2): a shop's page is read from
   * the shop's own country where that market names one. An adapter reads that market's way-out
   * login (`BROWSER_EGRESS_PROXY_LOGIN_<MARKET>`) and never another's. The gated port sets it.
   */
  readonly egressMarket?: string | undefined;
  /**
   * Set, this browser reads one page of a shop the plain reader was turned away from (decisions
   * SXSY3-1, SXSY3-2): `country` is the shop's own, ISO 3166 upper case, whose way out it leaves
   * through where the file names one.
   */
  readonly shop?:
    | {
        readonly country?: string | undefined;
      }
    | undefined;
  /**
   * Set, what a page asks for by itself after the agent acted on it is held to the policy, at
   * the browser's own protocol, pop-ups included (F95, decision CGE4). An adapter that cannot
   * hold its browser to it refuses to open one.
   */
  readonly requestPolicy?: RequestPolicy | undefined;
  /**
   * Set, this browser reads a page in the plain reader's place (SXSY3-14 to SXSY3-18), and every
   * request it makes, each redirect's hop, a refresh's and a script's navigation included, meets
   * the reader's own table at its way out before it leaves: none goes to a site the table holds
   * back from every read (`readHeldBack`: a `blocked` site, and LinkedIn). One stopped there makes
   * the page's navigation fail with `BrowserHeldBackError`. An adapter that cannot hold its
   * browser to that refuses to open one.
   */
  readonly heldBack?: SiteTable | undefined;
  /**
   * Set, every http and https request this browser makes is signed with Web Bot Auth, naming our
   * agent (P7; AGP12, AGB-p6-p7-6): `agent` is our https origin, whose key directory lists the key,
   * and each signature lasts `seconds`. An adapter without our agent's key opens the browser
   * unsigned, as before P7.
   */
  readonly botAuth?:
    | { readonly agent: string; readonly seconds: number }
    | undefined;
}

/** Coordinates, for the vision fallback only. The DOM path acts on refs. */
export type BrowserInputAction =
  | {
      readonly type: "click";
      readonly x: number;
      readonly y: number;
      readonly button?: "left" | "right" | "middle";
    }
  | { readonly type: "move"; readonly x: number; readonly y: number }
  | { readonly type: "type"; readonly text: string }
  | { readonly type: "press"; readonly keys: readonly string[] }
  | { readonly type: "scroll"; readonly dx: number; readonly dy: number }
  | { readonly type: "wait"; readonly ms: number };

export type CaptureTarget =
  | {
      readonly kind: "viewport";
      /**
       * `phone`: a picture a phone can read (decision SW5): the column of the page that holds its
       * content, at the page's own layout and never laid out again under a working agent, cut
       * to at most 1.6 times a phone's width so its words stay legible once a chat shrinks it.
       * An adapter that cannot frame it sends the viewport.
       */
      readonly frame?: "phone" | undefined;
    }
  | { readonly kind: "full-page" }
  | { readonly kind: "ref"; readonly ref: string };

export interface NavigationEvent {
  readonly url: string;
  readonly at: string;
}

// The DOM-first path ---------------------------------------------------------------

/**
 * One thing on the page a person could use. A ref is issued by the adapter for this page and
 * means nothing anywhere else. What a field holds is never here when it is a password, a card,
 * a code or anything the vault filled: the adapter leaves it out, whatever the page says.
 */
export interface PageElement {
  readonly ref: string;
  /** A closed set of words: button, link, textbox, checkbox, radio, combobox, option, other. */
  readonly role: string;
  readonly name: string;
  readonly value?: string | undefined;
  readonly checked?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  /** The field is one a person types a secret into: a password, a card or a one-time code. */
  readonly secret?: boolean | undefined;
  /** What kind of field it is, from its own markup: email, tel, name, password and so on. */
  readonly fieldKind?: string | undefined;
  /** What sits over it on the screen, by its own label: a click there lands on that (wave 3b A). */
  readonly covered?: string | undefined;
  /**
   * Found only through the platform's facts (wave 3c K): a script's click listener, a closed
   * shadow root, or the accessibility tree. `shadow` is out of a selector's reach.
   */
  readonly via?: FoundVia | undefined;
}

/** A native dialog the page raised, and what the adapter did with it (decision BW17, wave 3b A). */
export interface DialogSeen {
  readonly type: "alert" | "confirm" | "prompt" | "beforeunload";
  /** The page's own words. Untrusted, bounded. */
  readonly message: string;
  readonly outcome: "accepted" | "dismissed";
  /** Dismissed because accepting it would commit them. Pressed again with a yes, it is accepted. */
  readonly commits?: boolean | undefined;
  /** The ref whose press raised it, when one did. */
  readonly ref?: string | undefined;
}

/** What the page's structure says, read by the adapter and never by a model. */
export interface PageSignals {
  /** A challenge frame or widget from a known challenge provider, or one marked as such. */
  readonly captcha: boolean;
  /** A one-time code field. */
  readonly twoFactor: boolean;
  /** A password field: a logged-in step is next. */
  readonly login: boolean;
  /** The last document came back 401, 403 or 429. */
  readonly blocked: boolean;
  /** The last document came back 451. */
  readonly legalNotice: boolean;
  /** Most of the screen is one canvas, and there is little a ref can reach. */
  readonly canvas: boolean;
}

/** The most hops a snapshot carries (`PageSnapshot.hops`): a reader seeing this many sees no start. */
export const snapshotHopsKept = 32;

export interface PageSnapshot {
  readonly url: string;
  readonly title: string;
  /**
   * The visible text, cut to a bound, with every run of white space one space: one line for the
   * page and one for each frame read. Untrusted. The money readers, the evidence and the
   * fingerprint read this; a check that reads a page by its lines reads `lines`.
   */
  readonly text: string;
  /**
   * The same words with the page's own line breaks, the page's lines then each frame's, each line
   * kept from taking the reading's marks (RC2), up to 12,000 characters, the most a bound press's
   * question reads (decision VC3). Untrusted. For what a press brought, what the page newly says,
   * and a page's own lines standing alone (BA-LINES-FIELD). Every adapter that reads pages fills it.
   */
  readonly lines?: string | undefined;
  /**
   * True only when `lines` holds every line the page shows: nothing was cut at a bound and no frame
   * went unread. A bound press's page is asked about only then (decision VC3), so anything else,
   * left out included, is a page not read whole.
   */
  readonly whole?: boolean | undefined;
  /** How many characters of text the page shows, its frames included, before any cut. For counts. */
  readonly textChars?: number | undefined;
  readonly elements: readonly PageElement[];
  readonly signals: PageSignals;
  /** Status of the last document load, when one was seen. */
  readonly status?: number | undefined;
  /**
   * Every http or https address the browser's tabs asked to load as their page since it opened,
   * oldest first: each redirect's hop, a refresh's and a script's navigation included, at most
   * `snapshotHopsKept` (the newest). So a reader can put each hop to the rules the plain reader
   * puts it to. An adapter that cannot see them leaves it out.
   */
  readonly hops?: readonly string[] | undefined;
  /** Changes whenever the page's structure or text changes, and not otherwise. */
  readonly fingerprint: string;
  /**
   * The page as one indented tree of its text and its elements, each with its ref, in the page's
   * own order and across its frames. Untrusted. Wave 3b A; an adapter that has none leaves it out.
   */
  readonly tree?: string | undefined;
  /** The page was still drawing or loading when it was read. */
  readonly stillLoading?: boolean | undefined;
  /** Native dialogs since the last read. */
  readonly dialogs?: readonly DialogSeen[] | undefined;
  /** Cookie banners and attention overlays closed before this read, by what they were. */
  readonly dismissed?: readonly string[] | undefined;
  /** How each cookie box closed before this read was settled, counted by the run (W19). */
  readonly cookieChoices?:
    | readonly ("rejected" | "necessary_only" | "accepted")[]
    | undefined;
  /**
   * Which see channel answered and what fell back before it, with counts and no page content, for
   * the trace (wave 3c K). `screenshot` means the page's structure read empty on every channel,
   * so only a picture shows it. An adapter with no chain leaves it out.
   */
  readonly see?: SeeTrace | undefined;
}

/** How to read a page. Without options, the see chain starts at the DOM. */
export interface ObserveOptions {
  /**
   * Start the chain at this channel, for a re-read after an action whose effect the last channel
   * missed (wave 3c L's `missed` cause). Never skips a secret rule: every channel masks the same.
   */
  readonly from?: SeeChannel | undefined;
  /**
   * Pop-ups (a cookie box, an overlay) are dismissed before the read only while the page is at
   * exactly this address, checked inside the page itself (BW46): the check of where the browser
   * stands passes an address first, and nothing is pressed on a page it has not passed. Left out,
   * they are dismissed as before; an empty string dismisses nothing.
   */
  readonly dismissAt?: string | undefined;
}

/** What a click would really hit, read off the page at the moment of asking. */
export interface ElementTarget {
  readonly ref?: string | undefined;
  readonly role: string;
  readonly name: string;
  readonly origin: string;
  readonly fieldKind?: string | undefined;
  readonly secret?: boolean | undefined;
  /** Whether it is still there and can be used. */
  readonly enabled: boolean;
  /** The page's own text, line by line, for the total a commit is bound to. Untrusted, bounded. */
  readonly pageText: string;
  /** For a control in a form: the button pressing Enter there would press, wherever it sits. */
  readonly submits?: string | undefined;
  /**
   * What kind of control it is by its element, whatever its role says: one that takes text, where
   * Space types, or a choice (a checkbox, a radio, a select, a slider). None for a button or link.
   */
  readonly field?: "text" | "choice" | undefined;
  /**
   * Every text in the document, shown or hidden, scripts and styles left out, bounded. What is
   * hidden and shown in turn on its own, such as a strip of suggestions, is the same here each
   * time, so the amounts a yes is bound to come from this.
   */
  readonly documentText?: string | undefined;
  /** A field where Enter types a line break: a textarea or an editable region. */
  readonly multiline?: boolean | undefined;
  /** What sits over its middle on the screen, by its own label. A click would land on that. */
  readonly covered?: string | undefined;
  /** It is in a form, so Enter there has a form to submit. */
  readonly inForm?: boolean | undefined;
  /** The address's path, so a consent page is known by it. */
  readonly path?: string | undefined;
  /**
   * The address's query with its `?`, empty or left out when it has none, so a link that only
   * changes it (a listing's next page, sort or filter) is known to load another page (BR11).
   */
  readonly search?: string | undefined;
  /** The text of the smallest box around it that says more than its own name. Untrusted, bounded. */
  readonly nearText?: string | undefined;
  /**
   * The calendar day it is, as the page's own markup writes it (C3): an ISO date (YYYY-MM-DD) on it
   * or on a box it sits in, where the grid round that box holds at least seven such days one after
   * another, as a date picker draws its month. Left out for anything else. Untrusted, and only ever
   * read beside a label that agrees with it (`dayOfAGrid`).
   */
  readonly dayOf?: string | undefined;
  /** For an element inside a frame: the top-level page's origin, while `origin` is the frame's. */
  readonly topOrigin?: string | undefined;
  /** For a link, or a button that submits a form: the path and query it goes to. Untrusted. */
  readonly goesTo?: string | undefined;
  /** The origin `goesTo` is on, where that is not the page's own (KF5, cold audit 100). Untrusted. */
  readonly goesToOrigin?: string | undefined;
  /**
   * The words of the layer it sits in (a dialog, a modal, a fixed or sticky box), bounded, and what
   * that layer holds besides words, so a cookie box's own choice is known for one (W19). Untrusted.
   */
  readonly boxText?: string | undefined;
  readonly boxHolds?: readonly ("card" | "password" | "terms")[] | undefined;
  /** The consent tool whose own box the press sits in, by that tool's container id (KX9). */
  readonly boxTool?: string | undefined;
  /**
   * Where a press of it goes, as far as the page states it (decision BW54): a link's own address,
   * the submitter's `formaction`, or its form's action and method (read off the attributes, so a
   * field named "action" cannot stand in for it); for a field in a form, Enter's form. Left out
   * where the page states none, as for a script's own button. Untrusted: a yes is bound to it.
   */
  readonly destination?: PressDestination | undefined;
}

/** Where a press goes, as the page states it (BW54): its origin, its path and the form's method. */
export interface PressDestination {
  readonly origin: string;
  readonly path: string;
  readonly method?: string | undefined;
}

/** A ref, a point, or whatever has focus now. */
export type ElementPointer =
  | { readonly ref: string }
  | { readonly x: number; readonly y: number }
  | { readonly focused: true };

export type PageAction =
  | {
      readonly type: "click";
      readonly ref: string;
      /**
       * The words of a confirm dialog a yes was bound to. A confirm this press raises is accepted
       * only when it says exactly this, and dismissed otherwise (decision BW17).
       */
      readonly acceptConfirm?: string | undefined;
      /**
       * For a press they said yes to: a confirm it raises is accepted when every number in its
       * words is one of these, the numbers the yes was bound to, so it says nothing new.
       */
      readonly confirmWithin?: readonly string[] | undefined;
      /**
       * Set only for a press the commit gate's yes covered (a pay or book press they approved, or
       * one their yes to our own offer covers): its own journey may carry their sealed details to
       * another site, as the payment page it goes to needs (BW53). No other press may.
       */
      readonly yes?: true | undefined;
      /**
       * For a press their yes bound whose page stated where it goes (BW54, BW58): the sites that
       * yes lets the press's own navigation (the form it submits, the link it follows) go to, each
       * a site as every one-site rule reads it (a host is on one where it is the site or ends with
       * "." and the site). That navigation from the page it was made on, in its tab or a frame of
       * it, to any other site is stopped before it leaves, and the act's journey says where it
       * tried to go (`Journey.turned`); a navigation the page's script sets off is not checked,
       * except as `sendsTo` says. Left out (a press that stated nothing), nothing is checked.
       */
      readonly goes?: readonly string[] | undefined;
      /**
       * Of `goes`, the other site its question named as where it sends the order (BW62): in the
       * press's stretch every top-level navigation from the page's own site, however it is set off
       * (the form's own submission, a link, or the page's script moving the browser), goes only to
       * this site or the page's own; to any other it is stopped. Left out where the question named
       * no other site.
       */
      readonly sendsTo?: string | undefined;
    }
  | { readonly type: "fill"; readonly ref: string; readonly text: string }
  | { readonly type: "select"; readonly ref: string; readonly option: string }
  | { readonly type: "check"; readonly ref: string; readonly checked: boolean }
  /**
   * With a ref, the key goes to that element and nothing else: an adapter focuses it, and refuses
   * if focus is anywhere else when the key goes. With none, to whatever has focus, which the
   * worker's gate allows only for a key that presses nothing.
   */
  | { readonly type: "press"; readonly key: string; readonly ref?: string }
  | { readonly type: "navigate"; readonly url: string }
  | { readonly type: "back" }
  /** The page, or one box that scrolls on its own, by a number of its heights. Never commits. */
  | { readonly type: "scroll"; readonly ref?: string; readonly pages: number }
  /** Find usable elements by words, anywhere in the page, and give each a ref. Never commits. */
  | { readonly type: "find_text"; readonly text: string };

export interface ActOutcome {
  readonly url: string;
  /** A new document loaded because of this. */
  readonly navigated: boolean;
  readonly status?: number | undefined;
  /** For find_text: each match as a reading line, with its ref. */
  readonly found?: readonly string[] | undefined;
  /** For a typed field that is not secret: what it holds afterwards, when that is not what was typed. */
  readonly holds?: string | undefined;
  /** For scroll: whether anything moved. */
  readonly moved?: boolean | undefined;
  /**
   * What the page sent and logged after a mark taken just before this action (wave 3c L, the
   * hear channel). A different channel from the one that acted, so a write the site took counts
   * even when the page looks the same. An adapter with no ears leaves it out.
   */
  readonly heard?: Heard | undefined;
  /** For a press: each rung of the ladder tried, in order, and how it went (wave 3c L). */
  readonly rungs?: readonly RungTried[] | undefined;
  /** For a fill, a choice or a tick: the way in that made the field hold what was asked (BW27). */
  readonly field?: FieldRung | undefined;
  /**
   * For a fill into a field that suggests (BW28): the refs of the suggestions that appeared, as
   * code found them, at most `maxSuggestions`. Refs only: their words are the reading's, screened.
   */
  readonly suggestions?: readonly string[] | undefined;
  /** For such a fill: the one suggestion code matched to what was typed, and pressed (BW28). */
  readonly chose?: string | undefined;
  /** Where the page has been since this act began, as far as it has gone yet (BW51). */
  readonly journey?: Journey | undefined;
}

/**
 * The ways a value goes into a field, gentlest first (BW27), each tried once and each ending in a
 * read-back by code: `direct`, the field's own fill, select or check; `pressed`, one press on the
 * field (or on the box a person presses for a hidden checkbox), then the text typed as keys into
 * what that press focused; `listed`, its list opened and the option pressed, or a hidden native
 * select's option chosen; `dated`, a date typed in the page's own format or walked to on its
 * calendar and its day pressed (BW29).
 */
export const fieldRungs = ["direct", "pressed", "listed", "dated"] as const;
export type FieldRung = (typeof fieldRungs)[number];

/** No fill's result carries more suggestions than this. */
export const maxSuggestions = 8;

/**
 * The ways a press is delivered, gentlest first (wave 3c L): the element's own DOM action through
 * its selector, with every readiness check; trusted protocol input at the node's middle, found by
 * the node itself, which reaches a closed shadow root; a click at a point on its rendered box that
 * hits it, for one partly covered. One click at one point each, never a human-like path.
 */
export const actRungs = ["dom", "input", "point"] as const;
export type ActRung = (typeof actRungs)[number];

/**
 * How one rung went. `delivered`: the press went to the element. `unknown`: input may have gone
 * and nothing says it did not, so it counts as delivered. `unreachable`: this rung cannot find
 * it. `not-ready`: its readiness checks never passed, so nothing was sent. `covered`: something
 * else is on top wherever it could be pressed, so nothing was sent.
 */
export type RungOutcome =
  | "delivered"
  | "unknown"
  | "unreachable"
  | "not-ready"
  | "covered";

export interface RungTried {
  readonly rung: ActRung;
  readonly outcome: RungOutcome;
}

/** No press tries more ways than this. */
export const maxRungs = actRungs.length;

/** The press may have reached its element. */
export function mayHaveDelivered(outcome: RungOutcome) {
  return outcome === "delivered" || outcome === "unknown";
}

/**
 * The next rung to try after these, or undefined to stop, for every adapter alike. A rung is
 * climbed only when the one before sent nothing: once any may have delivered the press, the
 * ladder stops, because a second press of something that landed is how a booking is made twice
 * (decisions BW3, BW4). Never past the bound. When the middle was covered, the next rung aimed at
 * the middle is passed over for a point that hits the element.
 */
export function nextRung(tried: readonly RungTried[]): ActRung | undefined {
  if (tried.some(({ outcome }) => mayHaveDelivered(outcome))) return undefined;
  if (tried.length >= maxRungs) return undefined;
  const used = new Set(tried.map(({ rung }) => rung));
  const covered = tried.at(-1)?.outcome === "covered";
  return actRungs.find(
    (rung) => !used.has(rung) && !(covered && rung === "input")
  );
}

/**
 * What a request's path says it is for, when it says anything (audit of wave 3c, VA1).
 * - `telemetry`: analytics, logging, metrics or tracing. It speaks for nothing the person did.
 * - `query`: a GraphQL or batch endpoint. Such endpoints send reads as POST and answer 200 with
 *   the errors in the body, so a 2xx from one never proves a write was taken.
 */
export type HeardRole = "telemetry" | "query";

const telemetryPath =
  /(?:^|\/)(?:collect|g\/collect|j\/collect|log|logs|logging|event|events|analytics|track|tracking|tracker|beacon|telemetry|metrics|metric|rum|ping|pixel|stats|insights|vitals|web-vitals|sentry|envelope|otel|traces|v1\/traces|batch-events|clientlog|client-log|csp-report|report-uri|reporting)(?:\/|\.[a-z]+$|$)/i;
const queryPath =
  /(?:^|\/)(?:graphql|gql|graph|api\/graphql|batch|_batch|rpc|jsonrpc|trpc)(?:\/|$)/i;

/**
 * The role of a request from its path (no query: the adapter drops it before calling). Pure, so
 * the adapter that holds the path in memory decides it and only the role crosses the port.
 */
export function heardRoleOf(path: string): HeardRole | undefined {
  if (telemetryPath.test(path)) return "telemetry";
  return queryPath.test(path) ? "query" : undefined;
}

/**
 * One request the page sent after the mark. Its path and query never leave the adapter: only the
 * method, the host, what kind of request it was, what its path says it is for and how it ended.
 */
export interface HeardRequest {
  /** Upper case. */
  readonly method: string;
  readonly host: string;
  /** A document load, a script's fetch or XHR, or anything else (pictures, beacons, pings). */
  readonly kind: "document" | "fetch" | "other";
  /** Undefined while it is still out. */
  readonly status?: number | undefined;
  /** It never got an answer: refused, cut or aborted. */
  readonly failed?: boolean | undefined;
  /** What its path says it is for, from `heardRoleOf`. Undefined when the path says nothing. */
  readonly role?: HeardRole | undefined;
}

/** What the adapter heard since a mark. Held in memory for the session only, never stored or logged. */
export interface Heard {
  readonly requests: readonly HeardRequest[];
  /** Console errors the page logged, counted. Their words are the page's and never cross. */
  readonly consoleErrors: number;
  /** Script errors the page threw and nothing caught, counted. */
  readonly pageErrors: number;
}

/**
 * A picture of our own making, drawn from HTML we wrote from a fixed template (wave 3d, T). The
 * page it is drawn in runs no script and reaches nothing: every request is refused but a `data:`
 * address, so a picture inside it has to be fetched by us first and carried in.
 */
export interface RenderCardRequest {
  readonly html: string;
  /** CSS pixels. The card's own height decides how tall the picture is, up to `maxHeight`. */
  readonly width: number;
  readonly maxHeight: number;
  /** Device pixels per CSS pixel, for a sharp picture on a phone. */
  readonly scale: number;
  readonly maxMs: number;
}

export interface RenderedCard {
  readonly bytes: Uint8Array;
  readonly mediaType: "image/png";
  readonly width: number;
  readonly height: number;
}

/**
 * A file going into a page or coming out of one, in memory only: never a path on anyone's disk
 * (decisions FN2 and FN3). Its name and media type are the sender's or the site's word, so a
 * reader sniffs the bytes before trusting either.
 */
export interface PageFile {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** How big a file going into or out of a page may be, and how long a download is waited for. */
export const pageFileLimits = {
  maxBytes: 20 * 1024 * 1024,
  maxFiles: 5,
  downloadWaitMs: 20_000,
} as const;

/** What goes into a page's file field: the field's ref, or a button that opens its chooser. */
export interface UploadRequest {
  readonly ref: string;
  readonly files: readonly PageFile[];
}

/** A file was too big, too many, or the page offered none. Nothing reached the page or the chat. */
export class PageFileRefusedError extends PortError {
  constructor(detail: string) {
    super("browser.file_refused", `That file was not moved: ${detail}.`);
    this.name = "PageFileRefusedError";
  }
}

/**
 * A service's own figures, as its sampler keeps them (observability plan 3.6): gauges at the last
 * minute's highest, counters as totals since it started. Counts and bytes, and a replica's code.
 */
export interface ServiceResources {
  readonly instance: string;
  readonly memoryBytes?: number | undefined;
  readonly memoryLimitBytes?: number | undefined;
  readonly oomKills?: number | undefined;
  readonly cpuSeconds?: number | undefined;
  readonly heapBytes?: number | undefined;
  readonly eventLoopP99Ms?: number | undefined;
  readonly networkRxBytes?: number | undefined;
  readonly networkTxBytes?: number | undefined;
}

/** Why the browser service's supervisor ended a browser (decision ST2). */
export const browserKillReasons = ["memory", "cpu", "orphan"] as const;

/**
 * The browser service's health, as its supervisor and its own sampler see it: how many browsers,
 * their memory and the largest one's, and how many it killed and why. Never a page or whose.
 */
export interface BrowserHealth {
  readonly browsers: number;
  readonly memoryBytes: number;
  readonly largestBrowserBytes: number;
  /** Since the service started. */
  readonly killed: Readonly<
    Record<(typeof browserKillReasons)[number], number>
  >;
  readonly service?: ServiceResources | undefined;
}

export interface BrowserPort {
  capabilities(ctl: Ctl): Promise<BrowserCapabilities>;
  create(request: CreateBrowser, ctl: Ctl): Promise<BrowserSession>;
  /** Null when the session is gone, never a vendor 404. */
  get(id: string, ctl: Ctl): Promise<BrowserSession | null>;
  resize(
    id: string,
    viewport: BrowserViewport,
    ctl: Ctl
  ): Promise<BrowserSession>;
  /** Idempotent. */
  destroy(id: string, ctl: Ctl): Promise<void>;
  findProfileWriter(
    workspaceId: string,
    ctl: Ctl
  ): Promise<BrowserSession | null>;
  /** A debugging-protocol endpoint, for vault autofill and nothing a model writes. */
  debugEndpoint(id: string, ctl: Ctl): Promise<string>;
  /** Read the page. Refs from an earlier snapshot of another page stop working. */
  observe(
    id: string,
    ctl: Ctl,
    options?: ObserveOptions
  ): Promise<PageSnapshot>;
  /** What a ref or a point really is right now. Null when nothing is there. */
  target(
    id: string,
    pointer: ElementPointer,
    ctl: Ctl
  ): Promise<ElementTarget | null>;
  /** One action. Navigation goes through the same refusals as `create`. */
  act(id: string, action: PageAction, ctl: Ctl): Promise<ActOutcome>;
  input(
    id: string,
    actions: readonly BrowserInputAction[],
    ctl: Ctl
  ): Promise<void>;
  /** Masks secret and vault-filled fields itself, so no caller can forget to. */
  capture(id: string, target: CaptureTarget, ctl: Ctl): Promise<Uint8Array>;
  /** The agent's own navigations. What the person did while they held it is left out. */
  navigations(
    id: string,
    since: string,
    ctl: Ctl
  ): AsyncIterable<NavigationEvent>;
  /**
   * Hand the browser to the person, or back. While the person holds it, `observe`, `target`,
   * `act`, `input`, `capture`, `debugEndpoint` and navigation throw `BrowserHeldError`. Handing it
   * back marks what they typed into as theirs first, so the next read cannot show it.
   */
  control(id: string, holder: BrowserHolder, ctl: Ctl): Promise<void>;
  /** Keep it past the idle reaper until `untilMs` (epoch ms), never past its maximum age. */
  hold(id: string, untilMs: number, ctl: Ctl): Promise<void>;
  /** The live view for the person's phone. The gate checks the market allows this reason. */
  openLiveView(
    id: string,
    request: LiveViewRequest,
    ctl: Ctl
  ): Promise<LiveView>;
  /** One origin's sign-in, for the vault to seal. The gate checks the market keeps sign-ins. */
  exportSignIn(id: string, origin: string, ctl: Ctl): Promise<SignInState>;
  /**
   * What the page in front of the browser says it is for: name, price, store and its own pictures,
   * read by `readPageMedia` and nothing a model wrote. Refused while the person holds it.
   */
  readMedia(id: string, ctl: Ctl): Promise<RawPageMedia>;
  /** Draws a card of ours, in a browser of its own that holds nobody's page (`RenderCardRequest`). */
  renderCard(request: RenderCardRequest, ctl: Ctl): Promise<RenderedCard>;
  /**
   * Puts files the person gave into the file field a ref names, or into the chooser that pressing
   * it opens (decision FN2). Nothing is pressed that commits: the worker's gate reads the element
   * first. Refused while the person holds it. An adapter that cannot do this leaves it out.
   */
  upload?(id: string, request: UploadRequest, ctl: Ctl): Promise<ActOutcome>;
  /**
   * Presses what a ref names and keeps the file the page offers, in memory, up to
   * `pageFileLimits.maxBytes` (decision FN3, GAP-72). Every other download a page starts by
   * itself is cancelled. The worker's gate refuses a press that commits before this is called.
   */
  download?(id: string, ref: string, ctl: Ctl): Promise<PageFile>;
  /**
   * Their own details as the vault holds them (a name, an email, a phone, an address line), sealed
   * in the browser's memory as hashes, so wherever a page shows one as text, such as a signed-in
   * header's name, every picture and watched frame paints it over (GAP-73, decision FN10). Never
   * returned, logged or kept past the browser.
   */
  sealShown?(id: string, values: readonly string[], ctl: Ctl): Promise<void>;
  /**
   * The service's health, read once a minute by the scheduler (observability plan 3.6). An adapter
   * whose browsers run in this process, or at a vendor, has none of its own and leaves it out.
   */
  health?(ctl: Ctl): Promise<BrowserHealth>;
}
