/**
 * How a monitor looks at what it watches, through the market's gated ports: a page through the
 * page-read chain, mail and calendar through the person's own grant, Google's or Microsoft's, in
 * the account the watch was made on (`onConnectedAccount`; WA13, CWK7).
 * The same reads serve the tool that sets a monitor up, which shows them what it sees now, and the
 * sweep, where no model reads anything. A redirect is followed only within the same site, so a
 * page cannot send our server somewhere new every hour. Decisions MN1, MN4 and MN5.
 */
import type { Ctl } from "@core/ports/common";
import type { PageSnapshot } from "@core/ports/browser";
import type { ReadablePage } from "@core/ports/page-read";
import { pageMediaOf } from "@core/ports/page-media";
import type { PageMedia } from "@core/ports/page-media";
import { replyQuery } from "@core/monitors/check";
import type { EventSeen, MailSeen, PriceSeen } from "@core/monitors/check";
import { readFarePage } from "@core/monitors/fare";
import type { FareRead } from "@core/monitors/fare";
import type { MonitorTarget } from "@core/monitors/model";
import { priceFromText } from "@core/monitors/price-text";
import { currencyDigits } from "@core/turn/disclosure";
import type { productionComposition } from "@compose/production";
import { onConnectedAccount } from "../google-workspace/client";
import { searchTerm, within } from "../work/mailbox";
import { logFailure } from "../messaging/trace";

type GatedStack = ReturnType<(typeof productionComposition)["stackFor"]>;

function siteOf(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** A hop that stays on the site it started on. Anywhere else, the read stops. */
function sameSite(from: string, to: string) {
  const start = siteOf(from);
  return start !== undefined && start === siteOf(to);
}

export function readWatchedPage(
  stack: GatedStack,
  url: string,
  ctl: Ctl
): Promise<ReadablePage> {
  return stack.pageRead.read(
    {
      url,
      mayFollow: (at, to) => sameSite(at, to),
      // A look is for the page as it is now, never a copy a turn or an earlier check cached.
      fresh: true,
    },
    ctl
  );
}

/**
 * What a price judge reads off a page: its own markup's price, stock and name, and no words. A page
 * whose words are thin (a shop drawn by scripts) still states its price in its markup, and that
 * price is what is read, so it counts as read.
 */
export function priceSeenOf(page: ReadablePage): PriceSeen {
  const media = page.media;
  return {
    complete: page.complete || media?.price !== undefined,
    amount: media?.price?.amount,
    currency: media?.price?.currency,
    inStock: media?.inStock,
    name: media?.name ?? page.title,
  };
}

/** How far around the event a calendar read looks, so a move of weeks is still seen. */
const calendarBackMs = 24 * 60 * 60_000;
const calendarAheadMs = 60 * 24 * 60 * 60_000;

/**
 * What a reply watch asks its mailbox for: Gmail's own query with the time (`replyQuery`), or
 * Outlook's KQL with the time held by the reader (WA13), from someone, with words in the subject
 * (R7-12), or both. The judge reads every mail it finds again, whole words and all.
 */
export function watchedMailQuery(
  target: Pick<Extract<MonitorTarget, { kind: "reply" }>, "from" | "subject">,
  mailbox: "google" | "microsoft",
  since: number
) {
  if (mailbox === "google") {
    return replyQuery({ from: target.from, subject: target.subject, since });
  }
  return [
    ...(target.from === undefined ? [] : [`from:${searchTerm(target.from)}`]),
    ...(target.subject === undefined
      ? []
      : [`subject:${searchTerm(target.subject)}`]),
  ].join(" ");
}

export async function readWatchedMail(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly target: Extract<MonitorTarget, { kind: "reply" }>;
  readonly since: number;
  readonly ctl: () => Ctl;
  /**
   * Their own press is waiting on it (a chaser's [Send] looks once more first, OLK18): a read of
   * theirs, not a watch's look. Left out, the watch's own look.
   */
  readonly asked?: boolean | undefined;
}): Promise<readonly MailSeen[]> {
  // In the mailbox the watch was made on: Gmail by its own query, Outlook in KQL with the time
  // held here (WA13).
  const mailbox = input.target.mailbox ?? "google";
  const text = watchedMailQuery(input.target, mailbox, input.since);
  return onConnectedAccount({
    userId: input.userId,
    provider: mailbox,
    stack: input.stack,
    ability: "mail.read",
    ctl: input.ctl,
    // On an Outlook the connection service holds, a look of the watches' paced share (OLK29), or
    // a read of their own where their press waits on it.
    asked: () => Promise.resolve(input.asked === true),
    watch: input.asked !== true,
    execute: async (gated, access, ctl) =>
      mailbox === "google"
        ? gated.mail.search({ access, text, maxResults: 20 }, ctl)
        : within(
            await gated.mail.search({ access, text, maxResults: 20 }, ctl),
            // A little before `since`, for a clock that is out, as Gmail's `after:` is read.
            { from: input.since - 2 * 60_000 }
          ),
  });
}

