/**
 * Photos of what someone is choosing (wave 3d, T): the store's own photo of a product, or a
 * hotel's or a place's, with its name, price, store and link underneath.
 * The page is read through the market's page-read chain under the same gate as `web_fetch`, the
 * picture is the one the page's own markup names, fetched and drawn again on our server so their
 * phone never asks the site for anything, and the caption is made by code from the page itself.
 *
 * A coordinator's photo goes to them now. A worker's goes with its result.
 *
 * A research, shopping or browser worker also hands back the options it read across stores or
 * sites, as one card of them (decisions SC1, CBK1): `report_options`, kept only as far as its own
 * readings show them, each with its store's or site's mark, and its own photo only from its own
 * row link or the one page it alone was read on, about that one thing by its exact name (CBK20,
 * CBK23), drawn by our own Chromium. Kept as a made file, the card goes first with the result, then the photos, then
 * the words (SC4); where one reply holds, the card carries the words as its caption (CBK3).
 */
import { defineDynamic } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { optionsText } from "@core/commerce/options";
import { deliverPicture } from "@agent/lib/cards/deliver";
import { drawOffersCard } from "@agent/lib/cards/options";
import { keepPhotoOfPage } from "@agent/lib/cards/photo";
import { sendPhotoOf } from "@agent/lib/cards/subject-photo";
import {
  droppedNote,
  keepReadOptions,
  reportOptionsInput,
  viewOfKept,
} from "@agent/lib/cards/report";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  fetchGate,
  fetchPrompt,
  mayFollowRedirect,
  vouchForAddress,
} from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { workerReadTarget } from "@agent/lib/orchestration/worker";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool } from "@agent/lib/registry/define";

interface PhotoInput {
  readonly url?: string | undefined;
  readonly ref?: string | undefined;
  readonly of?: string | undefined;
}

/**
 * As `web_fetch`'s: an address meets the gate on what was read, and a worker's ref its read set. A
 * picture asked for by what it shows (`of`, PIC2) names no address: its search's pages each meet
 * the same gate in `sendPhotoOf`, before any is read.
 */
const photoGate: ApprovalPolicy<PhotoInput> = (context) => {
  const { toolInput } = context;
  if (toolInput?.ref !== undefined || toolInput?.url === undefined) {
    return "not-applicable";
  }
  return fetchGate({ ...context, toolInput: { url: toolInput.url } });
};

const noPhotoNotes = {
  not_one_thing:
    "That page is not about one product, hotel or place with its own photo, so nothing was sent. Do not mention a photo.",
  no_picture:
    "The page names no photo that could be fetched, so nothing was sent. If they asked for its picture, say in one short line that the page has none we could send; otherwise do not mention a photo.",
} as const;

/**
 * On a turn, a page that gave no photo is one page of several `of` reads (OPA4): the model hears
 * that path, never that a photo could not be had while it is still there.
 */
const tryOfNote =
  "Nothing was sent from that page. If they want to see what it shows, call show_photo with of, what it shows in their words or your last reply's: it looks across several pages. Otherwise do not mention a photo.";

/** What the model hears where a picture of something did not go (PIC2, PIC5): never plumbing. */
const subjectNotes = {
  unnamed:
    "Nothing was sent, and nothing failed: of named nothing they or your replies said in this chat lately. If they or you named it, call show_photo once more with of in those words. If not, ask them in one plain line what they would like to see. Never say a photo failed or did not come through.",
  no_search:
    "Nothing was sent: this turn's searches are used up. Say in one short line that you could not get a photo of it just now.",
  unscreened:
    "No photo could be found just now. Say so in one short line, with nothing about how.",
  none_found:
    "No page found had a photo of it. If of named more than one thing, call show_photo once more with one of them. Otherwise say so in one short line, with nothing about how, and do not offer a link instead.",
  not_sent: "The photo could not be sent here. Say so in one short line.",
  unavailable:
    "Finding photos is not available where this person is. Say so in one short line.",
} as const;

