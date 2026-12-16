/**
 * The request policy at the browser's own protocol (F95, decision CGE4): Playwright's context
 * route is CDP's Fetch domain, so every request a tab, a frame or a pop-up makes is asked here
 * before it leaves, and then meets the egress guard as before. Until the agent first acts on a
 * document, its requests go and their sites are noted as the ones it loads from; from then on,
 * what the page asks for by itself goes only where `pageRequestAllowed` says, and a pop-up to
 * anywhere else is closed. A tab's own address is decided at the gate, never here.
 *
 * Two ways round that are closed too (R3CY2). A pop-up opened after an act starts as its opener
 * stands, acted on and loading from the opener's sites, until the agent itself acts in it, so a
 * blank pop-up the page then points somewhere, or writes pictures into, is held as a pop-up
 * would be. And websockets, which the context's route never sees, are asked through the
 * context's websocket route, judged as the tab being worked in stands, as a pop-up's first
 * address is.
 *
 * A window the agent's own press opened is that press's navigation, not the page asking by itself
 * (BRF6): a payment provider's window a checkout opens on "Open secure window", or a sign-in one.
 * Its first address goes where the same press taking the tab itself there would go, which the
 * policy never held (the test-site hold and the egress guard decide it, and the worker reads the
 * page it lands on as any page), when it is the first window opened after that press, within
 * Chromium's own span for what a press may open, while the tab the press was in is still the one
 * worked in. A window's first request names no frame, so which of the tab's frames opened it cannot
 * be read then (BRV4): a frame the page loaded before the act can spend the press's one window, as
 * the page itself could take its tab anywhere after the act (CGE4's limit). Then it is a document
 * of its own, judged as any other. Everything else stays held: a picture, script, frame,
 * beacon, fetch or websocket the page asks for, a window no press opened (opened as a field is
 * typed into, on a timer past the span, or a second one from the same press), and a blank window
 * the page points somewhere afterwards (R3CY2).
 */
import type { BrowserContext, Page, Route } from "playwright-core";
import { z } from "zod";
import { pageRequestAllowed, requestSiteOf } from "@core/ports/browser";
import type { RequestPolicy } from "@core/ports/browser";
import type { HeldCounts } from "@core/ports/browser-page";

/** How soon a held pop-up's tab must come for it to be closed as that pop-up's (BRF7). */
const heldTabWithinMs = 5000;

interface DocumentState {
  /** The sites the document loaded from before the agent first acted on it. */
  readonly loaded: Set<string>;
  acted: boolean;
  /**
   * Set on a pop-up opened after an act: its opener's address, which its requests are judged as,
   * until the agent itself acts in it (R3CY2).
   */
  openerUrl?: string | undefined;
}

/** One request held back: its site and kind only, never its address's path or query. */
interface HeldRequest {
  readonly site: string;
  readonly kind: "subresource" | "popup" | "websocket";
  readonly at: number;
}

export interface PageRequests {
  /** The agent is about to act on this page: from now on what it asks for by itself is held. */
  acted(page: Page): void;
  /**
   * The act is a press (a click, a key, a box ticked): the first window it opens within the span
   * is the press's own (BRF6).
   */
  pressed(page: Page): void;
  /** What was held, newest last, at most 50. */
  readonly held: readonly HeldRequest[];
  /** Everything held since the browser opened, by kind, and how many sites: counts only (W26). */
  heldCounts(): HeldCounts;
}