export async function readWatchedCalendar(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly target: Extract<MonitorTarget, { kind: "calendar" }>;
  /** Where the event was when last seen, or now when nothing has been seen. */
  readonly around: number;
  readonly now: number;
  readonly ctl: () => Ctl;
}): Promise<readonly EventSeen[]> {
  const from = Math.min(input.around, input.now) - calendarBackMs;
  const until = Math.max(input.around, input.now) + calendarAheadMs;
  // In the calendar the watch was made on: Google's, or Outlook's (F07, CWK7).
  return onConnectedAccount({
    userId: input.userId,
    provider: input.target.mailbox ?? "google",
    stack: input.stack,
    ability: "calendar.read",
    ctl: input.ctl,
    // On an Outlook the connection service holds, a look of the watches' paced share (OLK29).
    watch: true,
    execute: (gated, access, ctl) =>
      gated.calendar.listEvents(
        {
          access,
          calendarId: input.target.calendarId,
          timeMin: new Date(from).toISOString(),
          timeMax: new Date(until).toISOString(),
          maxResults: 250,
        },
        ctl
      ),
  });
}

/** A Google account owner's id, as the connection row holds it. */
export function accountOwnerOf(userId: string) {
  return userId.replace(/^better-auth:/u, "");
}

// Reads that need a browser (decisions WT1 to WT3) ------------------------------------------

/** A page read in our browser: what it drew, its words line by line, and what its markup says. */
interface BrowserLook {
  readonly snapshot: PageSnapshot;
  /**
   * The page's own words with their line breaks, as a commit's total is read (`pageText`): a
   * snapshot's text is one line, and a price or a fare is read off the line it stands on.
   */
  readonly lines: string;
  readonly media: PageMedia | undefined;
}

/** A desktop's window, so a store and a results page draw what a laptop sees. */
const desktop = { width: 1280, height: 900 } as const;
/** How long one look may take, from opening to the last read. */
const browserLookMs = 25_000;
const settleStepMs = 1500;

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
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
 * Open one public address in our own browser, through the market's gated port (its real-site
 * mode, its way out and its checks on every address, decision RV1), read it until `ready` says
 * it has drawn or the time is up, and close it. Nothing is pressed or typed, and what it read
 * reaches no model: the judge is code. A workspace of its own, so no sign-in is ever used.
 */
