/**
 * A shop's page the plain reader was turned away from, read once more in a real browser (decisions
 * SXSY3-1 and SXSY3-2). A shop's site may turn away a reader that announces itself as a page
 * reader, so the person would hear no price at all, where the page opens at once in a browser.
 *
 * Our own browser, which says it is an AI agent's (BR1) and signs its requests where the market
 * has that on (P7), leaving through the shop's own country's way out where the file names one
 * (SXSY3-2): for any page of a shopping job, and a store the person named in any job. A store they
 * named is a shop's site, never a site whose name is only a word of theirs or one they pasted that
 * is no shop (`namesStore`, SXSY3-9). Turned away there too, the page is said as not read: there
 * is no other try. It presses, types and signs in to nothing: it opens the page, reads it and
 * closes. A check only a person can pass is never answered: it is handed to them, with the page's
 * link, as every refusal is (SH4). A legal notice is never tried again anywhere.
 *
 * Only a page this job may read already reaches here (`web_fetch`'s read set). Nothing a model
 * wrote picks a try: code reads each page's own verdict (`pageVerdict`).
 *
 * Any other job's public page is opened once more in our own browser too (SXSY3-14 to SXSY3-18,
 * `readPageInBrowser`): a bank's fee page, an airline's baggage page or a provider's send-money
 * page the reader was turned away from is no shop.
 */
