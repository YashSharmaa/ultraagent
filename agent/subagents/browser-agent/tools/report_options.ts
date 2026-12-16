import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import type { SessionContext } from "eve/context";
import { linkRefsOf, rowLinkOf } from "@core/browser/read-options";
import type { CheckedOptions } from "@core/browser/read-options";
import { optionsText } from "@core/commerce/options";
import { pageMediaOf } from "@core/ports/page-media";
import { deliverPicture, inPlan } from "@agent/lib/cards/deliver";
import { drawOffersCard } from "@agent/lib/cards/options";
import {
  droppedNote,
  keepReadOptions,
  reportOptionsInput,
  viewOfKept,
} from "@agent/lib/cards/report";
import type { MissedOption } from "@agent/lib/cards/report";
import { logFailure } from "@agent/lib/messaging/trace";
import { workerBrowser } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { toolWords } from "@agent/lib/registry/define";

const reportOptionsWords = toolWords("tool/report-options");

const inputSchema = reportOptionsInput.extend({
  session_id: z
    .string()
    .min(1)
    .optional()
    .describe(reportOptionsWords.parameter("session_id")),
});

/** How long the page gets to show the options' own links, all of them together (BR7). */
const rowLinksMs = 4000;
/** Links a name can match on a listing, read for the one with the option's price beside it. */
const mostLinksAnOption = 4;

/**
 * Each option's own link, read by code off the listing still in front of the browser (decision
 * BR7): only for options that would all carry that one page's address, which opens none of them
 * (VS2; valisetta's search overlay gave every row its front page). Each name is found among the
 * page's links (`find_text`, which presses nothing), and the link that opens another page on the
 * same site, named exactly the option's name with its price beside it, is the option's (CBK23).
 * None found, it keeps the page's. Never an address the model wrote.
 */
