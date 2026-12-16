/**
 * Where the browser has been since its latest act began (decision BW51): every main-frame address
 * of the tab acted in, and of any tab opened since, each redirect hop included, first to last, as
 * the driver saw it, however each was set off. Nothing here judges a navigation's cause: an act
 * that may leave is followed wherever its journey goes until the worker next looks, and what may be
 * done where it rests is decided elsewhere, unchanged. This keeps only what the records need, the
 * chain of addresses, and when each began against the act's own wait.
 *
 * The signals, each as Playwright reports it:
 * - the context's `request` for a navigation of a tab's main frame, and for a new window's first
 *   address, which names no frame because its tab does not exist yet; each redirect hop is a
 *   request of its own;
 * - `requestfailed` for one of those, which never reached the page (refused, aborted, replaced by
 *   a newer one), so it is taken off the journey: the browser never stood there;
 * - a tab's main frame committing an address no request of it was seen for (a page restored from
 *   the back-forward cache, a same-document move), so a history step is a hop too.
 *
 * A hop is `late` where it began after the act's own settle wait and `transitMs` (BW51's bound):
 * a move that late is nobody's, whatever came before it.
 */
import type { BrowserContext, Frame, Page, Request } from "playwright-core";
import type { Journey } from "@core/ports/browser";

/** How many hops are kept, newest last: a journey longer than this keeps its newest. */
const keptHops = 60;

interface Hop {
  readonly seq: number;
  /** The tab it was in, or none for a new window's first address, before its tab existed. */
  readonly page: Page | undefined;
  readonly request: Request | undefined;
  readonly url: string;
  /** When it began, by the adapter's clock. */
  readonly at: number;
}

interface Act {
  readonly n: number;
  /** The last hop seen before it began. */
  readonly from: number;
  /** The tab it acted in, and every tab opened since. */
  readonly tabs: Set<Page>;
  /** Where its stretch ends: its settle wait's end and the allowance, once its wait is over. */
  closesAt: number | undefined;
  /** A press the commit gate's yes covered: its journey may carry their details (BW53). */
  readonly yes: boolean;
  held: boolean;
  /**
   * For a press their yes bound whose page stated where it goes (BW54, the round's D1): the sites
   * that yes lets the press's own navigation go to (the form it submits, the link it follows), the
   * document it was made on, and whether a navigation has left it yet. Its own navigation from
   * that document is checked; a navigation the page's script sets off is the journey, recorded.
   */
  readonly goes: readonly string[] | undefined;
  /**
   * The other site their yes's question named as where the press sends the order (BW62): while
   * it is set, in the press's stretch, every top-level navigation from the page's own site to a
   * site that is neither it nor the page's own is stopped, whatever set it off.
   */
  readonly named: string | undefined;
  /** The tab the press was made in. */
  readonly pressedTab: Page;
  readonly fromDocument: string;
  left: boolean;
  /** How the browser said each navigation since it began was asked for, by address (D1). */
  readonly asked: Map<string, string>;
  /** The host a press their yes bound tried to send its navigation to, stopped (BW54). */
  turned: string | undefined;
}

/** Whether a host is on one of these sites: the site itself, or a name under it (BW54). */
function onSiteOf(host: string, sites: readonly string[]) {
  const plain = host.toLowerCase().replace(/\.$/u, "");
  return sites.some((site) => plain === site || plain.endsWith(`.${site}`));
}

/**
 * The ways the browser says a navigation was asked for that are the pressed element's own: the
 * form it submits, the link it follows (Chromium's `Page.frameRequestedNavigation` reasons). A
 * script's own navigation (`scriptInitiated`), a refresh or a reload is none of them.
 */
const ownNavigation: ReadonlySet<string> = new Set([
  "formSubmissionGet",
  "formSubmissionPost",
  "anchorClick",
]);

/** The host of an address, or none. */
function hostOf(url: string) {
  return URL.parse(url)?.hostname ?? "";
}

/** A tab that has no document of its own yet: a window the press may have just opened. */
function blankTab(url: string) {
  return url === "" || url === "about:blank";
}

/** An address without its fragment. */
function documentOf(url: string) {
  const at = url.indexOf("#");
  return at === -1 ? url : url.slice(0, at);
}

/**
 * The page a press was made on, as its check of where the press goes tells it (BW54): by its
 * origin, which the page's own script cannot change in place. Its address can: `history.pushState`
 * as it is pressed changes the address and not the document, and the press's own navigation is
 * still the one checked. Any navigation that left the origin went through that check first.
 */
