/**
 * Where the browser stands, checked once, at the start of every act and every read of the browser
 * worker (decision BW40). Every tool that acts on a page or reads one gets its browser and its page
 * here, through `standingBrowser`, and nowhere else (`tests/source/browser-standing.test.ts`
 * counts them), so however the browser got where it is, it acts and reads only on one of the run's
 * known sites: the job's own, a site their yes named (`passSites`), a site a followed journey
 * rested on (`followedSites`) or passed through (`followedHow`, `startedFrom`), or a site their own
 * message gave (STY1). Anywhere else, nothing is pressed, typed or read to the model: the browser
 * goes back, or reopens the last page this check passed by its address, and the step is refused as
 * `off_site` in the registry's words.
 *
 * One plain exception, IN TRANSIT (BW51): from an act that was allowed to leave until the worker
 * next looks, every main-frame move, however it was set off, is that act's journey. Where the
 * browser rests then is a followed site, for reading, its chain recorded and every site of it passed
 * through the domain table; a hop begun past the act's own wait and the adapter's allowance is
 * nobody's. What may be done there is unchanged: their details need share_details naming that
 * site, a commit needs the gate bound to that host, a sign-in, a code or a bank's check goes to the
 * person.
 */
import {
  browsingAllowed,
  hostOfAddress,
  ownSiteOf,
  sayableSite,
} from "@core/browser/domains";
import { standingOf } from "@core/browser/steps";
import type { Journey, JourneyHop, PageSnapshot } from "@core/ports/browser";
import { sitesOfTheirAsk } from "./look-only";
import { browserNote } from "./notes";
import { ownedBrowser, refusedStep, runOf, updateRun } from "./session";
import type { RunState, Transit } from "./session";
import { siteVerdict, verdictWords } from "./sites";

type Opened = Awaited<ReturnType<typeof ownedBrowser>>;
type StandingContext = Parameters<typeof ownedBrowser>[0];

/** Whether two addresses are on one site as every one-site rule reads it (`ownSiteOf`, BW41). */
function sameSiteAs(url: string, other: string) {
  const site = ownSiteOf(hostOfAddress(url) ?? "");
  return site !== "" && site === ownSiteOf(hostOfAddress(other) ?? "");
}

/**
 * The run's known sites besides the job's own (BW51): a site their yes named, every site a followed
 * journey rested on or passed through, and the site the start address named (BW50) with every site
 * its own journey went through.
 */
function knownSitesOf(run: RunState) {
  return [
    ...(run.passSites ?? []),
    ...(run.followedSites ?? []),
    ...(run.followedHow ?? []).flatMap(({ through }) => through),
    ...(run.startedFrom === undefined
      ? []
      : [run.startedFrom.site, ...run.startedFrom.through]),
  ];
}

/** The sites a journey went through, first to last, a site met twice in a row once (BW51). */
export function sitesOfJourney(hops: readonly JourneyHop[]) {
  const sites: string[] = [];
  for (const { url } of hops) {
    const site = ownSiteOf(hostOfAddress(url) ?? "");
    if (site !== "" && sites.at(-1) !== site) sites.push(site);
  }
  return sites;
}

/** What following a journey came to (BW51). */
export type Followed =
  | { readonly kind: "followed"; readonly note: string }
  | { readonly kind: "nobody" }
  | { readonly kind: "barred"; readonly words: string | undefined };

/**
 * Where the browser rests (`url`) read as an act's journey (BW51): its own, where the journey is
 * that act's (`transit.act`), its last hop began inside the act's stretch and is on the site the
 * browser rests on. Then every site of the chain must pass the domain table, the landing is
 * recorded as a followed site with how it was reached, and the followed note is the words. A hop
 * past the stretch, a journey of another act, or none the adapter could tell is nobody's.
 */
export async function followJourney(
  context: StandingContext,
  sessionId: string,
  url: string,
  journey: Journey | undefined,
  transit: Transit
): Promise<Followed> {
  const host = hostOfAddress(url) ?? "";
  const site = ownSiteOf(host);
  const last = journey?.hops.at(-1);
  if (
    journey === undefined ||
    journey.act !== transit.act ||
    last === undefined ||
    last.late ||
    site === "" ||
    ownSiteOf(hostOfAddress(last.url) ?? "") !== site
  ) {
    return { kind: "nobody" };
  }
  const through = sitesOfJourney(journey.hops);
  const hosts = [
    ...new Set(
      journey.hops.flatMap(({ url: hop }) => {
        const at = hostOfAddress(hop);
        return at === undefined || at === "" ? [] : [at];
      })
    ),
  ];
  for (const at of hosts) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each site of the chain, in its order.
    const verdict = await siteVerdict(at);
    if (!browsingAllowed(verdict.policy)) {
      return { kind: "barred", words: verdictWords(verdict, at) };
    }
  }
  updateRun(sessionId, (current) => ({
    ...current,
    followedSites: [...new Set([...(current.followedSites ?? []), site])].slice(
      -4
    ),
    followedHow: [
      ...(current.followedHow ?? []),
      { site, act: transit.how, through },
    ].slice(-8),
  }));
  return {
    kind: "followed",
    note: await browserNote(context, "note/browser.one-site.followed", {
      site: sayableSite(host),
      act: actWords(transit.how),
      through: through.map((one) => sayableSite(one)).join("›"),
    }),
  };
}

