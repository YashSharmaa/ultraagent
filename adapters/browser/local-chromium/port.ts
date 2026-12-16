/**
 * Full Chromium on this host, one process per browser. Each has its own profile folder, made for
 * it and deleted with it, and its own way out through the guard in `egress.ts`, so one person's
 * browser shares nothing with another's and none of them can reach the network it runs in.
 * Playwright drives it from this process, over the debugging protocol, with the programs in
 * `core/ports/browser-page.ts` and nothing a model wrote. Nothing is recorded: no video, no
 * trace and no network log, and a picture is taken only when one is asked for, with secrets and
 * personal fields masked by this adapter whatever the caller remembers.
 *
 * Limits held here and not by anyone's good behaviour: how many run at once, how long one may sit
 * idle and how long one may live at all, a memory cap on each page's scripts, no downloads, and a
 * reaper that closes whatever outlives those, whoever forgot it.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, errors } from "playwright-core";
import { z } from "zod";
import type {
  BrowserContext,
  Dialog,
  Frame,
  Locator,
  Page,
  Response,
} from "playwright-core";
import {
  dismissPopups,
  fellBack,
  findText,
  frameAttribute,
  inPage,
  readPage,
  readTarget,
  refAttribute,
  scrollPage,
  seeTrace,
  seesMore,
  settlePage,
  thinness,
} from "@core/ports/browser-page";
import { pageMediaReadOptions, readPageMedia } from "@core/ports/page-media";
import {
  holdDetailsOut,
  holdPageRequests,
  holdPressDestination,
} from "./requests";
import type { PageRequests } from "./requests";
import { botSignerOf, signRequests } from "./bot-auth";
import type { RawPageMedia } from "@core/ports/page-media";
import type {
  Dismissed,
  PageReading,
  ReadPageOptions,
  SeeChannel,
  SeeFallback,
  TargetReading,
} from "@core/ports/browser-page";
import {
  BrowserBusyError,
  BrowserFocusMovedError,
  BrowserGoneError,
  BrowserHeldBackError,
  BrowserHeldError,
  BrowserPageTimeoutError,
  BrowserRefusedError,
  BrowserSiteRefusedError,
  BrowserStepFailedError,
  PageFileRefusedError,
  honestUserAgent,
  mayHaveDelivered,
  nextRung,
  pageFileLimits,
  requestSiteOf,
  snapshotHopsKept,
} from "@core/ports/browser";
import type {
  ActOutcome,
  ActRung,
  FieldRung,
  RungOutcome,
  RungTried,
  BrowserPort,
  DialogSeen,
  BrowserSession,
  CaptureTarget,
  CreateBrowser,
  ElementPointer,
  NavigationEvent,
  PageAction,
  PageFile,
  PageSnapshot,
} from "@core/ports/browser";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { createCardRenderer } from "./cards";
import { newEnricher } from "./cdp-enrich";
import type { Enricher } from "./cdp-enrich";
import { newEars } from "./ears";
import type { Ears } from "./ears";
import {
  checkAddress,
  egressProxyOf,
  egressLoginName,
  heldBackDetail,
  refusedHeader,
  startEgressGuard,
} from "./egress";
import { capturePicture, sealShownDetail } from "./frames";
import { payCodesOn } from "./pay-codes";
import { newHand, withPersonControl } from "./hand";
import type { AgentBrowserPort, Hand } from "./hand";
import { checkField, coded, fillField, selectField } from "./fields/ladder";
import { pressGuard } from "./fields/programs";
import type { PressGuard } from "./fields/programs";
import type { FieldDeps, Filled } from "./fields/ladder";
import { newCauses } from "./causes";
import type { Causes } from "./causes";
import { newRungs } from "./rungs";
import type { Rungs } from "./rungs";
import { restoreSignIn } from "./signin";
import type { EgressGuard } from "./egress";

const adapterId = "local-chromium";

/** What one host runs at once. Each is a whole Chromium, so this is about memory. */
const maxBrowsers = 4;
const defaultIdleMs = 10 * 60 * 1000;
const maxIdleMs = 60 * 60 * 1000;
/** However busy, no browser outlives this. A job that needs longer starts a new one. */
const maxAgeMs = 2 * 60 * 60 * 1000;
const reapEveryMs = 30_000;
const launchMs = 20_000;
const navigationMs = 15_000;
const actionMs = 5000;
/** How long a click has to start a navigation before it is taken not to have. */
const navigationStartMs = 600;
const maxText = 6000;
/**
 * The page's lines, frames and all, as a bound press's question reads them (decision VC3), and
 * each frame's share of them. Past either, the reading is not whole (BA-LINES-FIELD).
 */
const maxLines = 12_000;
const maxFrameLines = 2000;
const maxElements = 150;
/** The whole reading's bound, frames and all. */
const maxTree = 40_000;
/** After an action: the DOM quiet this long, or this cap, and few requests still out. */
const quietMs = 300;
/** The DOM's quiet after a navigation's DOMContentLoaded, before the next reading's own wait. */
const afterNavigationQuietMs = 100;
const settleCapMs = 2000;
/**
 * BW51's bound on an act's journey: after its own settle wait, this long more, the time a
 * navigation already has here to arrive (`navigationMs`). A hop begun later is nobody's.
 */
const transitMs = navigationMs;
/**
 * How long a press's result waits for a check of where it goes that is still deciding (BW62):
 * that check's own wait for the browser's word on a navigation's cause, and a little more.
 */
const pressDecidedMs = 500;
const busyRequests = 2;
/** Before the first read of a page: load and network idle, or this cap. */
const firstReadCapMs = 3000;
/**
 * A field that suggests as it is typed into gets up to this long to draw its suggestions, ended as
 * soon as the same list shows twice: a list that loads 800 ms after the typing is still found (BW28).
 */
const suggestWaitMs = 1500;
/** How long a fill's own field is read back for once it acted: it is there, or the act is over. */
const holdsReadMs = 1000;
const maxFrames = 8;

/**
 * Chromium's words for a site that dropped, reset or refused the connection or answered with
 * nothing, as when an airline's edge drops a browser it does not want (decision IX1). A timeout is not
 * among them: a slow page is not a refusal.
 */
const droppedByTheSite =
  /net::ERR_(?:CONNECTION_(?:CLOSED|RESET|REFUSED|ABORTED)|EMPTY_RESPONSE|TUNNEL_CONNECTION_FAILED|HTTP2_PROTOCOL_ERROR|SSL_PROTOCOL_ERROR|INVALID_HTTP_RESPONSE)\b/u;
const siteDropped = (cause: unknown) =>
  cause instanceof Error && droppedByTheSite.test(cause.message);
const defaultViewport = { width: 1280, height: 800 } as const;

/** A browser that reads its own user agent and reaches nothing: its proxy is a closed port. */
const offlineFlags = [
  "--proxy-server=http://127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
  "--disable-background-networking",
  "--disable-component-update",
] as const;

/**
 * Chromium's own user agent, read once from a browser of its own that opens no page and reaches
 * nothing, so every browser after it can be started saying what it is from its first request
 * (decision BR1).
 */
async function ownUserAgentOf(executablePath: string) {
  const reader = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: true,
    args: [...offlineFlags],
    timeout: launchMs,
  });
  try {
    const page = await reader.newPage();
    return z
      .string()
      .min(1)
      .max(400)
      .parse(await page.evaluate(() => navigator.userAgent));
  } finally {
    await reader.close().catch(() => undefined);
  }
}

const chromiumFlags = [
  // Vault autofill speaks the protocol itself, on this loopback port only.
  "--remote-debugging-port=0",
  "--remote-debugging-address=127.0.0.1",
  // Nothing goes round the guard: no QUIC, no prefetched names, no UDP from WebRTC.
  "--proxy-bypass-list=<-loopback>",
  "--disable-quic",
  "--dns-prefetch-disable",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-breakpad",
  "--no-pings",
  "--js-flags=--max-old-space-size=512",
  "--renderer-process-limit=4",
] as const;

interface LiveBrowser {
  readonly id: string;
  /**
   * The sites whose pages moved focus away from a field while it was typed into (BW38): a secret
   * or a detail of theirs is never typed by keys into them again in this browser.
   */
  readonly focusMovers: Set<string>;
  readonly workspaceId: string;
  readonly createdAt: number;
  readonly idleMs: number;
  lastUsedAt: number;
  readonly context: BrowserContext;
  readonly guard: EgressGuard;
  readonly profileDir: string;
  readonly navigations: NavigationEvent[];
  page: Page;
  /** Every tab still open, oldest first, so a pop-up that closes hands the work back. */
  readonly tabs: Page[];
  lastStatus: number | undefined;
  lastRefused: boolean;
  /**
   * The hosts the page's own navigations asked for, each hop of a redirect too, and when: a
   * refusal is said as the page's only when it is one of these (decision RR9).
   */
  readonly pageHosts: { readonly host: string; readonly at: number }[];
  /**
   * Every http or https address the tabs asked to load as their page, each hop of a redirect too,
   * oldest first, the newest `snapshotHopsKept` (`PageSnapshot.hops`).
   */
  readonly hops: string[];
  closing: Promise<void> | undefined;
  /** Each frame's ref prefix, kept for as long as the frame lives. */
  readonly frameIds: WeakMap<Frame, string>;
  nextFrame: number;
  /** Requests out now, on every tab. */
  inflight: number;
  /** Dialogs since the last read. */
  dialogs: DialogSeen[];
  /** The confirm words a yes was bound to, for the press going now. */
  acceptConfirm: string | undefined;
  /** The numbers a yes for the press going now was bound to. */
  confirmWithin: readonly string[] | undefined;
  /** The ref being pressed now, for the dialog it raises. */
  pressing: string | undefined;
  /** The address the last read was of, so a new page waits for its load once. */
  readUrl: string | undefined;
  /** Who holds it, and what the person typed, sealed (wave 3b B, `hand.ts`). */
  readonly hand: Hand;
  /** What its pages send and log, in memory only, for checking an action (wave 3c L, `ears.ts`). */
  readonly ears: Ears;
  /** A download the worker asked for is being waited on; every other one is cancelled (FN3). */
  downloading: boolean;
  /** Set when the browser was opened under a request policy (F95, CGE4). */
  readonly requests: PageRequests | undefined;
  /** Where the browser has been since its latest act began, every hop (BW51, `causes.ts`). */
  readonly causes: Causes;
  /** Set once a detail of theirs is sealed: the check that keeps it on its site (BW53). */
  detailsHeld: Promise<void> | undefined;
  /** Set at the first press their yes bound: the check that it goes where that yes named (BW54). */
  destinationHeld: Promise<void> | undefined;
  /** The tabs whose navigations the browser says the cause of, to that check (D1). */
  readonly askedFrom: WeakMap<Page, Promise<void>>;
}