function pressedFrom(url: string) {
  return URL.parse(url)?.origin ?? documentOf(url);
}

/** The main frame a navigation request belongs to, or none for a new window's first address. */
function mainFrameOf(request: Request): Frame | null | undefined {
  let frame: Frame;
  try {
    frame = request.frame();
  } catch {
    return undefined;
  }
  return frame === frame.page().mainFrame() ? frame : null;
}

export function newCauses(
  context: BrowserContext,
  now: () => number,
  /** BW51's fixed allowance after an act's own settle wait. */
  transitMs: number
) {
  let seq = 0;
  let acts = 0;
  const hops: Hop[] = [];
  let current: Act | undefined;
  /** How many checks of where a bound press goes are deciding now (`deciding`). */
  let undecided = 0;
  const watched = new WeakSet<Page>();

  const push = (hop: Omit<Hop, "seq">) => {
    if (!/^https?:/iu.test(hop.url)) return;
    seq += 1;
    hops.push({ ...hop, seq });
    if (hops.length > keptHops) hops.shift();
  };

  context.on("request", (request) => {
    if (!request.isNavigationRequest()) return;
    const frame = mainFrameOf(request);
    if (frame === null) return;
    push({ page: frame?.page(), request, url: request.url(), at: now() });
  });
  context.on("requestfailed", (request) => {
    const at = hops.findIndex((hop) => hop.request === request);
    if (at !== -1) hops.splice(at, 1);
  });

  return {
    /** Watches a tab from now on: an address it commits that no request was seen for is a hop. */
    watch(page: Page) {
      if (watched.has(page)) return;
      watched.add(page);
      // A tab opened while an act's stretch is open is part of that act's journey.
      if (
        current !== undefined &&
        (current.closesAt === undefined || now() <= current.closesAt)
      ) {
        current.tabs.add(page);
      }
      page.on("framenavigated", (frame) => {
        if (frame !== page.mainFrame()) return;
        const url = frame.url();
        const last = hops.findLast(
          (hop) => hop.page === page || hop.page === undefined
        );
        if (last !== undefined && documentOf(last.url) === documentOf(url)) {
          return;
        }
        push({ page, request: undefined, url, at: now() });
      });
    },

    /**
     * An act begins in `tab`. `yes` for a press the commit gate's yes covered (BW53); `goes` for
     * one their yes bound, the sites that yes lets it go to (BW54); `named`, the other site of
     * those that its question named as where it sends the order (BW62).
     */
    begin(tab: Page, yes = false, goes?: readonly string[], named?: string) {
      acts += 1;
      current = {
        n: acts,
        from: seq,
        tabs: new Set([tab]),
        closesAt: undefined,
        yes,
        held: false,
        goes,
        named: goes === undefined ? undefined : named,
        pressedTab: tab,
        // Read only for a press their yes bound: no other act's journey is checked.
        fromDocument: goes === undefined ? "" : pressedFrom(tab.url()),
        left: false,
        turned: undefined,
        asked: new Map(),
      };
    },

    /**
     * The browser asked for a navigation to `url`, for `reason` (D1): kept for the press their yes
     * bound that is under way, so its check knows a form's own submission from a script's move.
     */
    requested(url: string, reason: string) {
      const act = current;
      if (act?.goes === undefined || act.left) return;
      act.asked.set(documentOf(url), reason);
    },

    /**
     * Whether a press their yes bound is under way and its own navigation not yet gone (D1): from
     * its start until its page is left or the next act begins. Past its stretch only the press's
     * own navigation from the page it was made on is still checked (`destinationGoes`), so a form
     * the page submits late, repointed, is held as one submitted at once (BW62).
     */
    checking() {
      const act = current;
      return act?.goes !== undefined && !act.left;
    },

    /**
     * Whether how a navigation was asked for decides its check (BW62): not where the question
     * named a site, for a top-level navigation in the press's stretch, which is held to that site
     * however it was set off, so no wait is spent on it.
     */
    howMatters(inFrame: boolean) {
      const act = current;
      if (act?.goes === undefined) return false;
      const inStretch = act.closesAt === undefined || now() <= act.closesAt;
      return inFrame || act.named === undefined || !inStretch;
    },

    /**
     * A check of a navigation under way (`true` as it starts, `false` once decided), so the act's
     * result waits for one still deciding and says a stop it made (BW62): a window the press opens
     * asks a moment after the press's own settle wait.
     */
    deciding(on: boolean) {
      undecided = Math.max(0, undecided + (on ? 1 : -1));
    },

    /** Whether a check of a navigation is still deciding. */
    undecided() {
      return undecided > 0;
    },

    /** Whether the browser has said how a navigation to `url` was asked for, in this act (D1). */
    knowsHow(url: string) {
      return current?.asked.has(documentOf(url)) === true;
    },

    /** The act's own settle wait is over: its stretch runs `transitMs` more. */
    settled() {
      if (current !== undefined && current.closesAt === undefined) {
        current.closesAt = now() + transitMs;
      }
    },

    /** The latest act's journey as it stands now. */
    journey(): Journey | undefined {
      const act = current;
      if (act === undefined) return undefined;
      const closesAt = act.closesAt;
      const journey: Journey = {
        act: act.n,
        hops: hops
          .filter(
            (hop) =>
              hop.seq > act.from &&
              (hop.page === undefined || act.tabs.has(hop.page))
          )
          .map((hop) => ({
            url: hop.url,
            late: closesAt !== undefined && hop.at > closesAt,
          })),
      };
      const turned =
        act.turned === undefined ? journey : { ...journey, turned: act.turned };
      if (!act.held) return turned;
      return { ...turned, held: true };
    },

    /**
     * Whether a navigation may go where it asks, for the press their yes bound whose page stated
     * where it goes (BW54, the round's D1, BW62). Checked: a navigation in the tab the press was
     * made in, from the page it was made on; in a frame of that tab (a form that targets a frame);
     * and, in the press's stretch, the first address of a window it opened (`tab` undefined, or a
     * tab with no document yet: a form or link that targets a new tab). Where their yes's question
     * named another site as where it sends the order (`named`), in the press's stretch, every
     * top-level navigation from the page's own site goes only to that site or the page's own,
     * whatever set it off (the form's own submission, a link, or the page's script cancelling the
     * form and moving the browser): the question said where it goes. Otherwise, and past the
     * stretch, only the press's own navigation is checked (the form it submits, the link it
     * follows, as the browser says it was asked for, `requested`; in the main frame one the browser
     * has not said the cause of is checked as its own, the closed side; in a frame it is not), and
     * a navigation the page's script sets off is the journey, recorded (BW51). A redirect a site's
     * own server answers, and everything after the press's page is left, goes. True to let it go;
     * false, and the host is kept, to stop it.
     */
    destinationGoes(
      tab: Page | undefined,
      url: string,
      host: string,
      inFrame = false
    ) {
      const act = current;
      if (act?.goes === undefined || act.left) return true;
      if (!/^https?:/iu.test(url) || host === "") return true;
      const inStretch = act.closesAt === undefined || now() <= act.closesAt;
      // Held to the site the question named: the press's stretch, a top-level navigation.
      const held = act.named !== undefined && inStretch && !inFrame;
      const fresh =
        inStretch &&
        (tab === undefined || (tab !== act.pressedTab && blankTab(tab.url())));
      if (!fresh) {
        if (tab === undefined) return true;
        if (!act.tabs.has(tab)) return true;
        if (!inStretch && tab !== act.pressedTab) return true;
        if (held) {
          // From the page's own site only: a tab already on the named site is that site's work.
          const standing = hostOf(tab.url());
          if (
            !onSiteOf(standing, act.goes) ||
            onSiteOf(standing, [act.named])
          ) {
            return true;
          }
        } else if (pressedFrom(tab.url()) !== act.fromDocument) {
          return true;
        }
      }
      const how = act.asked.get(documentOf(url));
      const pressOwn = how === undefined ? !inFrame : ownNavigation.has(how);
      if (!(held || pressOwn) || onSiteOf(host, act.goes)) {
        // Only the press's own tab leaving its page ends the check: never a frame's navigation
        // or a window it opened, and, where the question named a site, only arriving there.
        if (
          tab === act.pressedTab &&
          !inFrame &&
          (!held || onSiteOf(host, [act.named]))
        ) {
          act.left = true;
        }
        return true;
      }
      act.turned = host.toLowerCase();
      return false;
    },

    /** Whether a navigation now may carry their details: the yes's own press, in its stretch. */
    mayCarry() {
      return (
        current?.yes === true &&
        (current.closesAt === undefined || now() <= current.closesAt)
      );
    },

    /** A navigation of the latest act's that carried their details was stopped (BW53). */
    held() {
      if (current !== undefined) current.held = true;
    },
  };
}

export type Causes = ReturnType<typeof newCauses>;