/** An act's kind as the followed note says it (BW51). */
function actWords(how: string) {
  switch (how) {
    case "navigate":
      return "address";
    case "start":
      return "start address";
    case "press":
      return "key";
    case "check":
      return "tick";
    default:
      return "press";
  }
}

/**
 * Where an address stands for this run: on a site the job may be on (`here`), on no site
 * (`nowhere`), or anywhere else (`away`). The sites their own message gave are read only when
 * the run's own lists do not already place it.
 */
export async function standsAt(
  context: StandingContext,
  sessionId: string,
  url: string
) {
  const run = runOf(sessionId);
  // The site the start address named stays one of the job's after its own redirects landed the
  // browser elsewhere (BW46, fourth cold check): a queue or a sign-in the start went through sends
  // the browser back there by itself, and the job was that site's before it was the landing's.
  const kept = knownSitesOf(run);
  const standing = standingOf(run, url, kept);
  if (standing !== "away") return standing;
  const theirs = await sitesOfTheirAsk(context);
  return theirs.length === 0
    ? standing
    : standingOf(run, url, [...kept, ...theirs]);
}

/**
 * Back to the page a step left for another site (BW33, BW36): back, and where back does not return
 * it to that page's site (a tab the page opened, a page that replaced itself), that page by its own
 * address. Never throws: the refusal says what happened either way.
 */
export async function goBackTo(
  browser: Pick<Opened, "port" | "ctl">,
  sessionId: string,
  url: string
) {
  const back = await browser.port
    .act(sessionId, { type: "back" }, browser.ctl)
    .catch(() => undefined);
  if (back === undefined || !sameSiteAs(back.url, url)) {
    await browser.port
      .act(sessionId, { type: "navigate", url }, browser.ctl)
      .catch(() => undefined);
  }
}

/**
 * Where the browser stands by an address alone (BW40): here, or nowhere, it returns; in transit
 * (BW51), a rest its act's journey reached is followed and its note returned; anywhere else the
 * browser is taken back (to the last page this check passed, by its address where back does not
 * reach it) and the step is refused as `off_site`, nothing of the page read to the model and
 * nothing done on it. An address this check passes is the run's last proven page.
 */
async function standOn(
  context: StandingContext,
  browser: Pick<Opened, "port" | "ctl">,
  sessionId: string,
  url: string,
  transit?: { readonly transit: Transit; readonly journey: Journey | undefined }
): Promise<string | undefined> {
  let standing = await standsAt(context, sessionId, url);
  let note: string | undefined;
  if (standing === "away" && transit !== undefined) {
    const followed = await followJourney(
      context,
      sessionId,
      url,
      transit.journey,
      transit.transit
    );
    if (followed.kind === "barred") {
      await takenBack(context, browser, sessionId);
      throw refusedStep(
        followed.words ?? "That site is one the browser does not open.",
        "off_site"
      );
    }
    if (followed.kind === "followed") {
      standing = "here";
      note = followed.note;
    }
  }
  if (standing === "here") {
    if (runOf(sessionId).proven !== url) {
      updateRun(sessionId, (run) => ({ ...run, proven: url }));
    }
    return note;
  }
  if (standing === "nowhere") return undefined;
  // A page that sent the browser on to a site it does not know a second time, after it was taken
  // back once, would only send it on again (a ticket queue that releases to a third site, BW57):
  // the browser stays where it is, nothing there is read or done, and the worker is told its two
  // ways on. The loop cannot run: the same page to the same site is never answered by going back
  // twice. The first time, as BW40 has it, it is taken back.
  const from = runOf(sessionId).proven;
  const to = ownSiteOf(hostOfAddress(url) ?? "");
  if (from !== undefined && to !== "") {
    const seen = runOf(sessionId).sentOn ?? [];
    if (seen.some((move) => move.from === from && move.to === to)) {
      throw refusedStep(
        await browserNote(context, "note/browser.one-site.sent-on", {
          site: sayableSite(hostOfAddress(url) ?? to),
        }),
        "off_site"
      );
    }
    updateRun(sessionId, (run) => ({
      ...run,
      sentOn: [...(run.sentOn ?? []), { from, to }].slice(-16),
    }));
  }
  await takenBack(context, browser, sessionId);
  throw refusedStep(
    await browserNote(context, "note/browser.one-site.off-site"),
    "off_site"
  );
}