async function rowLinksOn(
  context: Pick<SessionContext, "session"> & {
    readonly abortSignal?: AbortSignal;
  },
  sessionId: string,
  input: z.infer<typeof inputSchema>,
  shownUrl: string | undefined,
  offers: CheckedOptions["offers"]
) {
  const links = new Map<string, string>();
  const onPage = offers.filter(
    (offer) => offer.link !== undefined && offer.link === shownUrl
  );
  if (onPage.length < 2) return links;
  // Where the browser stands, checked before the page is searched (BW40).
  const { port, ctl } = await standingBrowser(context, sessionId);
  const until = Date.now() + rowLinksMs;
  /* oxlint-disable eslint/no-await-in-loop -- One name at a time, on the page as it stands. */
  for (const offer of onPage) {
    if (Date.now() > until) break;
    const option =
      input.options[Number(offer.id.slice(offer.id.lastIndexOf(":") + 1)) - 1];
    if (option === undefined || offer.link === undefined) continue;
    const found = await port
      .act(sessionId, { type: "find_text", text: option.title }, ctl)
      .catch(() => undefined);
    const refs = linkRefsOf(found?.found ?? []).slice(0, mostLinksAnOption);
    const targets = (
      await Promise.all(
        refs.map((ref) =>
          port.target(sessionId, { ref }, ctl).catch(() => null)
        )
      )
    ).filter((target) => target !== null);
    const link = rowLinkOf({
      pageUrl: offer.link,
      title: option.title,
      priceShown: option.price_shown,
      targets,
    });
    if (link !== undefined) links.set(offer.id, link);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return links;
}

/** The refs of every element among `find_text`'s matches, link or not, in the page's order. */
function matchRefsOf(lines: readonly string[]) {
  return lines.flatMap((line) => {
    const found = /^\[((?:f\d{1,3}:)?e\d{1,6})\]</u.exec(line);
    return found?.[1] === undefined ? [] : [found[1]];
  });
}

/** Text compared as the card's check compares it: case and runs of space set aside. */
const plainly = (text: string) =>
  text.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();

/**
 * Each dropped option's own row, read by code off the page still in front of the browser
 * (BA-CARD-RECHECK): only for an option whose reading was of the address the browser shows now.
 * Its name is found on the live page with `find_text`, which presses nothing and offers nothing a
 * person cannot see (BB3), and its row is the box around the match (`nearText`, at most 300
 * characters), the one that also shows the option's price first. Within BR7's 4 seconds, at most
 * the six a card holds. Never an address or a word a model wrote: the check that follows decides.
 */
async function rowsOnLivePage(
  context: Pick<SessionContext, "session"> & {
    readonly abortSignal?: AbortSignal;
  },
  sessionId: string,
  shownUrl: string | undefined,
  missed: readonly MissedOption[]
) {
  const rows = new Map<number, string>();
  const here = missed.filter((option) => option.url === shownUrl);
  if (here.length === 0) return rows;
  // Where the browser stands, checked before the page is searched (BW40).
  const { port, ctl } = await standingBrowser(context, sessionId);
  const until = Date.now() + rowLinksMs;
  /* oxlint-disable eslint/no-await-in-loop -- One name at a time, on the page as it stands. */
  for (const option of here) {
    if (Date.now() > until) break;
    const found = await port
      .act(sessionId, { type: "find_text", text: option.title }, ctl)
      .catch(() => undefined);
    const refs = matchRefsOf(found?.found ?? []).slice(0, mostLinksAnOption);
    const boxes = (
      await Promise.all(
        refs.map((ref) =>
          port.target(sessionId, { ref }, ctl).catch(() => null)
        )
      )
    ).flatMap((target) =>
      target?.nearText === undefined ? [] : [target.nearText]
    );
    const named = boxes.filter((box) =>
      plainly(box).includes(plainly(option.title))
    );
    const row =
      named.find((box) => plainly(box).includes(plainly(option.priceShown))) ??
      named[0];
    if (row !== undefined) rows.set(option.number, row);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return rows;
}

/**
 * Wave 3d V (decision RV3): the options a results page shows, read into the shape every booking
 * search hands back, so they go to the person as the same numbered card, with the job's answer.
 * Code keeps only what the job's own readings show, and the card is drawn and kept by code, never
 * by the model.
 * Products too (decision SC1), each with its store's mark; a row's own photo only from the one
 * page it alone was read on, where that page's data names it exactly (CBK23), or its own row link
 * to a page about that one thing (CBK20).
 */
export default registeredTool("tool/report-options", {
  inputSchema,
  execute: async (input, context) => {
    const media = async () => {
      if (input.session_id === undefined) return undefined;
      // Where the browser stands, checked before the page's pictures are read (BW40).
      const { port, ctl } = await standingBrowser(context, input.session_id);
      return pageMediaOf(await port.readMedia(input.session_id, ctl));
    };
    // The page in front of the browser, read once: its small named pictures for the card's logos,
    // and for a product read on its own page, that page's photo and the store's mark (SC2).
    const shown = media().catch(() => undefined);
    const reading = await keepReadOptions(
      context,
      input,
      async (url) => {
        const page = await shown;
        return page?.url === url ? page : undefined;
      },
      // A listing's options each get their own link from it, not the listing's address (BR7).
      input.session_id === undefined
        ? undefined
        : async (offers) =>
            rowLinksOn(
              context,
              input.session_id ?? "",
              input,
              (await shown)?.url,
              offers
            ),
      // A row past the reading's window is checked against the live page (BA-CARD-RECHECK).
      input.session_id === undefined
        ? undefined
        : async (missed) =>
            rowsOnLivePage(
              context,
              input.session_id ?? "",
              (await shown)?.url,
              missed
            )
    );
    if (reading.outcome === "not_a_job") {
      return { kept: 0, note: "Options are kept only on a background job." };
    }
    const { kept, evidenceId } = reading;
    const view = viewOfKept(kept, reading.theirWords);
    // Two or more go as a card, drawn by code from what was kept, in the background, its kept
    // file naming the record it was drawn from (OFC1). It is never sent as it is drawn, on any path
    // (PCM25): for a lone job that was a message between the "On it" line and the result, against
    // the one-reply rule. It is kept for the result's carrier, as a plan's part has always kept it
    // (SXS2-P3b-1: the acceptance run's 19 sent its stays card at a minute and its flights card three
    // minutes on), and goes with the answer as the card the offer numbers. Outside a plan only
    // beside the record it was drawn from: where that was refused (a left-out site, a fenced try)
    // none is drawn or kept, as the worker's own card is not (OFC3, OFC9).
    if (view.offers.length >= 2) {
      try {
        if (evidenceId !== undefined || (await inPlan(context.session.auth))) {
          const { stack, ctl } = await workerBrowser(context);
          // Wave 3d T: our own Chromium draws it, each logo the results page drew beside its name,
          // fetched on our server, and the numbered list as its caption (`agent/lib/cards`).
          const logos = (await shown)?.logos ?? [];
          const image = await drawOffersCard(stack, ctl, view, logos);
          const caption = image.caption === "" ? kept.heading : image.caption;
          await deliverPicture(context, {
            ...image,
            caption,
            drawnFrom: evidenceId,
          });
        }
      } catch (cause) {
        logFailure("browser options card", cause);
      }
    }
    return {
      kept: kept.offers.length,
      evidence_id: evidenceId,
      options: view.offers.length > 0 ? optionsText(view) : undefined,
      dropped: reading.dropped,
      note: droppedNote(reading),
    };
  },
});