function sessionOf(live: LiveBrowser): BrowserSession {
  return {
    id: live.id,
    createdAt: new Date(live.createdAt).toISOString(),
    active: live.closing === undefined,
    writable: false,
    viewport: live.page.viewportSize() ?? undefined,
    // Read off the tab as it stands, nothing done on it (BW46).
    url: live.page.url(),
    // Where it has been since its latest act began (BW51).
    journey: live.causes.journey(),
  };
}

/**
 * Once a detail of theirs is sealed in this browser, every top-level navigation that would carry
 * one to another site is checked before it leaves (BW53, `holdDetailsOut`). Set up once, and only
 * then, so a browser holding nothing of theirs routes nothing more.
 */
async function keepDetailsOn(browser: LiveBrowser) {
  if (!browser.hand.shown.armed) return;
  browser.detailsHeld ??= holdDetailsOut(browser.context, {
    carries: (text) => browser.hand.shown.carries(text),
    mayCarry: () => browser.causes.mayCarry(),
    personHolds: () => browser.hand.holder === "person",
    stopped: () => {
      browser.causes.held();
    },
    workingTab: () => browser.page,
  });
  await browser.detailsHeld;
}

/**
 * The check that a press their yes bound goes where that yes named (BW54, `holdPressDestination`),
 * set up at the first such press, so a browser no yes bound routes nothing more.
 */
async function keepPressBound(browser: LiveBrowser) {
  browser.destinationHeld ??= holdPressDestination(browser.context, {
    checking: () => browser.causes.checking(),
    personHolds: () => browser.hand.holder === "person",
    knowsHow: (url) => browser.causes.knowsHow(url),
    howMatters: (inFrame) => browser.causes.howMatters(inFrame),
    deciding: (on) => {
      browser.causes.deciding(on);
    },
    goes: (tab, url, host, inFrame) =>
      browser.causes.destinationGoes(tab, url, host, inFrame),
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  });
  await browser.destinationHeld;
  await askedFrom(browser, browser.page);
}

const requestedWire = z.object({ url: z.string(), reason: z.string() });

/**
 * The browser's own word on how each navigation a tab asks for was asked (Chromium's
 * `Page.frameRequestedNavigation`: a form's submission, a link followed, a script's move), for
 * the check of where a bound press goes (the round's D1). Set once per tab, at its first such
 * press; a tab the protocol cannot reach says nothing, and its press's own navigation is then
 * checked as the closed side has it (`Causes.destinationGoes`).
 */
async function askedFrom(browser: LiveBrowser, page: Page) {
  let watching = browser.askedFrom.get(page);
  if (watching === undefined) {
    watching = (async () => {
      try {
        const session = await browser.context.newCDPSession(page);
        session.on("Page.frameRequestedNavigation", (event) => {
          const read = requestedWire.safeParse(event);
          if (read.success) {
            browser.causes.requested(read.data.url, read.data.reason);
          }
        });
        await session.send("Page.enable");
      } catch {
        // A tab the protocol cannot reach says nothing: its press's own navigation is checked
        // as the closed side has it.
      }
    })();
    browser.askedFrom.set(page, watching);
  }
  await watching;
}

/**
 * The error a refusal of the way out's is said as: a site the reader's table holds back is that
 * stop (`BrowserHeldBackError`), never the site refusing the browser; anything else as before.
 */
function refusalOf(detail: string) {
  return detail === heldBackDetail
    ? new BrowserHeldBackError()
    : new BrowserRefusedError(detail);
}

/**
 * The guard's last refusal since a moment of the page being opened: its own address, or a hop of
 * its redirects. Never a background request, the page's own or Chromium's: on 2026-11-09 Chrome's
 * own connection to `mtalk.google.com:5228` was said as Air India Express refusing the browser
 * with "that port is not a website", when the airline had answered 200 (decision RR9).
 */
function refusedSince(browser: LiveBrowser, since: number, url?: string) {
  const hosts = new Set(
    browser.pageHosts.filter(({ at }) => at >= since).map(({ host }) => host)
  );
  const asked = url === undefined ? undefined : URL.parse(url)?.host;
  if (asked !== undefined) hosts.add(asked);
  return browser.guard.refusals
    .filter(({ at }) => at >= since)
    .findLast((refusal) => hosts.has(URL.parse(refusal.url)?.host ?? ""));
}

function refSelector(ref: string) {
  if (!/^(?:f\d{1,3}:)?e\d{1,6}$/u.test(ref))
    throw new BrowserRefusedError("that is not a ref");
  return `[${refAttribute}="${ref}"]`;
}

/** The frame a ref belongs to: "f2:e5" is in frame f2, "e5" in the page itself. */
function frameOfRef(browser: LiveBrowser, ref: string): Frame {
  refSelector(ref);
  const id = /^(f\d{1,3}):/u.exec(ref)?.[1];
  if (id === undefined) return browser.page.mainFrame();
  const frame = browser.page
    .frames()
    .find((candidate) => browser.frameIds.get(candidate) === id);
  if (!frame) throw new BrowserRefusedError("that frame is gone");
  return frame;
}