/** Back to the last page this check passed: back, or that page by its address (BW40). */
async function takenBack(
  context: StandingContext,
  browser: Pick<Opened, "port" | "ctl">,
  sessionId: string
) {
  const proven = runOf(sessionId).proven;
  const back = await browser.port
    .act(sessionId, { type: "back" }, browser.ctl)
    .catch(() => undefined);
  if (
    proven !== undefined &&
    (back === undefined ||
      (await standsAt(context, sessionId, back.url)) !== "here")
  ) {
    await browser.port
      .act(sessionId, { type: "navigate", url: proven }, browser.ctl)
      .catch(() => undefined);
  }
}

/**
 * The page as it is, where the browser stands where this job may be; otherwise the browser is
 * taken back and the step is refused as `off_site` (`standOn`). Inside the call that made an act
 * allowed to leave, the run is still in transit (BW51): a rest its journey reached is followed,
 * and the followed note returned; the transit is left for the worker's next call to end.
 */
export async function pageOnSite(
  context: StandingContext,
  browser: Pick<Opened, "port" | "ctl">,
  sessionId: string,
  page: PageSnapshot
) {
  const { transit } = runOf(sessionId);
  const moving =
    transit === undefined
      ? undefined
      : {
          transit,
          journey:
            (
              await Promise.resolve()
                .then(() => browser.port.get(sessionId, browser.ctl))
                .catch(() => null)
            )?.journey ?? undefined,
        };
  const followed = await standOn(context, browser, sessionId, page.url, moving);
  return { page, followed };
}

/**
 * The address where a read may dismiss the page's pop-ups (BW46): the page's own, where it stands
 * on one of the job's sites, and none ("") anywhere else, so nothing is pressed on a page no check
 * has passed.
 */
export async function dismissibleAt(
  context: StandingContext,
  sessionId: string,
  url: string
) {
  return (await standsAt(context, sessionId, url)) === "here" ? url : "";
}

/**
 * The run's transit, taken (BW51): the worker is looking now, so after this call nothing more is
 * that act's journey.
 */
function takeTransit(sessionId: string) {
  const { transit } = runOf(sessionId);
  if (transit !== undefined) {
    updateRun(sessionId, (run) => ({ ...run, transit: undefined }));
  }
  return transit;
}

/**
 * The page the browser stands on, checked before anything is done on it (BW40, BW46): where it is,
 * read by its address alone (`port.get`), with nothing pressed, dismissed or read; then, only where
 * that passed, the page read, its pop-ups dismissed only while it is still at that address; and the
 * read's own address checked again. An adapter that cannot say where it is dismisses nothing. A
 * run in transit (BW51) is read here for the last time, and the followed note, where its journey
 * was followed, is said.
 */
async function standingRead(
  context: StandingContext,
  browser: Pick<Opened, "port" | "ctl">,
  sessionId: string
) {
  const transit = takeTransit(sessionId);
  // A port that cannot say where it is (or fails to) leaves this to the read below, with nothing
  // dismissed on it.
  const session = await Promise.resolve()
    .then(() => browser.port.get(sessionId, browser.ctl))
    .catch(() => null);
  const at = session?.url;
  const moving =
    transit === undefined
      ? undefined
      : { transit, journey: session?.journey ?? undefined };
  const followed =
    at === undefined
      ? undefined
      : await standOn(context, browser, sessionId, at, moving);
  const page = await browser.port.observe(sessionId, browser.ctl, {
    dismissAt:
      at === undefined ? "" : await dismissibleAt(context, sessionId, at),
  });
  const after = await standOn(context, browser, sessionId, page.url, moving);
  return { page, followed: followed ?? after };
}

/** The page the browser stands on, checked before anything is done on it (`standingRead`). */
export async function standingPage(
  context: StandingContext,
  browser: Pick<Opened, "port" | "ctl">,
  sessionId: string
) {
  return (await standingRead(context, browser, sessionId)).page;
}

/**
 * The worker's browser and its page, the one way a tool that acts on a page or reads one gets
 * either (BW40): the owned browser (`ownedBrowser`, the market's gated port), then the page as it
 * is, kept to where this job may be (`standingRead`), with the followed note where a run in
 * transit was followed there (BW51).
 */
export async function standingBrowser(
  context: StandingContext,
  sessionId: string
) {
  const opened = await ownedBrowser(context, sessionId);
  const { page, followed } = await standingRead(context, opened, sessionId);
  return { ...opened, page, followed };
}