async function lookInBrowser(input: {
  readonly stack: GatedStack;
  readonly url: string;
  readonly workspaceId: string;
  readonly ctl: Ctl;
  readonly ready?:
    | ((snapshot: PageSnapshot, lines: string) => boolean)
    | undefined;
  readonly media?: boolean | undefined;
}): Promise<BrowserLook> {
  const { stack, ctl } = input;
  const startedAt = Date.now();
  let id: string | undefined;
  try {
    const browser = await stack.browser.create(
      {
        workspaceId: input.workspaceId,
        persistProfile: false,
        startUrl: input.url,
        viewport: desktop,
        idleTimeoutSec: 60,
      },
      ctl
    );
    id = browser.id;
    const opened = browser.id;
    // The page's words line by line, read beside any element of it; one with none is its text.
    const linesOf = async (snapshot: PageSnapshot) => {
      const ref = snapshot.elements.find((element) => element.ref !== "")?.ref;
      if (ref === undefined) return snapshot.text;
      const target = await stack.browser
        .target(opened, { ref }, ctl)
        .catch(() => null);
      const text = target?.pageText;
      return text === undefined || text === "" ? snapshot.text : text;
    };
    let snapshot = await stack.browser.observe(opened, ctl);
    let lines = await linesOf(snapshot);
    /* oxlint-disable eslint/no-await-in-loop -- One read, a pause, then the next, until it has drawn. */
    while (
      Date.now() - startedAt < browserLookMs &&
      !ctl.signal.aborted &&
      (snapshot.stillLoading === true ||
        (input.ready !== undefined && !input.ready(snapshot, lines)))
    ) {
      await pause(settleStepMs, ctl.signal);
      snapshot = await stack.browser.observe(opened, ctl);
      lines = await linesOf(snapshot);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const media =
      input.media === true
        ? await stack.browser
            .readMedia(opened, ctl)
            .then(pageMediaOf)
            .catch(() => undefined)
        : undefined;
    return { snapshot, lines, media };
  } finally {
    if (id !== undefined) {
      await stack.browser.destroy(id, ctl).catch((cause: unknown) => {
        logFailure("monitor browser close", cause);
      });
    }
  }
}

/** A page the browser could not read as itself: blocked, a challenge, a sign-in wall. */
function turnedAway(snapshot: PageSnapshot) {
  return (
    snapshot.signals.blocked ||
    snapshot.signals.captcha ||
    snapshot.signals.legalNotice ||
    snapshot.signals.login
  );
}

/**
 * A product's price as our browser reads it, for a store that draws its page with scripts and
 * states no price in what the plain reader gets (GAP-20): its markup once drawn, else the price its
 * words state most (`priceFromText`). Never a model's reading.
 */
export async function priceSeenInBrowser(input: {
  readonly stack: GatedStack;
  readonly url: string;
  readonly workspaceId: string;
  readonly currency: string;
  readonly ctl: Ctl;
}): Promise<PriceSeen> {
  const look = await lookInBrowser({
    ...input,
    media: true,
    ready: (snapshot, lines) =>
      priceFromText({
        text: lines,
        title: snapshot.title,
        currency: input.currency,
      }) !== undefined,
  });
  if (turnedAway(look.snapshot)) return { complete: false };
  const marked = look.media?.price;
  if (marked !== undefined) {
    return {
      complete: true,
      amount: marked.amount,
      currency: marked.currency,
      inStock: look.media?.inStock,
      name: look.media?.name ?? look.snapshot.title,
    };
  }
  const read = priceFromText({
    text: look.lines,
    title: look.snapshot.title,
    currency: input.currency,
  });
  if (read === undefined) return { complete: false };
  return {
    complete: true,
    // Major units, as a page's own markup gives them.
    amount: read.amountMinor / 10 ** currencyDigits(input.currency),
    currency: input.currency,
    inStock: read.inStock,
    name: read.name,
  };
}

/** Google Flights' results page for one date, as the flights port links it, read in code. */
export async function readFareDate(input: {
  readonly stack: GatedStack;
  readonly target: Extract<MonitorTarget, { kind: "fare" }>;
  readonly date: string;
  readonly workspaceId: string;
  readonly ctl: Ctl;
}): Promise<{ readonly read: FareRead; readonly link: string | undefined }> {
  const { target } = input;
  const found = await input.stack.flights.search(
    {
      from: target.from,
      to: target.to,
      departOn: input.date,
      returnOn: target.returnOn,
      adults: target.adults,
      cabin: target.cabin,
      maxStops: target.maxStops,
    },
    input.ctl
  );
  const link = found.offers.find((offer) => offer.link)?.link;
  if (!link) {
    return {
      read: { outcome: "unreadable", reason: "not_results" },
      link: undefined,
    };
  }
  const readOf = (snapshot: PageSnapshot, lines: string) =>
    readFarePage({
      text: lines,
      title: snapshot.title,
      from: target.from,
      to: target.to,
      currency: target.currency,
    });
  const look = await lookInBrowser({
    stack: input.stack,
    url: link,
    workspaceId: input.workspaceId,
    ctl: input.ctl,
    ready: (snapshot, lines) => readOf(snapshot, lines).outcome === "read",
  });
  if (turnedAway(look.snapshot)) {
    return { read: { outcome: "unreadable", reason: "not_results" }, link };
  }
  return { read: readOf(look.snapshot, look.lines), link };
}

/** A booking page as our browser draws it, for a slot's judge: its words and what can be pressed. */
export async function readSlotPage(input: {
  readonly stack: GatedStack;
  readonly url: string;
  readonly workspaceId: string;
  readonly ctl: Ctl;
}) {
  const look = await lookInBrowser({
    ...input,
    ready: (snapshot) => snapshot.elements.length > 0,
  });
  const { snapshot } = look;
  return {
    complete: !turnedAway(snapshot) && snapshot.text.trim() !== "",
    text: look.lines,
    title: snapshot.title,
    elements: snapshot.elements.map((element) => ({
      role: element.role,
      name: element.name,
      disabled: element.disabled,
    })),
  };
}