import { productionComposition } from "@compose/production";
import { pageOpens, shopReads } from "@config/settings";
import { hostOfAddress, readHeldBack, siteOf } from "@core/browser/domains";
import type { SiteTable } from "@core/browser/domains";
import { pageVerdict } from "@core/browser/stage";
import { namesStore, shopCountryOf } from "@core/commerce/named-stores";
import {
  BrowserPacedError,
  isHeldBack,
  refusedHostOf,
  snapshotHopsKept,
} from "@core/ports/browser";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import { EmptyChainError, PortDeniedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { pageMediaOf } from "@core/ports/page-media";
import type { BrowserTry, ReadablePage } from "@core/ports/page-read";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { turnAttributes } from "../messaging/attributes";
import { mayFollowRedirect } from "../messaging/taint";
import { logFailure, traceMetric } from "../messaging/trace";
import { taskWorkerIdentity } from "../orchestration/identity";
import { turnPrompts } from "../registry/turn";
import { turnStack } from "../turn-stack";

/** A desktop's window, so a shop shows its full product page and not its app's prompt. */
const desktop = { width: 1280, height: 900 } as const;
/** How long a browser of ours is left open by itself if nothing closes it. */
const idleSeconds = 60;
/** The most a close may take: it goes whatever the read's own time did. */
const closeMs = 10_000;

/** Which try read it: our own browser, the only one. */
type Tier = "own";

type ShopRead =
  | {
      readonly outcome: "read";
      readonly page: ReadablePage;
      readonly tier: Tier;
    }
  /** A check only a person can pass stood in front of the page on every try. */
  | { readonly outcome: "check" }
  /** Turned away on every try there was. */
  | { readonly outcome: "refused" }
  /** A sign-in wall stood in place of the page: theirs to open, never ours (the cold check's M1). */
  | { readonly outcome: "sign_in" }
  /** The site's own 429 to the browser kept it away (CO-1): the site asked us to slow down. */
  | { readonly outcome: "slowed" }
  /** Our own pacing kept the browser away: nothing the site did, so nothing said of it (M3). */
  | { readonly outcome: "paced" }
  /**
   * A hop the plain reader would not follow (H1): to a site the table holds back (`at` unset), or
   * on to a site nobody vouched for (`at`, that hop). Nothing of where it went is read.
   */
  | { readonly outcome: "stopped"; readonly at?: string | undefined }
  /** No try: not a page this job opens in a browser, the job's bound, or no browser here. */
  | { readonly outcome: "not_tried" };

type Context = Parameters<typeof turnStack>[0] & {
  readonly abortSignal?: AbortSignal | undefined;
};

/** What one look at an open browser found. */
interface Look {
  readonly verdict: ReturnType<typeof pageVerdict>["verdict"];
  readonly snapshot: PageSnapshot;
  /** A check only a person can pass: a challenge widget, never one that clears by itself. */
  readonly check: boolean;
  /** A 451: never tried again anywhere. */
  readonly legal: boolean;
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * The page as the browser shows it, looked at again while a check that clears by itself is up
 * ("Just a moment..."), a few seconds each time. Nothing is pressed or typed: a check that needs a
 * person stays up, and is said as that.
 */
async function lookAt(browser: BrowserPort, id: string, ctl: Ctl) {
  let look: Look | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each look waits for the page to settle first. */
  for (let at = 0; at <= shopReads.challengeLooks; at += 1) {
    if (at > 0) await pause(shopReads.challengeWaitMs, ctl.signal);
    const snapshot = await browser.observe(id, ctl);
    const { verdict } = pageVerdict(snapshot);
    look = {
      verdict,
      snapshot,
      check: snapshot.signals.captcha,
      legal: snapshot.signals.legalNotice,
    };
    if (verdict !== "challenge" || look.check) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return look;
}

/** The page a look found, in a page reader's shape, with what its markup says it is for. */
async function pageOf(
  browser: BrowserPort,
  id: string,
  snapshot: PageSnapshot,
  ctl: Ctl
): Promise<ReadablePage> {
  // What its markup says, where this browser reads markup: a product's name, price and photo.
  const media = await browser
    .readMedia(id, ctl)
    .then(pageMediaOf)
    .catch(() => undefined);
  return {
    url: snapshot.url,
    title: snapshot.title,
    text: snapshot.lines ?? snapshot.text,
    mediaType: "text/html",
    complete: snapshot.whole === true,
    media,
  };
}

/** The table the plain reader's gate holds every read to (`readHeldBack`), or undefined unread. */
function readTable(): Promise<SiteTable | undefined> {
  return productionComposition.source
    .effective()
    .then(({ plane }) => ({
      domains: plane.browser.domains,
      stops: plane.browser.stops,
    }))
    .catch((cause: unknown) => {
      logFailure("shop page read", cause);
      return undefined;
    });
}

/** An http or https address: a browser's own pages (an error page, a blank tab) are no hop. */
function onTheWeb(address: string) {
  return /^https?:\/\//iu.test(address);
}

/**
 * Where the browser went, put hop by hop to the rules the plain reader puts each redirect to
 * (H1): every address its tab asked to load, each redirect's hop, a refresh's and a script's
 * navigation, then where it stands, each to the table its gate holds reads to (`readHeldBack`)
 * and to the read set's rule from the hop before (`mayFollowRedirect`), and where it stands to
 * that rule from where it started too. Undefined where every hop may go. A browser that cannot
 * say its hops is judged by where it started and where it stands; one that asked for more hops
 * than it keeps is stopped, as one whose start is unknown.
 */
async function hopsStopped(
  context: Context,
  start: string,
  snapshot: PageSnapshot,
  table: SiteTable
): Promise<{ readonly kind: "stopped"; readonly at?: string } | undefined> {
  const asked = snapshot.hops ?? [start];
  if (asked.length >= snapshotHopsKept) return { kind: "stopped" };
  const chain = [
    ...(asked[0] === start ? [] : [start]),
    ...asked,
    ...(onTheWeb(snapshot.url) && snapshot.url !== asked.at(-1)
      ? [snapshot.url]
      : []),
  ];
  const { auth } = context.session;
  /* oxlint-disable eslint/no-await-in-loop -- Each hop after the one before, as the reader asks. */
  for (const [at, to] of chain.entries()) {
    const from = chain[at - 1];
    if (from === undefined || from === to) continue;
    if (readHeldBack(to, table) !== undefined) return { kind: "stopped" };
    if (!(await mayFollowRedirect(auth, from, to))) {
      return { kind: "stopped", at: to };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // Where it stands, from where it started, as the reader's own read is judged (two hops on).
  const landed = chain.at(-1) ?? start;
  if (
    chain.length > 2 &&
    landed !== start &&
    !(await mayFollowRedirect(auth, start, landed))
  ) {
    return { kind: "stopped", at: landed };
  }
  return undefined;
}

/**
 * One try: open the page, look, keep what it shows if it is the page, close. `shop` for a shop's
 * page (its country's way out); none for any other page, which leaves through the market's own way
 * out as every browser of ours does (BR3). `challenge` is a check that did not clear by itself in
 * the looks it was given, and `timed_out` a try that ran past `pageMs`; the shop reads say them as
 * before (SXSY3-14). Our own browser is held to the reader's table at every hop before it goes
 * (`heldBack`, H1). A sign-in form is a sign-in wall, never the page (M1).
 */
async function tryOnce(
  context: Context,
  url: string,
  shop: { readonly country: string | undefined } | undefined,
  pageMs: number
): Promise<
  | { readonly kind: "read"; readonly page: ReadablePage }
  | {
      readonly kind:
        | "check"
        | "challenge"
        | "refused"
        | "legal"
        | "paced"
        | "slowed"
        | "sign_in"
        | "timed_out"
        | "none";
    }
  | { readonly kind: "stopped"; readonly at?: string }
> {
  const principal =
    context.session.auth.current?.principalId ??
    context.session.auth.initiator?.principalId;
  if (principal === undefined) return { kind: "none" };
  const turn = await turnStack(context).catch((cause: unknown) => {
    logFailure("shop page read", cause);
    return undefined;
  });
  if (turn === undefined) return { kind: "none" };
  // No table read, no browser: nothing would hold its hops to the reader's gate.
  const table = await readTable();
  if (table === undefined) return { kind: "none" };
  const { stack, ctl } = turn;
  const timeout = AbortSignal.timeout(pageMs);
  const signal = AbortSignal.any([
    context.abortSignal ?? new AbortController().signal,
    timeout,
  ]);
  const control = ctl(signal);
  let id: string | undefined;
  try {
    const session = await stack.browser.create(
      {
        workspaceId: accessScopeForUser(principal).workspaceId,
        persistProfile: false,
        startUrl: url,
        viewport: desktop,
        idleTimeoutSec: idleSeconds,
        shop,
        heldBack: table,
      },
      control
    );
    id = session.id;
    const look = await lookAt(stack.browser, id, control);
    if (look === undefined) return { kind: "refused" };
    // Where it went first: a hop the reader would not follow ends the read, nothing of it read.
    const stopped = await hopsStopped(context, url, look.snapshot, table);
    if (stopped !== undefined) return stopped;
    if (look.legal) return { kind: "legal" };
    if (look.check) return { kind: "check" };
    // A sign-in form in place of the page is a sign-in wall: the person's to open (M1).
    if (look.snapshot.signals.login) return { kind: "sign_in" };
    if (look.verdict === "challenge") return { kind: "challenge" };
    if (look.verdict !== "ok") return { kind: "refused" };
    return {
      kind: "read",
      page: await pageOf(stack.browser, id, look.snapshot, control),
    };
  } catch (cause) {
    // A hop to a site the reader's table holds back, stopped before it went (H1).
    if (isHeldBack(cause)) return { kind: "stopped" };
    // The site's own 429 to the browser: it is left alone, never tried another way (CO-1). Our
    // own pacing is no word of the site's (M3).
    if (cause instanceof BrowserPacedError) {
      return { kind: cause.by === "site" ? "slowed" : "paced" };
    }
    // The site dropped or refused the browser's connection (IX1): turned away, as a block page is.
    if (refusedHostOf(cause) !== undefined) return { kind: "refused" };
    // Past its own time, and not because the job itself stopped.
    if (timeout.aborted && context.abortSignal?.aborted !== true) {
      return { kind: "timed_out" };
    }
    // No browser this market may use here, or none open to this try: nothing broke.
    if (
      !(cause instanceof EmptyChainError || cause instanceof PortDeniedError)
    ) {
      logFailure("shop page read", cause);
    }
    return { kind: "none" };
  } finally {
    if (id !== undefined) {
      await stack.browser
        .destroy(id, ctl(AbortSignal.timeout(closeMs)))
        .catch((cause: unknown) => {
          logFailure("shop page read", cause);
        });
    }
  }
}

/**
 * The registry's words beside a page of a store they named, read in a shopping job (SXSY3-4,
 * SXSY3-10): the worker says each store they named, on the card or in a claim of its own. Its words
 * are a shop's price and stock for the card, so no other kind's worker is given them: a research
 * job's comparison is its own plan's. Undefined outside a shopping job, for a page of any site that
 * is no store they named, or where the words cannot be read.
 */
export async function namedStoreNote(context: Context, pageUrl: string) {
  const identity = taskWorkerIdentity(context.session.auth);
  const host = hostOfAddress(pageUrl);
  if (identity?.kind !== "shopping" || host === undefined) return undefined;
  try {
    const task = await readTask(db, identity.taskId);
    if (!task || !namesStore(task.request, siteOf(host), task.vouchedHosts)) {
      return undefined;
    }
    const prompts = await turnPrompts({ taskId: task.id, market: task.market });
    return prompts.text("note/store.named").text;
  } catch (cause) {
    logFailure("shop page read", cause);
    return undefined;
  }
}

/**
 * Whether this page is a store the person named in their own words or typed, on a job of theirs
 * (`namesStore`, SXSY3-9): a site's own answer in place of the page then counts as the store
 * refusing the reader, said with its link (the round-2 diagnosis's y3 fold-in). False outside a
 * job, for any other site, or where the job cannot be read.
 */
export async function storeTheyNamed(context: Context, url: string) {
  const allowed = await mayOpen(context, url).catch((cause: unknown) => {
    logFailure("shop page read", cause);
    return undefined;
  });
  return allowed?.named === true;
}

/**
 * Whether this job opens this page in a browser when the reader is turned away: a shopping job's
 * page, or a store the person named in their own words or typed (`namesStore`: a shop's site, and
 * never one whose name is only a word of theirs, SXSY3-9). Undefined outside a job.
 */
async function mayOpen(context: Context, url: string) {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return undefined;
  const host = hostOfAddress(url);
  if (host === undefined) return undefined;
  const task = await readTask(db, identity.taskId).catch(() => undefined);
  if (!task) return undefined;
  const site = siteOf(host);
  const named = namesStore(task.request, site, task.vouchedHosts);
  const shopping = identity.kind === "shopping";
  return shopping || named
    ? { market: identity.market, job: identity.rootId, site, named, shopping }
    : undefined;
}

/** What one try that read nothing came to, as a read of the page says it. */
function endOf(
  tried: Exclude<Awaited<ReturnType<typeof tryOnce>>, { readonly kind: "read" }>
): Exclude<ShopRead, { readonly outcome: "read" }> {
  if (tried.kind === "stopped") return { outcome: "stopped", at: tried.at };
  switch (tried.kind) {
    case "check":
    case "challenge":
      return { outcome: "check" };
    case "refused":
    case "legal":
      return { outcome: "refused" };
    case "none":
    case "timed_out":
      return { outcome: "not_tried" };
    default:
      return { outcome: tried.kind };
  }
}

/**
 * A shop's page a reader was turned away from, read in our own browser. Turned away there too, it
 * is said as not read: a refusal, or a check that is the person's to pass. Never throws. Its try is
 * said as it was before any other page opened in our browser (SXSY3-14): a check that did not
 * clear by itself as a refusal, and a try past its time as none. It takes from the job's one bound
 * (`takeOpen`): a site new to the job needs room in it, and a site the other way opened is not
 * opened again; a shop's site it opened itself it may open again for another of its pages, as the
 * shops' rulings read each page (M4).
 */
async function readShopInBrowser(
  context: Context,
  url: string,
  allowed: NonNullable<Awaited<ReturnType<typeof mayOpen>>>
): Promise<ShopRead> {
  const said = (tier: Tier, outcome: string) => {
    traceMetric("shop.page_read", 1, {
      market: allowed.market,
      kind: tier,
      outcome,
    });
  };
  // One try, counted by what it came to; a check that did not clear by itself is a refusal here.
  const asBefore = async (
    tier: Tier,
    shop: { readonly country: string | undefined }
  ): Promise<ShopRead> => {
    const tried = await tryOnce(context, url, shop, shopReads.pageMs);
    if (tried.kind === "read") {
      said(tier, "read");
      return { outcome: "read", page: tried.page, tier };
    }
    const code =
      tried.kind === "challenge"
        ? "refused"
        : tried.kind === "timed_out"
          ? "none"
          : tried.kind;
    said(tier, code);
    return code === "refused" ? { outcome: "refused" } : endOf(tried);
  };
  if (!takeOpen(allowed.job, allowed.site, "shop")) {
    said("own", "over_bound");
    return { outcome: "not_tried" };
  }
  // Their own country, for a shop whose address says none; unread, the shop's own address alone.
  const theirs = await productionComposition.source
    .effective()
    .then(({ plane }) =>
      Object.hasOwn(plane.markets, allowed.market)
        ? plane.markets[allowed.market]?.countries[0]
        : undefined
    )
    .catch(() => undefined);
  const country = shopCountryOf(allowed.site, theirs);
  // Read, or not: turned away, a check that is theirs to pass, a legal notice, the site asking the
  // browser to slow down, our own pacing, a sign-in wall or a hop the reader would not follow. Each
  // is said as it is, and nothing tries the page again another way.
  return asBefore("own", { country });
}

// Any job's page, opened once more in our own browser (SXSY3-14 to SXSY3-18) ---------------------

/** Why a page was opened once more: the reader's own error (`openAgainWhy`), or a page of nothing. */
type OpenWhy = NonNullable<BrowserTry["why"]> | "empty";

/** Which way a site was opened: the shops' (`readShopInBrowser`) or any job's page (`openOnce`). */
type OpenedBy = "shop" | "page";

/**
 * The sites each job has opened in a browser of ours, either way, by its root, so its parts share
 * one count (`pageOpens`, M4). In this process only, each lapses after `pageOpens.forgetMinutes`,
 * and past `pageOpens.mostJobsKept` jobs the oldest job's alone goes.
 */
const opened = new Map<
  string,
  { readonly at: number; readonly sites: Map<string, OpenedBy> }
>();

/**
 * Takes one of the job's opens for this site, or says it is over its bound: a site the job has not
 * opened needs room in `mostPerJob`; a site it has is never opened again, but by the shops' way
 * that opened it, for another of the shop's pages.
 */
function takeOpen(
  job: string,
  site: string,
  by: OpenedBy,
  most: number = pageOpens.mostPerJob,
  now = Date.now()
) {
  const lapsed = (at: number) => now - at > pageOpens.forgetMinutes * 60_000;
  const held = opened.get(job);
  const kept = held === undefined || lapsed(held.at) ? undefined : held;
  if (kept !== undefined) {
    const before = kept.sites.get(site);
    if (before !== undefined) return by === "shop" && before === "shop";
    if (kept.sites.size >= most) return false;
    kept.sites.set(site, by);
    return true;
  }
  opened.delete(job);
  for (const [old, entry] of opened) {
    if (lapsed(entry.at)) opened.delete(old);
  }
  // Past the most kept, the oldest job's count alone goes, never every job's.
  while (opened.size >= pageOpens.mostJobsKept) {
    const oldest = opened.keys().next().value;
    if (oldest === undefined) break;
    opened.delete(oldest);
  }
  opened.set(job, { at: now, sites: new Map([[site, by]]) });
  return true;
}

/**
 * One open of a job's public page in our own browser, which says it is an AI agent's (BR1),
 * within the job's bound (`pageOpens`): at most `mostPerJob` sites a job, each once, a stated wait
 * waited out first where it fits, each open held to `pageMs`. It leaves through the market's own
 * way out, and presses, types and signs in to nothing; a check is handed
 * back, never answered. Counted by why and what came of it, with the market and nothing of the
 * site (`page.browser_open`). Never throws.
 */
async function openOnce(
  context: Context,
  url: string,
  why: OpenWhy,
  waitMs: number | undefined
): Promise<ShopRead> {
  const bound = openBoundOf(context);
  const host = hostOfAddress(url);
  if (bound === undefined || host === undefined) {
    return { outcome: "not_tried" };
  }
  const counted = (outcome: string) => {
    traceMetric("page.browser_open", 1, {
      market: bound.market,
      kind: why,
      outcome,
    });
  };
  if (
    (waitMs !== undefined && waitMs > pageOpens.waitMostMs) ||
    !takeOpen(bound.key, siteOf(host), "page", bound.most)
  ) {
    counted("over_bound");
    return { outcome: "not_tried" };
  }
  if (waitMs !== undefined && waitMs > 0) {
    await pause(waitMs, context.abortSignal ?? new AbortController().signal);
  }
  const tried = await tryOnce(context, url, undefined, bound.pageMs);
  counted(tried.kind);
  if (tried.kind === "read") {
    return { outcome: "read", page: tried.page, tier: "own" };
  }
  return endOf(tried);
}

/**
 * Whose count an open of `openOnce` takes from, and its bounds: a job's, by its root (SXSY3-16), or
 * a person's own turn, by its key, one site a turn within a shorter time, since they wait on it
 * (ONP6). A routine's run, with neither, opens none.
 */
function openBoundOf(context: Context) {
  const identity = taskWorkerIdentity(context.session.auth);
  if (identity !== undefined) {
    return {
      key: identity.rootId,
      market: identity.market,
      most: pageOpens.mostPerJob,
      pageMs: pageOpens.pageMs,
    };
  }
  const turn = turnAttributes(context.session.auth);
  if (turn === undefined) return undefined;
  return {
    key: `turn:${turn.turnKey}`,
    market: turn.market,
    most: pageOpens.mostPerTurn,
    pageMs: pageOpens.turnPageMs,
  };
}

/**
 * A page the plain reader could not read, read in a real browser where a reason of the site's own
 * allows it. A shop's page (a shopping job's, or a store they named) the reader was turned away
 * from, or that answered 429, goes the shops' way as before: in our own browser, from the shop's
 * country's way out where the file names one (SXSY3-1 to SXSY3-11). Any other job's page, and a shop's whose reader met a robot check,
 * is opened once more in our own browser alone, within the job's bound (`openOnce`, SXSY3-14).
 * Never a legal notice, a sign-in wall, our own pacing, a page that is gone or a server's error.
 * Never throws.
 */
export async function readPageInBrowser(
  context: Context,
  url: string,
  failed: BrowserTry
): Promise<ShopRead> {
  const allowed = failed.shops
    ? await mayOpen(context, url).catch((cause: unknown) => {
        logFailure("shop page read", cause);
        return undefined;
      })
    : undefined;
  if (allowed !== undefined) return readShopInBrowser(context, url, allowed);
  if (failed.why === undefined) return { outcome: "not_tried" };
  return openOnce(context, url, failed.why, failed.waitMs);
}

/**
 * A page the plain reader read as nothing, or as a page waiting for its script (`complete` false):
 * opened once more in our own browser, within the job's bound (SXSY3-16). Never throws.
 */
export function readShellInBrowser(context: Context, url: string) {
  return openOnce(context, url, "empty", undefined);
}
