/**
 * Where stand-ins went in, and their details in place of them (decision WQ3, audit of wave 3c VA3).
 *
 * `fill_stand_ins` records every field that took a stand-in, per site and page, by what it is
 * (role, label, which of its like) as well as its ref, and `browser_act` records the press that
 * took the form on from that page. After their yes, `share_details` has `swapStandInPage`
 * (`core/browser/stand-ins.ts`) go back to that page, type their details into exactly those
 * fields, read the form back, press the same button on and read the total again, in code, so the
 * model spends no calls on it and no field is left holding a stand-in. A yes covers the final press
 * only once every recorded page is swapped and read back, and `actGate` refuses a press that
 * commits while any is not, or while the page shows a stand-in no page shows by chance.
 */
import { placeOf, samePage, swapStandInPage } from "@core/browser/stand-ins";
import type { StandInPage, SwapOutcome } from "@core/browser/stand-ins";
import type { PersonalKind } from "@core/browser/steps";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { pressCommitsByCode } from "./commit";
import { runOf, standInPagesOf, updateRun } from "./session";
import type { RunState } from "./session";

function withPages(
  run: RunState,
  site: string,
  pages: readonly StandInPage[]
): RunState {
  return { ...run, standInPages: { ...run.standInPages, [site]: pages } };
}

/** Record the fields that took stand-ins on this page. A second call on the page adds to it. */
export function noteStandIns(
  sessionId: string,
  site: string,
  reading: PageSnapshot,
  fields: readonly { readonly ref: string; readonly detail: PersonalKind }[]
) {
  const placed = fields.map(({ ref, detail }) => ({
    ...(placeOf(reading, ref) ?? { ref, role: "", name: "", nth: 0 }),
    detail,
  }));
  updateRun(sessionId, (run) => {
    const pages = standInPagesOf(run, site);
    const at = pages.findIndex((page) => samePage(page.url, reading.url));
    const was = pages[at];
    if (was === undefined) {
      return withPages(run, site, [
        ...pages,
        { url: reading.url, fields: placed },
      ]);
    }
    const merged: StandInPage = {
      ...was,
      fields: [
        ...was.fields.filter(
          (field) => !placed.some((one) => one.ref === field.ref)
        ),
        ...placed,
      ],
      swapped: false,
    };
    return withPages(
      run,
      site,
      pages.map((page, index) => (index === at ? merged : page))
    );
  });
}

/** Record the press that took the form on from a page that took stand-ins, the first time. */
export function noteLeftStandInPage(
  sessionId: string,
  site: string,
  before: PageSnapshot,
  ref: string
) {
  const pages = standInPagesOf(runOf(sessionId), site);
  const at = pages.findIndex(
    (page) => samePage(page.url, before.url) && page.next === undefined
  );
  const placed = placeOf(before, ref);
  // A press on one of the fields that took a stand-in is not what took the form on.
  if (
    at === -1 ||
    placed === undefined ||
    pages[at]?.fields.some((field) => field.ref === ref) === true
  ) {
    return;
  }
  updateRun(sessionId, (run) =>
    withPages(
      run,
      site,
      standInPagesOf(run, site).map((page, index) =>
        index === at ? Object.assign({}, page, { next: placed }) : page
      )
    )
  );
}

/** Mark this site's page at this address as swapped and read back. */
export function markSwapped(sessionId: string, site: string, url: string) {
  updateRun(sessionId, (run) =>
    withPages(
      run,
      site,
      standInPagesOf(run, site).map((page) =>
        samePage(page.url, url)
          ? Object.assign({}, page, { swapped: true })
          : page
      )
    )
  );
}

/**
 * Their details in place of the stand-ins on the one page of this site that took them, in code.
 * A form whose stand-ins went into more than one page is swapped by hand, with `fill`, page by page.
 */
export async function swapInCode(
  port: BrowserPort,
  ctl: Ctl,
  sessionId: string,
  site: string,
  their: readonly { readonly detail: PersonalKind; readonly text: string }[]
): Promise<SwapOutcome> {
  const pages = standInPagesOf(runOf(sessionId), site);
  const [page] = pages;
  if (pages.length !== 1 || page === undefined) {
    return { done: false, why: "stand-ins went into more than one page" };
  }
  const swapped = await swapStandInPage({
    port,
    ctl,
    sessionId,
    page,
    their,
    commits: (target) => pressCommitsByCode(target, target.name),
  });
  if (swapped.done) markSwapped(sessionId, site, page.url);
  return swapped;
}