/** The type a downloaded file's name says it is. A reader sniffs the bytes before trusting it. */
function mediaTypeOfName(name: string) {
  const extension = name.toLowerCase().split(".").at(-1) ?? "";
  const known = new Map([
    ["pdf", "application/pdf"],
    ["png", "image/png"],
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["csv", "text/csv"],
    ["txt", "text/plain"],
    [
      "xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    [
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    ["ics", "text/calendar"],
  ]);
  return known.get(extension) ?? "application/octet-stream";
}

/** What an action's own callback hands out past `withNavigation`, which settles it. */
interface Handed<T> {
  value?: T | undefined;
}

function locate(browser: LiveBrowser, ref: string): Locator {
  return frameOfRef(browser, ref).locator(refSelector(ref));
}

/** What a page program handed back, held to its shape, or the fallback when it failed. */
async function evaluated<T>(
  frame: Frame,
  source: string,
  schema: z.ZodType<T>,
  fallback: T
): Promise<T> {
  try {
    return schema.parse(await frame.evaluate(source));
  } catch {
    return fallback;
  }
}

/** Every number in some words, its separators taken out: "$1,084.00" is "108400". */
function numbersIn(words: string) {
  return (words.match(/\d[\d.,'’ ]*\d|\d/gu) ?? []).map((number) =>
    number.replace(/[^\d]/gu, "")
  );
}

/**
 * Words in a confirm that change an account or start a charge the yes did not name: deleting or
 * closing it, its email, password or sign-in, a plan, a subscription, a card kept on file.
 */
const accountChange =
  /(?<![\p{L}\p{N}])(?:account|e-?mail|password|passcode|sign[- ]?in|log[- ]?in|subscri\p{L}*|plan|premium|upgrade|membership|card on file|saved cards?|delete|deactivate|close|erase|remove)(?![\p{L}\p{N}])/iu;

/**
 * Whether a confirm raised by a press a yes was bound to is that same yes: it names at least one
 * number, every number it names is one the yes saw on the page, and it changes no account and
 * starts no plan. A confirm with no number says nothing the yes saw, so it is dismissed and the
 * worker asks with its words (requirement R1 of the wave 3b recheck, decision RC2).
 */
function withinTheYes(message: string, within: readonly string[]) {
  const found = numbersIn(message);
  return (
    found.length > 0 &&
    found.every((number) => within.includes(number)) &&
    !accountChange.test(message)
  );
}

/** Words of a dialog, bounded and on one line. */
function dialogWords(dialog: Dialog) {
  return dialog.message().replace(/\s+/gu, " ").trim().slice(0, 300);
}

/** Poll a condition every 25 ms, for at most this long. Counted, so no clock can stall it. */
async function until(done: () => boolean, capMs: number) {
  for (let waited = 0; !done() && waited < capMs; waited += 25) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Polling what the page is doing, briefly.
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The site a page is on, as the request policy reads one, or the page's address where it has none. */
function siteOfPage(page: Page) {
  return requestSiteOf(page.url()) ?? page.url();
}

/**
 * A failure of the driver on the page, as this port says it (BW34, BW35): a port error as it is;
 * the driver's wait that ran out as the page's timeout; any other error as a step the page would
 * not let finish. The driver's message stays the error's cause, which no reader hands a model.
 */
function onThePage<T>(work: Promise<T>): Promise<T> {
  return work.catch((cause: unknown) => {
    if (cause instanceof PortError) throw cause;
    if (cause instanceof errors.TimeoutError) {
      throw new BrowserPageTimeoutError(cause);
    }
    throw new BrowserStepFailedError(cause);
  });
}

/** A page's media reading, held to its outline: a page cannot hand back something else. */
const rawMediaSchema: z.ZodType<RawPageMedia> = z.object({
  url: z.string().max(4000),
  title: z.string().max(400),
  meta: z.array(z.tuple([z.string().max(200), z.string().max(2000)])).max(200),
  jsonLd: z.array(z.string().max(pageMediaReadOptions.maxJsonLdChars)).max(8),
  images: z
    .array(
      z.object({
        src: z.string().max(4000),
        alt: z.string().max(200),
        width: z.number(),
        height: z.number(),
        shownWidth: z.number(),
        shownHeight: z.number(),
        context: z.string().max(300).optional(),
      })
    )
    .max(pageMediaReadOptions.maxImages),
  links: z
    .array(
      z.object({
        rel: z.string().max(200),
        href: z.string().max(4000),
        sizes: z.string().max(200),
      })
    )
    .max(20),
  focus: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
      viewportWidth: z.number(),
    })
    .optional(),
  payLinks: z.array(z.string().max(1000)).max(3).optional(),
});

export function createLocalChromiumPort(deps: AdapterDeps): BrowserPort {
  const executablePath = deps.env.CHROMIUM_PATH;
  const browsers = new Map<string, LiveBrowser>();
  const cards = createCardRenderer(executablePath, adapterId);
  let reaper: ReturnType<typeof setInterval> | undefined;
  /** Our agent's key for Web Bot Auth (P7), read once; none and browsing stays unsigned. */
  const botSigner = botSignerOf(deps.env.AGENT_CARD_SIGNING_KEY);
  /** What every browser here says it is (BR1), once read. A failed read is tried again. */
  let userAgent: Promise<string> | undefined;
  let userAgentRead: string | undefined;
  const userAgentOf = (path: string) => {
    userAgent ??= ownUserAgentOf(path).then(
      (own) => {
        userAgentRead = honestUserAgent(own);
        return userAgentRead;
      },
      (cause: unknown) => {
        userAgent = undefined;
        throw cause;
      }
    );
    return userAgent;
  };

  const close = (live: LiveBrowser) => {
    live.closing ??= (async () => {
      browsers.delete(live.id);
      await live.context.close().catch(() => undefined);
      await live.guard.close().catch(() => undefined);
      await rm(live.profileDir, { recursive: true, force: true }).catch(
        () => undefined
      );
      if (browsers.size === 0 && reaper) {
        clearInterval(reaper);
        reaper = undefined;
      }
    })();
    return live.closing;
  };

  /** On a timer, and before anything that counts what is open, so a stale one never blocks. */
  const reap = () => {
    const now = deps.now();
    for (const live of browsers.values()) {
      // A hold for the person keeps it past idle, never past its age.
      const idle =
        now - live.lastUsedAt > live.idleMs && now > live.hand.heldUntil;
      if (idle || now - live.createdAt > maxAgeMs) {
        void close(live);
      }
    }
  };

  const live = (id: string) => {
    const found = browsers.get(id);
    if (!found || found.closing) throw new BrowserGoneError(id);
    // While the person holds it, everything the agent can do is refused here (plan 3.5).
    if (found.hand.holder === "person") throw new BrowserHeldError();
    found.lastUsedAt = deps.now();
    return found;
  };

  const watch = (browser: LiveBrowser, page: Page) => {
    // A download nobody asked for is cancelled at once, so a page cannot leave files behind: only
    // `download` keeps one, in memory, and deletes Chromium's copy (decision FN3).
    page.on("download", (offered) => {
      if (!browser.downloading) void offered.cancel().catch(() => undefined);
    });
    // Decision BW17: an alert is accepted, a prompt dismissed, a page that asks before it is left
    // let go. A confirm is accepted only when a yes was bound to exactly its words; any other is
    // dismissed and said in the next reading, and the worker decides whether it commits.
    page.on("dialog", (dialog: Dialog) => {
      const message = dialogWords(dialog);
      const type = dialog.type();
      const within = browser.confirmWithin;
      const accept =
        type === "alert" ||
        type === "beforeunload" ||
        (type === "confirm" &&
          ((browser.acceptConfirm !== undefined &&
            browser.acceptConfirm === message) ||
            (within !== undefined && withinTheYes(message, within))));
      browser.dialogs.push({
        type:
          type === "alert" || type === "prompt" || type === "beforeunload"
            ? type
            : "confirm",
        message,
        outcome: accept ? "accepted" : "dismissed",
        ref: browser.pressing,
      });
      if (browser.dialogs.length > 20) browser.dialogs.shift();
      void (accept ? dialog.accept() : dialog.dismiss()).catch(() => undefined);
    });
    browser.ears.listen(page);
    browser.causes.watch(page);
    page.on("request", () => {
      browser.inflight += 1;
    });
    const finished = () => {
      browser.inflight = Math.max(0, browser.inflight - 1);
    };
    page.on("requestfinished", finished);
    page.on("requestfailed", finished);
    page.on("close", () => {
      const at = browser.tabs.indexOf(page);
      if (at !== -1) browser.tabs.splice(at, 1);
      if (browser.page === page) {
        const back = browser.tabs.at(-1);
        if (back) browser.page = back;
      }
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      browser.navigations.push({
        url: frame.url(),
        at: new Date(deps.now()).toISOString(),
      });
      if (browser.navigations.length > 500) browser.navigations.shift();
    });
    page.on("request", (request) => {
      if (
        !request.isNavigationRequest() ||
        request.frame() !== page.mainFrame()
      ) {
        return;
      }
      const address = URL.parse(request.url());
      if (address?.protocol === "http:" || address?.protocol === "https:") {
        browser.hops.push(address.href);
        if (browser.hops.length > snapshotHopsKept) browser.hops.shift();
      }
      const host = address?.host;
      if (host === undefined || host === "") return;
      browser.pageHosts.push({ host, at: deps.now() });
      if (browser.pageHosts.length > 50) browser.pageHosts.shift();
    });
    page.on("response", (response: Response) => {
      if (
        response.request().isNavigationRequest() &&
        response.frame() === page.mainFrame()
      ) {
        browser.lastStatus = response.status();
        browser.lastRefused = response.headers()[refusedHeader] === "1";
      }
    });
  };

  /** The newest tab is the one being worked in. A site that opens one moves the work there. */
  const adopt = (browser: LiveBrowser, page: Page) => {
    browser.page = page;
    browser.tabs.push(page);
    watch(browser, page);
  };

  /**
   * Wait for the page to finish what an action set off: the DOM quiet for 300 ms and at most two
   * requests out, capped at 2 s (Browser Use's stability wait, `dom_watchdog.py` 264-290, re-done
   * with Playwright's own request events). Says whether it was still busy at the cap.
   */
  const settle = async (browser: LiveBrowser, quietFor = quietMs) => {
    const started = deps.now();
    const { quiet } = await evaluated(
      browser.page.mainFrame(),
      inPage(settlePage, { quietMs: quietFor, capMs: settleCapMs }),
      z.object({ quiet: z.boolean() }),
      { quiet: false }
    );
    while (
      browser.inflight > busyRequests &&
      deps.now() - started < settleCapMs
    ) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Polling what is still out, briefly.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return !quiet || browser.inflight > busyRequests;
  };

  /** A page newly arrived at waits for its load and the network to go quiet, capped at 3 s. */
  const firstRead = async (browser: LiveBrowser) => {
    const { page } = browser;
    if (browser.readUrl === page.url()) return;
    browser.readUrl = page.url();
    const cap = AbortSignal.timeout(firstReadCapMs);
    await Promise.race([
      page
        .waitForLoadState("load", { timeout: firstReadCapMs })
        .then(() =>
          page.waitForLoadState("networkidle", { timeout: firstReadCapMs })
        )
        .catch(() => undefined),
      new Promise((resolve) => {
        cap.addEventListener("abort", resolve, { once: true });
      }),
    ]);
  };

  /** Each child frame's prefix, given once and kept, and marked on its iframe element. */
  const markFrames = async (browser: LiveBrowser) => {
    const { page } = browser;
    const children = page
      .frames()
      .filter((frame) => frame !== page.mainFrame() && !frame.isDetached())
      .slice(0, maxFrames);
    await Promise.all(
      children.map(async (frame) => {
        let id = browser.frameIds.get(frame);
        if (id === undefined) {
          browser.nextFrame += 1;
          id = `f${String(browser.nextFrame)}`;
          browser.frameIds.set(frame, id);
        }
        const element = await frame.frameElement().catch(() => undefined);
        await element
          ?.evaluate(
            (node, [name, value]) => {
              if (node instanceof Element) {
                node.setAttribute(name ?? "", value ?? "");
              }
            },
            [frameAttribute, id]
          )
          .catch(() => undefined);
        await element?.dispose().catch(() => undefined);
      })
    );
    return children;
  };

  /** The platform's facts for each target, over its own protocol session (`cdp-enrich.ts`). */
  const enrichers = new WeakMap<BrowserContext, Enricher>();
  const enricherOf = (browser: LiveBrowser) => {
    let found = enrichers.get(browser.context);
    if (!found) {
      found = newEnricher(() => browser.context);
      enrichers.set(browser.context, found);
    }
    return found;
  };

  /**
   * One target read: with the platform's facts when it has a session of its own, and by the plain
   * reader when it has none or the protocol failed. The `ax` outline has no plain fallback.
   */
  const readOne = async (
    browser: LiveBrowser,
    target: Page | Frame,
    options: ReadPageOptions,
    outline: boolean
  ) => {
    const enriched = await enricherOf(browser)
      .read(target, options, outline)
      .catch(() => undefined);
    if (enriched || outline) return enriched;
    const reading: PageReading = await target.evaluate(
      inPage(readPage, options)
    );
    return { reading, ms: 0 };
  };

  /**
   * The whole page read, through the see chain (wave 3c K, decision SE2): the DOM reader fed the
   * platform's facts; then, when that reads empty or thin, frames and all, the accessibility
   * tree's outline of the page; then a picture, when what is left still reads empty or thin. Each
   * frame is read on its own, cross-origin ones included, its tree put where its iframe sits and
   * its refs given the frame's prefix. The trace says which channel answered and what fell back.
   */
  const readAll = async (browser: LiveBrowser, from: SeeChannel = "dom") => {
    const { page } = browser;
    const children = await markFrames(browser);
    // Every frame on the page, so one past `maxFrames`, never read, is known to be there.
    const framesOnPage = page
      .frames()
      .filter(
        (frame) => frame !== page.mainFrame() && !frame.isDetached()
      ).length;
    const options: ReadPageOptions = {
      maxText,
      maxElements,
      maxTree,
      maxLines,
    };
    const fallbacks: SeeFallback[] = [];
    let channel: SeeChannel = "dom";
    let enrichMs = 0;
    const [domRead, inner] = await Promise.all([
      from === "ax"
        ? Promise.resolve(undefined)
        : readOne(browser, page, options, false),
      Promise.all(
        children.map(async (frame) => {
          const id = browser.frameIds.get(frame) ?? "";
          let read: { reading: PageReading; ms: number } | undefined;
          try {
            read = await readOne(
              browser,
              frame,
              {
                maxText: 2000,
                maxElements: 60,
                maxTree: 8000,
                prefix: `${id}:`,
                maxLines: maxFrameLines,
              },
              false
            );
          } catch {
            // A frame that went away while being read is left out.
          }
          let origin = "";
          try {
            origin = new URL(frame.url()).host;
          } catch {
            // A frame whose address cannot be read is named by nothing.
          }
          // One still there that could not be read is a part of the page nobody read.
          return { id, origin, read, unread: !read && !frame.isDetached() };
        })
      ),
    ]);
    const framesSize = inner.reduce(
      (sum, { read }) => ({
        elements: sum.elements + (read?.reading.elements.length ?? 0),
        textChars:
          sum.textChars +
          (read?.reading.textChars ?? read?.reading.text.length ?? 0),
      }),
      { elements: 0, textChars: 0 }
    );
    const sizeOf = (reading: PageReading | undefined) => ({
      elements: (reading?.elements.length ?? 0) + framesSize.elements,
      textChars:
        (reading?.textChars ?? reading?.text.length ?? 0) +
        framesSize.textChars,
    });
    enrichMs += domRead?.ms ?? 0;
    let first = domRead;
    let thin = first ? thinness(sizeOf(first.reading)) : undefined;
    if (from === "ax" || thin !== undefined) {
      if (first && thin) fallbacks.push(fellBack("dom", thin));
      const outlined = await readOne(browser, page, options, true);
      enrichMs += outlined?.ms ?? 0;
      if (!outlined) {
        fallbacks.push(fellBack("ax", "error"));
      } else if (
        !first ||
        seesMore(sizeOf(outlined.reading), sizeOf(first.reading))
      ) {
        first = outlined;
        channel = "ax";
        thin = thinness(sizeOf(outlined.reading));
      } else {
        fallbacks.push(fellBack("ax", "no-better"));
      }
    }
    // Nothing read the page at all: the plain reader, so a reading always comes back.
    const main: PageReading =
      first?.reading ?? (await page.evaluate(inPage(readPage, options)));
    if (!first) thin = thinness(sizeOf(main));
    // What is left still reads empty or thin: only a picture shows this page.
    const outlineTried =
      channel === "ax" ||
      fallbacks.some((fallback) => fallback.channel === "ax");
    if (from === "screenshot" || (thin !== undefined && outlineTried)) {
      // Each channel passed over once: the one that answered last, unless it is already listed.
      if (
        thin !== undefined &&
        !fallbacks.some((fallback) => fallback.channel === channel)
      ) {
        fallbacks.push(fellBack(channel, thin));
      }
      channel = "screenshot";
    }

    let tree = main.tree;
    const elements = [...main.elements];
    let text = main.text;
    let fingerprint = main.fingerprint;
    let enrichedFrames = 0;
    const enriched = {
      clickables: main.enriched?.clickables ?? 0,
      closedShadowRoots: main.enriched?.closedShadowRoots ?? 0,
      axNames: main.enriched?.axNames ?? 0,
      axRoles: main.enriched?.axRoles ?? 0,
    };
    for (const { id, origin, read } of inner) {
      if (!read) continue;
      const { reading } = read;
      enrichMs += read.ms;
      elements.push(...reading.elements);
      text = `${text}\n${reading.text}`.slice(0, maxText * 2);
      fingerprint = `${fingerprint}.${reading.fingerprint}`;
      if (reading.enriched) {
        enrichedFrames += 1;
        enriched.clickables += reading.enriched.clickables;
        enriched.closedShadowRoots += reading.enriched.closedShadowRoots;
        enriched.axNames += reading.enriched.axNames;
        enriched.axRoles += reading.enriched.axRoles;
      }
      const marker = new RegExp(`^( *)\\|IFRAME\\| ${id}\\b.*$`, "mu");
      const found = marker.exec(tree);
      const indent = found?.[1] ?? "";
      const block = [
        `${indent}|IFRAME| ${id} from ${origin}`,
        ...reading.tree.split("\n").map((line) => `${indent}  ${line}`),
      ].join("\n");
      tree = found
        ? `${tree.slice(0, found.index)}${block}${tree.slice(found.index + found[0].length)}`
        : `${tree}\n${block}`;
    }
    if (tree.length > maxTree) {
      tree = `${tree.slice(0, maxTree)}\n[reading cut at ${String(maxTree)} characters]`;
    }
    // The page's lines, then each frame's read, for the checks that read a page by its lines, and
    // whether that is all it shows: no part cut at its bound, no frame left unread, nothing past the
    // joined bound (BA-LINES-FIELD; decision VC3, frames included). A line the joined bound would
    // cut is left out whole.
    const joined = [
      main.lines ?? "",
      ...inner.map(({ read }) => read?.reading.lines ?? ""),
    ]
      .filter((part) => part !== "")
      .join("\n");
    const lines =
      joined.length <= maxLines
        ? joined
        : joined.slice(0, Math.max(0, joined.lastIndexOf("\n", maxLines)));
    const whole =
      main.lines !== undefined &&
      main.linesCut !== true &&
      inner.every(
        ({ read, unread }) =>
          !unread &&
          (read === undefined ||
            (read.reading.lines !== undefined &&
              read.reading.linesCut !== true))
      ) &&
      framesOnPage <= children.length &&
      joined.length <= maxLines;
    const anyEnriched = main.enriched !== undefined || enrichedFrames > 0;
    return {
      ...main,
      tree,
      text,
      lines,
      whole,
      textChars: (main.textChars ?? main.text.length) + framesSize.textChars,
      elements,
      captcha: main.captcha || inner.some(({ read }) => read?.reading.captcha),
      twoFactor:
        main.twoFactor || inner.some(({ read }) => read?.reading.twoFactor),
      login: main.login || inner.some(({ read }) => read?.reading.login),
      fingerprint,
      see: seeTrace(channel, fallbacks, elements.length, {
        enriched: anyEnriched
          ? { ...enriched, frames: enrichedFrames }
          : undefined,
        enrichMs: Math.round(enrichMs),
      }),
    };
  };

  /**
   * Opens an address in the tab being worked in, and says where it has been so far: its own load,
   * with each redirect of it, as the driver saw it (BW51).
   */
  const goTo = async (browser: LiveBrowser, url: string) => {
    const checked = await checkAddress(deps.pinnedEgress, url);
    if (!checked.ok) throw refusalOf(checked.detail);
    const started = deps.now();
    browser.causes.begin(browser.page);
    try {
      await browser.page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: navigationMs,
      });
    } catch (cause) {
      browser.causes.settled();
      const refused = refusedSince(browser, started, url);
      if (refused) throw refusalOf(refused.detail);
      if (siteDropped(cause))
        throw new BrowserSiteRefusedError(new URL(url).host);
      throw cause;
    }
    browser.causes.settled();
    if (browser.lastRefused) {
      throw refusalOf(
        refusedSince(browser, started, url)?.detail ??
          "a redirect went somewhere private"
      );
    }
    return browser.causes.journey();
  };

  /**
   * Run one action, and say whether it took the page somewhere new and what the page sent after
   * it (wave 3c L). A mark is taken before it acts. Then: the DOM settles, or a navigation breaks
   * the wait; a document the action sent and still out is waited for until it lands; and a write it
   * sent, such as a form post by script, is waited for until it is answered, capped, so the verdict
   * has its status and returns as soon as it does (the early exit of decision AV4).
   */
  const withNavigation = async (
    browser: LiveBrowser,
    action: () => Promise<void>,
    /** A press the commit gate's yes covered: its journey may carry their details (BW53). */
    yes = false,
    /** For a press their yes bound: the sites that yes lets it go to (BW54). */
    goes?: readonly string[],
    /** Of those, the other site its question named as where it sends the order (BW62). */
    sendsTo?: string
  ): Promise<ActOutcome> => {
    const mark = browser.ears.mark();
    const lastSeen = browser.navigations.at(-1);
    const moved = () => browser.navigations.at(-1) !== lastSeen;
    const started = deps.now();
    browser.causes.begin(browser.page, yes, goes, sendsTo);
    try {
      await action();
    } catch (cause) {
      browser.causes.settled();
      throw cause;
    }
    await settle(browser);
    if (!moved() && browser.ears.navigation(mark) === "out") {
      await until(
        () => moved() || browser.ears.navigation(mark) !== "out",
        navigationMs
      );
    }
    // Answered and not yet shown: the frame is told a moment after the answer lands.
    if (!moved() && browser.ears.navigation(mark) === "answered") {
      await until(moved, navigationStartMs);
    }
    if (moved()) {
      await browser.page
        .waitForLoadState("domcontentloaded", { timeout: navigationMs })
        .catch(() => undefined);
      // The new document has its DOM, and the next reading of it waits for its load and quiet
      // network anyway (`firstRead`), so a short quiet does here (audit of wave 3c, VA8).
      await settle(browser, afterNavigationQuietMs);
    } else if (browser.ears.writeOut(mark)) {
      await until(() => !browser.ears.writeOut(mark), settleCapMs);
      await settle(browser);
    }
    const navigated = moved();
    browser.causes.settled();
    if (navigated && browser.lastRefused) {
      throw refusalOf(
        refusedSince(browser, started, browser.page.url())?.detail ??
          "that went somewhere private"
      );
    }
    return {
      url: browser.page.url(),
      navigated,
      status: browser.lastStatus,
      heard: browser.ears.since(mark),
      journey: browser.causes.journey(),
    };
  };

  /**
   * A field's ladder run as one action (BW27), watched as `withNavigation` watches a press. Where
   * the page went to a new document while it ran (a choice's or a tick's own change handler, a
   * chosen day that submits), what happened is the outcome, read at once, whatever the ladder made
   * of a field that is gone: never a read-back's `not_set` that leaves the browser wherever the page
   * took it, unsaid, so the worker's off-site rules (BW33, BW36) decide (BW39). Otherwise the
   * ladder's own error stands.
   */
  const fieldStep = async (
    browser: LiveBrowser,
    ladder: () => Promise<void>
  ): Promise<ActOutcome> => {
    const failed: Handed<{ readonly cause: unknown }> = {};
    const outcome = await withNavigation(browser, async () => {
      try {
        await ladder();
      } catch (cause) {
        failed.value = { cause };
      }
    });
    if (failed.value !== undefined && !outcome.navigated) {
      throw failed.value.cause;
    }
    return outcome;
  };

  /** The ladder's protocol rungs for each browser, over sessions of their own (`rungs.ts`). */
  const ladders = new WeakMap<BrowserContext, Rungs>();
  const rungsOf = (browser: LiveBrowser) => {
    let found = ladders.get(browser.context);
    if (!found) {
      found = newRungs(() => browser.context);
      ladders.set(browser.context, found);
    }
    return found;
  };

  /**
   * The `dom` rung: the element's own click through its selector. A selector that finds nothing
   * (a closed shadow root) is unreachable. Its middle hit by something else is covered, found at
   * once rather than after the click's wait. Then a trial click runs every readiness check and
   * sends nothing, so a check that never passes leaves nothing pressed; only after it passes does
   * the real click go, and a real click that fails then may already have sent its input.
   */
  const domRung = async (
    browser: LiveBrowser,
    ref: string
  ): Promise<RungOutcome> => {
    const element = locate(browser, ref);
    if ((await element.count().catch(() => 0)) === 0) return "unreachable";
    const middle = await element
      .evaluate((node) => {
        const box = node.getBoundingClientRect();
        const shown =
          box.bottom > 0 &&
          box.right > 0 &&
          box.top < innerHeight &&
          box.left < innerWidth;
        if (!shown) node.scrollIntoView({ block: "center", inline: "center" });
        const now = node.getBoundingClientRect();
        if (now.width < 1 || now.height < 1) return "none";
        const x = now.left + now.width / 2;
        const y = now.top + now.height / 2;
        let hit = document.elementFromPoint(x, y);
        // Down through open shadow roots, to what is really on top.
        while (hit?.shadowRoot) {
          const inner = hit.shadowRoot.elementFromPoint(x, y);
          if (!inner || inner === hit) break;
          hit = inner;
        }
        if (!hit) return "none";
        // As the click's own check does: a label stands for its control, and anything inside a
        // button or a link for that button or link.
        // It runs in the page, so it lives in this program.
        const retarget = (from: Element) => {
          const label = from.closest("label");
          const control =
            label && !from.closest("input,select,textarea,button")
              ? (label.control ?? from)
              : from;
          return (
            control.closest('button,[role="button"],a,[role="link"]') ?? control
          );
        };
        const root = node.getRootNode();
        const host = root instanceof ShadowRoot ? root.host : undefined;
        return node === hit ||
          node.contains(hit) ||
          hit === host ||
          retarget(hit) === retarget(node)
          ? "hit"
          : "covered";
      })
      .catch(() => "none" as const);
    if (middle === "covered") return "covered";
    try {
      await element.click({ trial: true, timeout: actionMs });
    } catch (cause) {
      if (cause instanceof errors.TimeoutError) return "not-ready";
      return "unreachable";
    }
    try {
      await element.click({ timeout: actionMs });
      return "delivered";
    } catch {
      return "unknown";
    }
  };

  /**
   * A press up the ladder (`core/browser/ladder.ts`): each rung only when the one before sent
   * nothing, and never past the last. Each rung tried is said, with how it went.
   */
  const pressLadder = async (browser: LiveBrowser, ref: string) => {
    const tried: RungTried[] = [];
    const frame = frameOfRef(browser, ref);
    const { page } = browser;
    for (
      let rung: ActRung | undefined = nextRung(tried);
      rung !== undefined;
      rung = nextRung(tried)
    ) {
      let outcome: RungOutcome;
      if (rung === "dom") {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One rung, then the next only if it sent nothing.
        outcome = await domRung(browser, ref);
      } else {
        let offset: { x: number; y: number } | undefined = { x: 0, y: 0 };
        if (frame !== page.mainFrame()) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Where the frame sits, for this rung.
          const holder = await frame.frameElement().catch(() => undefined);
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          const box = await holder?.boundingBox().catch(() => null);
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await holder?.dispose().catch(() => undefined);
          offset = box ? { x: box.x, y: box.y } : undefined;
        }
        outcome = offset
          ? // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            await rungsOf(browser).press(
              {
                page,
                target: frame === page.mainFrame() ? page : frame,
                offset,
                viewport: page.viewportSize() ?? defaultViewport,
              },
              ref,
              rung
            )
          : "unreachable";
      }
      tried.push({ rung, outcome });
      // A control the page has switched off is never pressed round its back: the protocol rungs
      // would skip the readiness check that held it.
      if (rung === "dom" && outcome === "not-ready") {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Once, before any other rung.
        const off = await locate(browser, ref)
          .evaluate((node) =>
            (node instanceof HTMLButtonElement ||
              node instanceof HTMLInputElement ||
              node instanceof HTMLSelectElement ||
              node instanceof HTMLTextAreaElement) &&
            node.disabled
              ? true
              : node.closest('[aria-disabled="true"]') !== null
          )
          .catch(() => false);
        if (off) break;
      }
    }
    return tried;
  };

  /** What the field ladder needs of this browser, for one ref's frame (BW27). */
  const fieldDeps = (browser: LiveBrowser, ref: string): FieldDeps => ({
    frame: frameOfRef(browser, ref),
    page: browser.page,
    prefix: /^(f\d{1,3}:)/u.exec(ref)?.[1] ?? "",
    press: async (target) =>
      (await pressLadder(browser, target)).some(({ outcome }) =>
        mayHaveDelivered(outcome)
      ),
    settle: async () => {
      await settle(browser);
    },
    waitMs: actionMs,
    suggestWaitMs,
    keptDetail: (text) =>
      browser.hand.shown.armed && browser.hand.shown.scrub(text) !== text,
    movesFocus: () => browser.focusMovers.has(siteOfPage(browser.page)),
    movedFocus: () => {
      browser.focusMovers.add(siteOfPage(browser.page));
    },
  });

  const act = async (browser: LiveBrowser, action: PageAction) => {
    const { page } = browser;
    switch (action.type) {
      case "navigate": {
        const journey = await goTo(browser, action.url);
        return {
          url: browser.page.url(),
          navigated: true,
          status: browser.lastStatus,
          journey,
        };
      }
      case "back":
        return withNavigation(browser, async () => {
          await page.goBack({ timeout: navigationMs }).catch(() => undefined);
        });
      case "click": {
        browser.acceptConfirm = action.acceptConfirm;
        browser.confirmWithin = action.confirmWithin;
        browser.pressing = action.ref;
        try {
          // Where a press their yes bound may go is checked before it is pressed (BW54).
          if (action.goes !== undefined) await keepPressBound(browser);
          const pressedIn = browser.page;
          // Wave 3c L: up the ladder, a rung at a time, and never again once one may have landed.
          let rungs: RungTried[] = [];
          let outcome = await withNavigation(
            browser,
            async () => {
              rungs = await pressLadder(browser, action.ref);
            },
            action.yes === true,
            action.goes,
            action.sendsTo
          );
          // A check of where it goes still deciding (a window the press opened asks a moment
          // after the press's own settle wait) is waited for, so a stop it makes is said (BW62).
          if (action.goes !== undefined && browser.causes.undecided()) {
            await until(() => !browser.causes.undecided(), pressDecidedMs);
            outcome = { ...outcome, journey: browser.causes.journey() };
          }
          // A window the press opened whose first navigation was stopped holds no page: it is
          // closed, so what is read next is the page the press was made on (BW62).
          const opened = browser.page;
          if (
            outcome.journey?.turned !== undefined &&
            opened !== pressedIn &&
            (opened.url() === "" || opened.url() === "about:blank")
          ) {
            await opened.close().catch(() => undefined);
            return { ...outcome, url: browser.page.url(), rungs };
          }
          return { ...outcome, rungs };
        } finally {
          browser.acceptConfirm = undefined;
          browser.confirmWithin = undefined;
          browser.pressing = undefined;
        }
      }
      case "fill": {
        // Up the field ladder (BW27): the field's own fill, then a press on it and the text as
        // keys, each read back by code; with the suggestions it drew (BW28) and a date set as the
        // field takes dates (BW29).
        const result: Handed<Filled> = {};
        const outcome = await fieldStep(browser, async () => {
          result.value = await fillField(
            fieldDeps(browser, action.ref),
            action.ref,
            action.text
          );
        });
        const into = result.value?.into ?? action.ref;
        const filled = {
          ...outcome,
          field: result.value?.rung,
          suggestions: result.value?.suggestions,
          chose: result.value?.chose,
        };
        // A fill that took the page elsewhere (a chosen suggestion's own script) or whose field is
        // gone ends with what happened, read at once (BW36): never a wait on the old field until
        // the driver's timeout. Where it went is the outcome's address, for the worker's own
        // off-site rules. With no field left to read, there is no kind to seal it by, as before.
        const field = locate(browser, into);
        const gone =
          outcome.navigated || (await field.count().catch(() => 0)) === 0;
        if (gone) return filled;
        // A detail of theirs in a field of a personal kind: painted over wherever a picture of
        // this browser's pages shows it back as text (decision SW6).
        await sealShownDetail(
          frameOfRef(browser, into),
          field,
          browser.hand,
          action.text
        );
        await keepDetailsOn(browser);
        // What it holds now, for a field that is not secret, when that is not what was typed.
        const holds = await field
          .evaluate(
            (node) => {
              const secret =
                node instanceof HTMLInputElement &&
                (node.type === "password" ||
                  node.autocomplete.startsWith("cc-") ||
                  node.autocomplete === "one-time-code");
              if (secret || node.closest('[data-vault-secret="true"]')) {
                return undefined;
              }
              return node instanceof HTMLInputElement ||
                node instanceof HTMLTextAreaElement
                ? node.value
                : node.textContent;
            },
            undefined,
            { timeout: holdsReadMs }
          )
          .catch(() => undefined);
        return holds === undefined || holds.trim() === action.text.trim()
          ? filled
          : { ...filled, holds: holds.slice(0, 200) };
      }
      case "select": {
        // Up the field ladder (BW27): the select's own choice, a hidden native select's option,
        // or a list of the site's own opened and its option pressed, each read back by code.
        const result: Handed<FieldRung> = {};
        const outcome = await fieldStep(browser, async () => {
          result.value = (
            await selectField(
              fieldDeps(browser, action.ref),
              action.ref,
              action.option
            )
          ).rung;
        });
        return { ...outcome, field: result.value };
      }
      case "check": {
        // Up the field ladder (BW27): the box's own check, or one press on the box a person presses
        // for a hidden one, read back by code.
        const result: Handed<FieldRung> = {};
        const outcome = await fieldStep(browser, async () => {
          result.value = await checkField(
            fieldDeps(browser, action.ref),
            action.ref,
            action.checked
          );
        });
        return { ...outcome, field: result.value };
      }
      case "scroll": {
        const pages = Math.max(-10, Math.min(10, action.pages));
        const frame =
          action.ref === undefined
            ? page.mainFrame()
            : frameOfRef(browser, action.ref);
        // Wave 3c K item 1: a trusted wheel at the middle of the box that really scrolls, so
        // Chrome routes it as it would a person's, then a check that it moved, and a script
        // scroll only when it did not. In a frame, the point is the frame's own, so its box
        // offset is added; a frame whose box cannot be read is scrolled by script.
        const scrolledWire = z.object({
          moved: z.boolean(),
          x: z.number().optional(),
          y: z.number().optional(),
          height: z.number().optional(),
        });
        const aim = scrolledWire.parse(
          await frame.evaluate(
            inPage(scrollPage, { ref: action.ref, pages, phase: "aim" })
          )
        );
        let offset: { x: number; y: number } | undefined = { x: 0, y: 0 };
        if (frame !== page.mainFrame()) {
          const holder = await frame.frameElement().catch(() => undefined);
          const box = await holder?.boundingBox().catch(() => null);
          await holder?.dispose().catch(() => undefined);
          offset = box ? { x: box.x, y: box.y } : undefined;
        }
        const viewport = page.viewportSize() ?? defaultViewport;
        if (
          aim.x !== undefined &&
          aim.y !== undefined &&
          aim.height !== undefined &&
          offset
        ) {
          await page.mouse.move(
            Math.min(viewport.width - 1, Math.max(0, aim.x + offset.x)),
            Math.min(viewport.height - 1, Math.max(0, aim.y + offset.y))
          );
          await page.mouse.wheel(0, Math.round(aim.height * pages));
        }
        await settle(browser);
        const moved = scrolledWire.parse(
          await frame.evaluate(
            inPage(scrollPage, { ref: action.ref, pages, phase: "check" })
          )
        ).moved;
        return {
          url: browser.page.url(),
          navigated: false,
          status: browser.lastStatus,
          moved,
        };
      }
      case "find_text": {
        await markFrames(browser);
        const frames = [
          page.mainFrame(),
          ...page
            .frames()
            .filter((frame) => browser.frameIds.has(frame))
            .slice(0, maxFrames),
        ];
        const found = await Promise.all(
          frames.map(async (frame) => {
            const result = await evaluated(
              frame,
              inPage(findText, {
                text: action.text,
                limit: 10,
                prefix:
                  frame === page.mainFrame()
                    ? ""
                    : `${browser.frameIds.get(frame) ?? ""}:`,
              }),
              z.object({
                matches: z.array(
                  z.object({ ref: z.string(), line: z.string() })
                ),
              }),
              { matches: [] }
            );
            return result.matches;
          })
        );
        return {
          url: page.url(),
          navigated: false,
          status: browser.lastStatus,
          found: found
            .flat()
            .slice(0, 10)
            .map(({ line }) => line),
        };
      }
      case "press": {
        const { ref } = action;
        if (ref === undefined) {
          return withNavigation(browser, () => page.keyboard.press(action.key));
        }
        // The key goes to the element the ref names and to nothing else: it is focused, and if
        // focus is anywhere else at the moment the key would go, nothing is pressed.
        return withNavigation(browser, async () => {
          const element = locate(browser, ref);
          // A wait that ran out says why, by what the page shows (BW27).
          await element
            .focus({ timeout: actionMs })
            .catch((cause: unknown) =>
              coded(fieldDeps(browser, ref), ref, cause)
            );
          const focused = await element.evaluate(
            (node) => node === document.activeElement
          );
          if (!focused) throw new BrowserFocusMovedError("key");
          // Focus moved after that check (the key's own keydown, or a timer) sends the key's
          // keypress elsewhere: every frame is armed so it presses nothing but the named element.
          const named = frameOfRef(browser, ref);
          const guards = await Promise.all(
            page.frames().map((frame) =>
              frame
                .evaluateHandle<PressGuard>(
                  inPage(pressGuard, {
                    ref: frame === named ? ref : undefined,
                  })
                )
                .catch(() => undefined)
            )
          );
          // Each guard stood down and let go, saying how many key events it turned away.
          const standDown = async () => {
            const counts = await Promise.all(
              guards.map((guard) =>
                guard === undefined
                  ? Promise.resolve(0)
                  : guard.evaluate((armed) => armed.end()).catch(() => 0)
              )
            );
            await Promise.all(
              guards.map((guard) =>
                guard === undefined
                  ? Promise.resolve()
                  : guard.dispose().catch(() => undefined)
              )
            );
            return counts.reduce((sum, count) => sum + count, 0);
          };
          const turned = await page.keyboard
            .press(action.key)
            .then(standDown, async (cause: unknown) => {
              await standDown();
              throw cause;
            });
          if (turned > 0) throw new BrowserFocusMovedError("key");
        });
      }
    }
    throw new PortUnsupportedError(adapterId, "that action");
  };

  const port: AgentBrowserPort = {
    capabilities: () =>
      Promise.resolve({
        liveView: "stream",
        nativeAutofill: true,
        scriptsRunBesideBrowser: false,
        userAgent: userAgentRead,
      }),

    async create(request: CreateBrowser, ctl?: Ctl) {
      if (!executablePath)
        throw new PortUnsupportedError(adapterId, "browsing here");
      // Saved logins would be a profile kept on this host, and nothing here keeps one.
      if (request.persistProfile) {
        throw new PortUnsupportedError(adapterId, "saved logins");
      }
      if (request.startUrl !== undefined) {
        const checked = await checkAddress(
          deps.pinnedEgress,
          request.startUrl,
          request.onlyTestSites,
          request.heldBack
        );
        if (!checked.ok) throw refusalOf(checked.detail);
      }
      // The market's way out, when it names one (BR3): checked before anything is started. A way
      // out that asks for a login takes it from that market's own env name, never the file
      // (RR10): the shop's country's for a shop's page read from there (SXSY3-2).
      const proxy =
        request.egressProxy === undefined
          ? undefined
          : egressProxyOf(request.egressProxy);
      const wayOutOf = request.egressMarket ?? ctl?.market;
      const login =
        wayOutOf === undefined
          ? undefined
          : deps.env[egressLoginName(wayOutOf)];
      const upstream =
        proxy === undefined || login === undefined || login === ""
          ? proxy
          : { ...proxy, login };
      if (request.egressProxy !== undefined && upstream === undefined) {
        throw new BrowserRefusedError(
          "the market's way out is not an http proxy address without a login"
        );
      }
      reap();
      if (browsers.size >= maxBrowsers) throw new BrowserBusyError();
      // Chromium's own words with "Headless" said as a windowed Chrome says it, and our agent
      // token after them, on every request from every tab, pop-ups and workers included (BR1).
      // Unread, the token still goes on every request, as a header, as before.
      const agent = await userAgentOf(executablePath).catch(() => undefined);
      const id = randomUUID();
      const profileDir = await mkdtemp(join(tmpdir(), "browser-"));
      const guard = await startEgressGuard({
        egress: deps.pinnedEgress,
        now: deps.now,
        onlyTestSites: request.onlyTestSites,
        heldBack: request.heldBack,
        upstream,
      });
      let context: BrowserContext | undefined;
      try {
        context = await chromium.launchPersistentContext(profileDir, {
          executablePath,
          headless: true,
          // Chromium's own sandbox stays on. Playwright turns it off unless told not to.
          chromiumSandbox: true,
          args: [
            `--proxy-server=${guard.proxyUrl}`,
            ...(agent === undefined ? [] : [`--user-agent=${agent}`]),
            ...chromiumFlags,
          ],
          viewport: request.viewport ?? defaultViewport,
          locale: request.locale,
          timezoneId: request.timezone,
          // Kept only when a worker asks for one (`download`), and cancelled otherwise (FN3).
          acceptDownloads: true,
          // Trace mode only, never production (F02, KX5): every https tunnel ends at the logging
          // proxy on this machine, which answers for made-up sites with a key of its own.
          ignoreHTTPSErrors: deps.pinnedEgress?.traceTunnel !== undefined,
          serviceWorkers: "block",
          timeout: launchMs,
        });
      } catch (cause) {
        await guard.close();
        await rm(profileDir, { recursive: true, force: true });
        throw cause;
      }
      // A sign-in they asked to keep goes back before the first page loads (decision BW14).
      if (request.restore) {
        try {
          await restoreSignIn(context, request.restore);
        } catch (cause) {
          await context.close().catch(() => undefined);
          await guard.close();
          await rm(profileDir, { recursive: true, force: true });
          throw cause;
        }
      }
      const page = context.pages()[0] ?? (await context.newPage());
      // What a page asks for by itself is held to the policy from the agent's first act (CGE4).
      let requests: PageRequests | undefined;
      if (request.requestPolicy) {
        try {
          requests = await holdPageRequests(
            context,
            request.requestPolicy,
            deps.now,
            // The tab being worked in, once the browser is built: until then, the first tab.
            () => browsers.get(id)?.page ?? page
          );
        } catch (cause) {
          await context.close().catch(() => undefined);
          await guard.close();
          await rm(profileDir, { recursive: true, force: true });
          throw cause;
        }
      }
      // Where the switch could not be given, the same words go on every request as a header.
      if (agent === undefined) {
        try {
          const own = await page.evaluate(() => navigator.userAgent);
          await context.setExtraHTTPHeaders({
            "User-Agent": honestUserAgent(own),
          });
        } catch (cause) {
          await context.close().catch(() => undefined);
          await guard.close();
          await rm(profileDir, { recursive: true, force: true });
          throw cause;
        }
      }
      // Every request signed with Web Bot Auth, naming our agent, where the market asks for it and
      // this process holds our agent's key (P7, AGB-p6-p7-6). Registered after the request policy,
      // so it runs first and the policy still decides each request.
      if (request.botAuth !== undefined && botSigner !== undefined) {
        try {
          await signRequests(context, {
            signer: botSigner,
            agent: request.botAuth.agent,
            seconds: request.botAuth.seconds,
            now: deps.now,
          });
        } catch (cause) {
          await context.close().catch(() => undefined);
          await guard.close();
          await rm(profileDir, { recursive: true, force: true });
          throw cause;
        }
      }
      const idleMs = Math.min(
        (request.idleTimeoutSec ?? defaultIdleMs / 1000) * 1000,
        maxIdleMs
      );
      const now = deps.now();
      const browser: LiveBrowser = {
        id,
        workspaceId: request.workspaceId,
        createdAt: now,
        idleMs,
        lastUsedAt: now,
        context,
        guard,
        profileDir,
        navigations: [],
        page,
        tabs: [page],
        lastStatus: undefined,
        lastRefused: false,
        pageHosts: [],
        hops: [],
        closing: undefined,
        frameIds: new WeakMap(),
        nextFrame: 1,
        inflight: 0,
        dialogs: [],
        acceptConfirm: undefined,
        confirmWithin: undefined,
        pressing: undefined,
        readUrl: undefined,
        hand: newHand(),
        ears: newEars(),
        causes: newCauses(context, deps.now, transitMs),
        detailsHeld: undefined,
        destinationHeld: undefined,
        askedFrom: new WeakMap(),
        downloading: false,
        requests,
        focusMovers: new Set(),
      };
      watch(browser, page);
      context.on("page", (opened) => {
        adopt(browser, opened);
      });
      context.on("close", () => {
        void close(browser);
      });
      browsers.set(id, browser);
      reaper ??= setInterval(reap, reapEveryMs);
      reaper.unref();
      if (request.startUrl !== undefined) {
        try {
          await goTo(browser, request.startUrl);
          return sessionOf(browser);
        } catch (cause) {
          await close(browser);
          throw cause;
        }
      }
      return sessionOf(browser);
    },

    get: (id) => {
      reap();
      const found = browsers.get(id);
      return Promise.resolve(found && !found.closing ? sessionOf(found) : null);
    },

    async resize(id, viewport) {
      const browser = live(id);
      await browser.page.setViewportSize(viewport);
      return sessionOf(browser);
    },

    async destroy(id) {
      const found = browsers.get(id);
      if (found) await close(found);
    },

    // Nothing here writes a profile, so nothing is ever writing one.
    findProfileWriter: () => Promise.resolve(null),

    async debugEndpoint(id) {
      const browser = live(id);
      const written = await readFile(
        join(browser.profileDir, "DevToolsActivePort"),
        "utf8"
      );
      const [portLine, path] = written.trim().split("\n");
      if (!portLine || !path) throw new BrowserGoneError(id);
      return `ws://127.0.0.1:${portLine}${path}`;
    },

    async observe(id, _ctl, options) {
      const browser = live(id);
      await firstRead(browser);
      // Cookie banners are settled by the choice that shares least (BW17, W19) and attention
      // overlays closed by their own controls first, so what is read is the page they covered.
      // Only on the page the check of where the browser stands passed, where it names one (BW46):
      // the address is checked inside the page, so a page that has moved since is left untouched.
      const dismissAt = options?.dismissAt;
      const closed: Dismissed[] = await evaluated(
        browser.page.mainFrame(),
        dismissAt === undefined
          ? inPage(dismissPopups, {})
          : `(location.href === ${JSON.stringify(dismissAt)} ? ${inPage(dismissPopups, {})} : [])`,
        z.array(
          z.object({
            kind: z.enum(["cookies", "overlay"]),
            label: z.string(),
            choice: z
              .enum(["rejected", "necessary_only", "accepted"])
              .optional(),
          })
        ),
        []
      );
      const stillLoading =
        closed.length > 0
          ? await settle(browser)
          : browser.inflight > busyRequests;
      const reading = await readAll(browser, options?.from);
      const dialogs = browser.dialogs.splice(0);
      const status = browser.lastStatus;
      const snapshot: PageSnapshot = {
        url: reading.url,
        title: reading.title,
        text: reading.text,
        lines: reading.lines,
        whole: reading.whole,
        textChars: reading.textChars,
        elements: reading.elements,
        signals: {
          captcha: reading.captcha,
          twoFactor: reading.twoFactor,
          login: reading.login,
          blocked: status === 401 || status === 403 || status === 429,
          legalNotice: status === 451,
          canvas: reading.canvas,
        },
        status,
        hops: [...browser.hops],
        fingerprint: reading.fingerprint,
        tree: reading.tree,
        // What the request policy held so far, counts only, where it is on (W26).
        see:
          browser.requests === undefined
            ? reading.see
            : { ...reading.see, held: browser.requests.heldCounts() },
        stillLoading: stillLoading || undefined,
        dialogs: dialogs.length > 0 ? dialogs : undefined,
        cookieChoices: closed.some(({ choice }) => choice !== undefined)
          ? closed.flatMap(({ choice }) =>
              choice === undefined ? [] : [choice]
            )
          : undefined,
        dismissed:
          closed.length > 0
            ? closed.map(({ kind, label }) =>
                kind === "cookies"
                  ? `cookie banner (${label})`
                  : `overlay "${label}"`
              )
            : undefined,
      };
      return snapshot;
    },

    async target(id, pointer: ElementPointer) {
      const browser = live(id);
      if (!("ref" in pointer)) {
        const found: TargetReading | null = await browser.page.evaluate(
          inPage(readTarget, { pointer, maxText })
        );
        return found;
      }
      const frame = frameOfRef(browser, pointer.ref);
      // One no selector reaches, inside a closed shadow root, is read on the node itself (wave 3c
      // L), so the ladder's protocol rungs can press it and the gate still reads what it is.
      const found: TargetReading | null =
        (await frame.evaluate(inPage(readTarget, { pointer, maxText }))) ??
        (await rungsOf(browser).targetOf(
          frame === browser.page.mainFrame() ? browser.page : frame,
          pointer.ref,
          maxText
        ));
      if (!found || frame === browser.page.mainFrame()) return found;
      // Inside a frame: its own origin, the page's too, and the text of both, the frame's last so
      // a total in a booking widget is the one read.
      const topOrigin = new URL(browser.page.url()).origin;
      const shown = await browser.page
        .evaluate(() => ({
          shown: document.body.innerText,
          every: document.body.textContent,
        }))
        .catch(() => ({ shown: "", every: "" }));
      return {
        ...found,
        topOrigin,
        pageText: `${shown.shown.slice(0, maxText)}\n${found.pageText}`,
        documentText: `${shown.every.replace(/\s+/gu, " ").slice(0, maxText)}\n${found.documentText ?? ""}`,
      };
    },

    act: (id, action) => {
      const browser = live(id);
      // From the agent's first act on a document, what it asks for by itself is held (CGE4).
      browser.requests?.acted(browser.page);
      // A press may open one window of its own (BRF6).
      if (
        action.type === "click" ||
        action.type === "press" ||
        action.type === "check"
      ) {
        browser.requests?.pressed(browser.page);
      }
      return act(browser, action);
    },

    // Their files into a file field, or into the chooser its button opens (decision FN2).
    async upload(id, request) {
      const browser = live(id);
      browser.requests?.acted(browser.page);
      const total = request.files.reduce(
        (sum, file) => sum + file.bytes.byteLength,
        0
      );
      if (request.files.length === 0) {
        throw new PageFileRefusedError("no file was given");
      }
      if (request.files.length > pageFileLimits.maxFiles) {
        throw new PageFileRefusedError("more files than a page takes at once");
      }
      if (total > pageFileLimits.maxBytes) {
        throw new PageFileRefusedError("it is larger than 20 MB");
      }
      const files = request.files.map((file) => ({
        name: file.name,
        mimeType: file.mediaType,
        buffer: Buffer.from(file.bytes),
      }));
      const field = locate(browser, request.ref);
      const takesFiles = await field
        .evaluate(
          (node) => node instanceof HTMLInputElement && node.type === "file"
        )
        .catch(() => false);
      // A wait that ran out says why, by what the page shows (BW27).
      const why = (cause: unknown) =>
        coded(fieldDeps(browser, request.ref), request.ref, cause);
      return withNavigation(browser, async () => {
        if (takesFiles) {
          await field.setInputFiles(files, { timeout: actionMs }).catch(why);
          return;
        }
        // A button that opens the chooser: the chooser is caught, and never shown to anyone.
        const chooser = browser.page.waitForEvent("filechooser", {
          timeout: actionMs,
        });
        await field.click({ timeout: actionMs }).catch(why);
        const opened = await chooser.catch(() => {
          throw new PageFileRefusedError(
            "pressing that opened no file chooser"
          );
        });
        await opened.setFiles(files, { timeout: actionMs });
      });
    },

    // Their own details, sealed as hashes so a page showing one as text is painted over (FN10).
    async sealShown(id, values) {
      const browser = live(id);
      for (const value of values.slice(0, 40)) {
        const trimmed = value.trim();
        if (trimmed.length >= 3)
          browser.hand.shown.typed(0, trimmed.slice(0, 200));
      }
      browser.hand.shown.seal();
      await keepDetailsOn(browser);
    },

    // A file the page offers, kept in memory and capped, Chromium's copy deleted (FN3, GAP-72).
    async download(id, ref) {
      const browser = live(id);
      browser.requests?.acted(browser.page);
      const field = locate(browser, ref);
      browser.downloading = true;
      try {
        const offered = browser.page.waitForEvent("download", {
          timeout: pageFileLimits.downloadWaitMs,
        });
        await field.click({ timeout: actionMs });
        const download = await offered.catch(() => {
          throw new PageFileRefusedError("pressing that started no download");
        });
        try {
          const stream = await download.createReadStream();
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of stream) {
            const piece = z.instanceof(Buffer).parse(chunk);
            size += piece.byteLength;
            if (size > pageFileLimits.maxBytes) {
              stream.destroy();
              await download.cancel().catch(() => undefined);
              throw new PageFileRefusedError("it is larger than 20 MB");
            }
            chunks.push(piece);
          }
          const failed = await download.failure();
          if (failed !== null) {
            throw new PageFileRefusedError(
              "the site did not finish sending it"
            );
          }
          const bytes = new Uint8Array(Buffer.concat(chunks));
          const file: PageFile = {
            name: download.suggestedFilename().slice(0, 200) || "download",
            mediaType: mediaTypeOfName(download.suggestedFilename()),
            bytes,
          };
          return file;
        } finally {
          await download.delete().catch(() => undefined);
        }
      } finally {
        browser.downloading = false;
      }
    },

    async input(id, actions) {
      const browser = live(id);
      const { page } = browser;
      browser.requests?.acted(page);
      if (actions.some(({ type }) => type === "click" || type === "press")) {
        browser.requests?.pressed(page);
      }
      /* oxlint-disable eslint/no-await-in-loop -- Input happens in the order it was given. */
      for (const action of actions) {
        switch (action.type) {
          case "click":
            await page.mouse.click(action.x, action.y, {
              button: action.button ?? "left",
            });
            break;
          case "move":
            await page.mouse.move(action.x, action.y);
            break;
          case "type":
            await page.keyboard.type(action.text);
            break;
          case "press":
            await page.keyboard.press(action.keys.join("+"));
            break;
          case "scroll":
            await page.mouse.wheel(action.dx, action.dy);
            break;
          case "wait":
            await page.waitForTimeout(Math.min(action.ms, 2000));
            break;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
    },

    // Every field of a personal kind holding a value is marked first, and the person's details
    // where the page shows them as text (VS1, SW5, SW6). If that cannot run, every field is
    // masked, empty or not: a picture never shows a typed value.
    capture: async (id, target: CaptureTarget) => {
      const browser = live(id);
      return capturePicture({
        page: browser.page,
        hand: browser.hand,
        target,
        element: () => locate(browser, target.kind === "ref" ? target.ref : ""),
        actionMs,
        navigationMs,
      });
    },

    async readMedia(id) {
      const browser = live(id);
      const empty: RawPageMedia = {
        url: browser.page.url(),
        title: "",
        meta: [],
        jsonLd: [],
        images: [],
        links: [],
      };
      const media = await evaluated(
        browser.page.mainFrame(),
        inPage(readPageMedia, pageMediaReadOptions),
        rawMediaSchema,
        empty
      );
      // A payment page that shows its UPI payment only as a QR code: pictures of what may be it,
      // for code to read (FS9). Never shown to anyone; none where the page has its own link.
      if ((media.payLinks ?? []).length > 0) return media;
      const payCodes = await payCodesOn(browser.page, actionMs).catch(() => []);
      return payCodes.length > 0 ? { ...media, payCodes } : media;
    },

    renderCard: (request, ctl) => cards.render(request, ctl.signal),

    async *navigations(id, since) {
      const browser = live(id);
      const from = Date.parse(since);
      yield* browser.navigations.filter(
        (event) => Number.isNaN(from) || Date.parse(event.at) >= from
      );
      await Promise.resolve();
    },
  };
  // What drives a page fails, at this port's edge, as the port's own error in its own words (BW34,
  // BW35): a driver's wait on the page that ran out as the page's timeout, any other failure of the
  // driver's as a step the page would not let finish. Never the driver's own message, which can
  // quote a selector, an element's markup or the page's text. A start, a close or a connection of
  // the browser's own keeps its own error.
  const driven: AgentBrowserPort = {
    ...port,
    observe: (...args) => onThePage(port.observe(...args)),
    target: (...args) => onThePage(port.target(...args)),
    act: (...args) => onThePage(port.act(...args)),
    input: (...args) => onThePage(port.input(...args)),
    capture: (...args) => onThePage(port.capture(...args)),
    readMedia: (...args) => onThePage(port.readMedia(...args)),
    upload: (...args) =>
      onThePage(
        port.upload?.(...args) ?? Promise.reject(new Error("no upload"))
      ),
    download: (...args) =>
      onThePage(
        port.download?.(...args) ?? Promise.reject(new Error("no download"))
      ),
  };
  return withPersonControl(driven, {
    find: (id) => {
      const found = browsers.get(id);
      return found && !found.closing ? found : undefined;
    },
    now: deps.now,
    maxAgeMs,
    defaultViewport,
  });
}