export const showPhoto = registeredTool("tool/show-photo", {
  inputSchema: z
    .object({
      url: z.url().max(2000).optional(),
      ref: z
        .string()
        .trim()
        .regex(/^r[0-9a-z]{7}$/iu)
        .optional(),
      of: z.string().trim().min(1).max(120).optional(),
    })
    .refine(
      (input) =>
        input.url !== undefined ||
        input.ref !== undefined ||
        input.of !== undefined,
      {
        message:
          "Give what the photo shows in of, the page's address, or the ref a result gave you.",
      }
    ),
  approval: {
    request: photoGate,
    prompt: ({ input, callId }) =>
      fetchPrompt({ input: { url: input.url ?? "" }, callId }),
  },
  async execute({ url: asked, ref, of }, context) {
    const { auth } = context.session;
    // A picture of something by what it shows (PIC2), on a turn: no page was named.
    if (of !== undefined && asked === undefined && ref === undefined) {
      if (taskWorkerIdentity(auth) !== undefined) {
        return {
          sent: false,
          note: "A worker shows a photo only from a page its own search listed or that it read. Use the page's ref.",
        };
      }
      const found = await sendPhotoOf(context, of);
      return found.outcome === "sent"
        ? {
            sent: true,
            shows: { title: found.title, site: found.site },
            note: "They can see the photo, with its title and site under it, which say where it is from. Do not repeat them, give a link or say what you could not check about it. Add a line only if it helps.",
          }
        : { sent: false, note: subjectNotes[found.outcome] };
    }
    const target = await workerReadTarget(auth, { ref, url: asked });
    if (target && !target.go) {
      return {
        sent: false,
        note: "A worker shows a photo only from a page its own search listed or that it read. Use the page's ref.",
      };
    }
    if (!target && ref !== undefined) {
      return {
        sent: false,
        note: "A ref works only in a background job. Give the page's full address.",
      };
    }
    const url = target?.go ? target.url : (asked ?? "");
    if (context.approval) await vouchForAddress(auth, url);
    // A page about no one thing gives its own picture (an article's, PPR2), in a job too (OPA2):
    // kept apart from a pick's photo, which its hand-back counts (SC10).
    const shown = await keepPhotoOfPage(context, url, true);
    const onTurn = taskWorkerIdentity(auth) === undefined;
    switch (shown.outcome) {
      case "kept":
        return {
          kept: true,
          evidence_id: shown.evidenceId,
          shows: shown.facts,
          note: "The photo goes to them with your result, with this under it. Do not repeat the name, price, store or link in your claims beyond what bears on the job.",
        };
      case "sent":
        return {
          sent: true,
          shows: shown.facts,
          note: "They can see the photo with this under it. Do not repeat the name, price, store or link. Add only what helps them decide, in a line or two.",
        };
      case "none":
        return {
          sent: false,
          note: onTurn ? tryOfNote : noPhotoNotes[shown.why],
        };
      case "not_sent":
        return {
          sent: false,
          note: "The photo could not be sent here. Do not mention it.",
        };
      case "unavailable":
        return {
          sent: false,
          note: "Reading pages is not available where this person is. Do not mention a photo.",
        };
      case "unreadable":
        break;
    }
    return {
      sent: false,
      note: onTurn
        ? tryOfNote
        : "That page could not be read just now, so no photo went. Do not mention it.",
    };
  },
});

/**
 * The options a worker read across stores or sites, as one numbered card (decision SC1). No browser
 * is needed: the pages are the ones its `web_fetch` read, and each row has its store's mark, re-read
 * through the cache and fetched on our server when the card is drawn. A page one option alone was
 * read on gives its row that page's photo only where the page's data names that one thing by the
 * option's exact name (CBK23); `show_photo` still sends a pick's own.
 */
export const reportOptions = registeredTool("tool/report-options.task", {
  inputSchema: reportOptionsInput,
  async execute(input, context) {
    const { auth } = context.session;
    const { stack, ctl } = await turnStack(context);
    const reading = await keepReadOptions(context, input, async (url) => {
      const page = await stack.pageRead.read(
        { url, mayFollow: (from, to) => mayFollowRedirect(auth, from, to) },
        ctl(context.abortSignal)
      );
      return page.media;
    });
    if (reading.outcome === "not_a_job") {
      return { kept: 0, note: "Options are kept only on a background job." };
    }
    const { kept, evidenceId } = reading;
    const view = viewOfKept(kept, reading.theirWords);
    let card: "kept" | "not_drawn" = "not_drawn";
    // A card is kept only beside the record it was drawn from, which its file names, so the offer
    // that goes with it numbers the same set (OFC1). No record written, no card (OFC3).
    if (view.offers.length >= 2 && evidenceId !== undefined) {
      try {
        const image = await drawOffersCard(
          stack,
          ctl(context.abortSignal),
          view
        );
        const delivered = await deliverPicture(context, {
          ...image,
          caption: image.caption === "" ? kept.heading : image.caption,
          drawnFrom: evidenceId,
        });
        if (delivered !== "not_sent") card = "kept";
      } catch (cause) {
        logFailure("options card", cause);
      }
    }
    return {
      kept: kept.offers.length,
      evidence_id: evidenceId,
      card,
      options: view.offers.length > 0 ? optionsText(view) : undefined,
      dropped: reading.dropped,
      note:
        droppedNote(reading) ??
        (card === "kept"
          ? "The card goes to them first with your result, with the numbered list under it. Cite this evidence_id for the options, and say why each pick in a claim of its own, without repeating every price."
          : undefined),
    };
  },
});

export default defineDynamic((context) => {
  if (taskWorkerIdentity(context.session.auth))
    return { show_photo: showPhoto, report_options: reportOptions };
  return turnAttributes(context.session.auth)
    ? resolveModeTools(context, { interactive: { show_photo: showPhoto } })
    : null;
});