export async function holdPageRequests(
  context: BrowserContext,
  policy: RequestPolicy,
  now: () => number,
  /** The tab being worked in: a pop-up's first request comes before its own frame exists. */
  workingTab: () => Page
): Promise<PageRequests> {
  const pressOpensWindowMs = policy.pressOpensWindowMs ?? 0;
  const documents = new WeakMap<Page, DocumentState>();
  const stateOf = (page: Page) => {
    let state = documents.get(page);
    if (!state) {
      state = { loaded: new Set(), acted: false };
      documents.set(page, state);
    }
    return state;
  };
  const held: HeldRequest[] = [];
  const counts = { subresource: 0, popup: 0, websocket: 0 };
  const heldSites = new Set<string>();
  const hold = (url: string, kind: HeldRequest["kind"]) => {
    const site = requestSiteOf(url) ?? "";
    held.push({ site, kind, at: now() });
    if (held.length > 50) held.shift();
    counts[kind] += 1;
    heldSites.add(site);
  };
  /** The agent's latest press, and whether it has opened its one window yet (BRF6). */
  let press: { page: Page; at: number; opened: boolean } | undefined;
  /** The addresses windows were opened at by a press, until their tabs are met (BRF6). */
  const pressOpened = new Set<string>();
  /** Whether a window `opener` opens now is its latest press's own, which it then spends. */
  const pressOpens = (opener: Page) => {
    if (
      press === undefined ||
      press.opened ||
      press.page !== opener ||
      now() - press.at > pressOpensWindowMs
    ) {
      return false;
    }
    press.opened = true;
    return true;
  };
  /**
   * A page seen for the first time: a pop-up whose opener was acted on starts as its opener stands
   * (R3CY2), anything else afresh, and a window a press opened as a document of its own (BRF6).
   * Asked once per page, before its first request is decided.
   */
  const seen = new WeakMap<Page, Promise<void>>();
  const meet = (page: Page) => {
    let met = seen.get(page);
    if (!met) {
      met = (async () => {
        if (documents.has(page)) return;
        if (pressOpened.delete(page.url())) return;
        const opener = await page.opener().catch(() => null);
        const from = opener ? documents.get(opener) : undefined;
        if (opener && from?.acted) {
          documents.set(page, {
            loaded: new Set(from.loaded),
            acted: true,
            openerUrl: from.openerUrl ?? opener.url(),
          });
        }
      })();
      seen.set(page, met);
    }
    return met;
  };
  /** Whether `page`, as its document stands, may ask for `url` by itself. */
  const may = (page: Page, url: string) => {
    const state = stateOf(page);
    if (!state.acted) {
      const site = requestSiteOf(url);
      if (site !== undefined) state.loaded.add(site);
      return true;
    }
    return pageRequestAllowed(url, policy, {
      pageUrl: state.openerUrl ?? page.url(),
      loaded: state.loaded,
    });
  };
  /**
   * Pop-ups held back before their tabs existed, by when, whose tabs are closed when they come
   * (BRF7). A held first address has no frame, so its failed request names no tab to close: the
   * tab came anyway, showing Chromium's "blocked" page, and as the newest tab it became the one
   * worked in, so the next reading was that error page, read as the site's own.
   */
  let heldPopups: number[] = [];
  const closeHeld = (page: Page) => {
    heldPopups = heldPopups.filter((at) => now() - at <= heldTabWithinMs);
    if (heldPopups.length === 0 || documents.has(page)) return;
    const url = page.url();
    if (url !== "" && url !== "about:blank" && !url.startsWith("chrome-error:"))
      return;
    heldPopups.shift();
    void page.close().catch(() => undefined);
  };
  context.on("page", (page) => {
    closeHeld(page);
  });

  const decide = async (route: Route) => {
    const request = route.request();
    const url = request.url();
    let frame;
    try {
      frame = request.frame();
    } catch {
      // No frame yet: a pop-up's first address, asked before its tab exists, is the working
      // tab's request, judged as that tab's document stands. Anything else with no frame is a
      // service worker's, and service workers are blocked at launch.
      if (request.isNavigationRequest() && may(workingTab(), url)) {
        await route.continue();
        return;
      }
      // A window the agent's own press opened, at the address it was opened with (BRF6): that
      // press's navigation, decided as a tab's address is, and a document of its own after.
      const from = request.redirectedFrom()?.url();
      if (
        request.isNavigationRequest() &&
        ((from !== undefined && pressOpened.has(from)) ||
          pressOpens(workingTab()))
      ) {
        pressOpened.add(url);
        await route.continue();
        return;
      }
      if (request.isNavigationRequest()) {
        hold(url, "popup");
        heldPopups.push(now());
      }
      await route.abort("blockedbyclient");
      return;
    }
    const page = frame.page();
    await meet(page);
    if (
      request.isNavigationRequest() &&
      frame === page.mainFrame() &&
      documents.get(page)?.openerUrl !== undefined &&
      request.redirectedFrom() === null
    ) {
      // A pop-up opened after an act, pointed somewhere by its opener's page (R3CY2): a pop-up's
      // address, judged as its opener stands. Held, it is closed.
      if (!may(page, url)) {
        hold(url, "popup");
        await route.abort("blockedbyclient");
        await page.close().catch(() => undefined);
        return;
      }
    }
    if (request.isNavigationRequest() && frame === page.mainFrame()) {
      // A new document starts afresh: not acted on, and loading from its own sites.
      documents.set(page, { loaded: new Set(), acted: false });
      await route.continue();
      return;
    }
    if (!may(page, url)) {
      hold(url, "subresource");
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  };
  await context.route("**/*", (route) =>
    decide(route).catch(() =>
      route.abort("blockedbyclient").catch(() => undefined)
    )
  );
  // The context's route never sees a websocket (R3CY2): it is asked here, as the tab being worked
  // in stands. One refused is closed before it reaches the network.
  await context.routeWebSocket(
    () => true,
    (socket) => {
      const url = socket.url();
      if (may(workingTab(), url)) {
        socket.connectToServer();
        return;
      }
      hold(url, "websocket");
      void socket
        .close({ code: 1008, reason: "blocked" })
        .catch(() => undefined);
    }
  );
  return {
    acted: (page) => {
      const state = stateOf(page);
      state.acted = true;
      // The agent acting in a pop-up makes it a tab of its own (R3CY2).
      state.openerUrl = undefined;
    },
    pressed: (page) => {
      press = { page, at: now(), opened: false };
    },
    held,
    heldCounts: () => ({ ...counts, sites: heldSites.size }),
  };
}

/** A form's text as it reads plain: plus as a space, percent-encoding undone where it parses. */
function plainOf(text: string) {
  const spaced = text.replaceAll("+", " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

/** Each string literal a JSON body holds, as it reads once its escapes are undone. */
function jsonStringsOf(body: string) {
  return [...body.matchAll(/"((?:[^"\\]|\\.)*)"/gu)].flatMap(([literal]) => {
    try {
      const read = z.string().safeParse(JSON.parse(literal));
      return read.success ? [read.data] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The texts a request carries, each as a form would have written it and as it reads plain (BW53):
 * its address, its query's values with plus as a space and percent-encoding undone, and its body
 * raw, undone the same way, its form fields one by one, and a JSON body's strings. Nothing here is
 * kept or logged.
 */
function carriedTexts(url: string, body: string | null) {
  const texts = [url, plainOf(url)];
  const parsed = URL.parse(url);
  if (parsed !== null) texts.push(...parsed.searchParams.values());
  if (body !== null && body !== "") {
    texts.push(
      body,
      plainOf(body),
      ...new URLSearchParams(body).values(),
      ...jsonStringsOf(body)
    );
  }
  return texts.join("\n");
}

/** What the check that keeps their details on their site needs of the browser (BW53). */
export interface DetailsOut {
  /** Whether a text holds one of their sealed details whole (`PersonTrail.carries`). */
  readonly carries: (text: string) => boolean;
  /** Whether the latest act is a press the commit gate's yes covered, still in its stretch. */
  readonly mayCarry: () => boolean;
  /** The person holds the browser: what they send is theirs to send. */
  readonly personHolds: () => boolean;
  /** One was stopped: said on the latest act's journey. */
  readonly stopped: () => void;
  /** The tab being worked in, for a new window's first address, which names no frame. */
  readonly workingTab: () => Page;
}

/**
 * A detail leaves its site only by a press their yes covered (decision BW53). A top-level
 * navigation (a tab's main frame, or a new window's first address) to another site than the page
 * it leaves, whose address or body carries one of their sealed details, is stopped before it leaves
 * unless the latest act is a press the commit gate's yes covered, in its own stretch: that press's
 * journey may carry their details to the payment page, which is what they approved. The page stays
 * where it was, and nothing of theirs has left. Where it is drawn: a request inside a page (a shop's
 * own call to its payment processor) and a redirect a site's own server answers are that site's
 * work, and are not touched here; the site they shared with is free to do it.
 */
export async function holdDetailsOut(
  context: BrowserContext,
  details: DetailsOut
) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (
      !request.isNavigationRequest() ||
      request.redirectedFrom() !== null ||
      details.personHolds()
    ) {
      await route.fallback();
      return;
    }
    let from: string;
    try {
      const frame = request.frame();
      if (frame !== frame.page().mainFrame()) {
        await route.fallback();
        return;
      }
      from = frame.page().url();
    } catch {
      from = details.workingTab().url();
    }
    const url = request.url();
    const to = requestSiteOf(url);
    if (
      to === undefined ||
      to === requestSiteOf(from) ||
      details.mayCarry() ||
      !details.carries(carriedTexts(url, request.postData()))
    ) {
      await route.fallback();
      return;
    }
    details.stopped();
    // Aborted, not refused: the page stays as it was, with no error page in its place.
    await route.abort("aborted");
  });
}

/** What the check of where a bound press goes needs of the browser (BW54, the round's D1). */
export interface PressDestinationCheck {
  /** Whether a press their yes bound is under way, its own navigation not yet gone. */
  readonly checking: () => boolean;
  /** The person holds the browser: where they go is theirs to choose. */
  readonly personHolds: () => boolean;
  /** Whether the browser has said how a navigation to that address was asked for. */
  readonly knowsHow: (url: string) => boolean;
  /** Whether how this navigation was asked for decides its check, so is waited for. */
  readonly howMatters: (inFrame: boolean) => boolean;
  /** A check is deciding (`true`) or decided (`false`), so the act's result can wait for it. */
  readonly deciding: (on: boolean) => void;
  /**
   * Whether this navigation, from that tab (or a window not yet a tab), in its main frame or one
   * of its frames, may go to that host.
   */
  readonly goes: (
    tab: Page | undefined,
    url: string,
    host: string,
    inFrame: boolean
  ) => boolean;
  /** Waits that long: the moment the browser is given to say how a navigation was asked for. */
  readonly sleep: (ms: number) => Promise<void>;
}

/** How long a navigation under a bound press waits for the browser to say how it was asked (D1). */
const askedWaitMs = 300;
const askedStepMs = 10;

/**
 * A press their yes bound, whose page stated where it goes, goes where that yes named (decisions
 * BW54, the round's D1, BW62; what is checked is `Causes.destinationGoes`). Where its question
 * named another site as where it sends the order, every top-level navigation of the press's
 * stretch from the page's own site, however it is set off, goes only to that site or the page's
 * own. Otherwise the press's own navigation (the form it submits, the link it follows, as the
 * browser says it was asked for) from the document it was made on, in its tab, a frame of it, or
 * the first address of a window it opens, to a site that yes did not name is stopped, and a
 * navigation the page's script sets off is the journey (BW51). Stopped is aborted before it
 * leaves: the form's own submission has sent nothing yet. A redirect a site's own server answers,
 * and every hop after the first, is that site's work and is not touched here, as `holdDetailsOut`
 * draws the same line; and nothing is checked while the person holds the browser.
 */
export async function holdPressDestination(
  context: BrowserContext,
  check: PressDestinationCheck
) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (
      !check.checking() ||
      !request.isNavigationRequest() ||
      request.redirectedFrom() !== null ||
      check.personHolds()
    ) {
      await route.fallback();
      return;
    }
    let tab: Page | undefined;
    let inFrame = false;
    try {
      const frame = request.frame();
      tab = frame.page();
      inFrame = frame !== tab.mainFrame();
    } catch {
      // A window's first address names no frame yet: it is checked as the press's own.
      tab = undefined;
    }
    const url = request.url();
    const host = URL.parse(url)?.hostname ?? "";
    // The browser says how a navigation was asked for just before it asks for it; a moment more
    // is waited for, so a script's move is not taken for the form's own.
    check.deciding(true);
    let goes: boolean;
    try {
      /* oxlint-disable eslint/no-await-in-loop -- A short wait, a step at a time, up to a cap. */
      for (
        let waited = 0;
        waited < askedWaitMs &&
        check.howMatters(inFrame) &&
        !check.knowsHow(url) &&
        check.checking();
        waited += askedStepMs
      ) {
        await check.sleep(askedStepMs);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      goes = check.goes(tab, url, host, inFrame);
    } finally {
      check.deciding(false);
    }
    if (goes) {
      await route.fallback();
      return;
    }
    // Aborted, not refused: the page stays where it was, with no error page in its place.
    await route.abort("aborted");
  });
}
