/**
 * The photo a product's, hotel's or place's page names for itself, from the page in front of the
 * browser (wave 3d, T). What the page is for is read by `readPageMedia` in the page and nothing the
 * model wrote; the picture is fetched on our server and drawn again, and the caption is ours, from
 * the page's own markup. It goes with the job's result, never straight from the browser.
 *
 * On a product's page a picture of that page goes too, once a job, as proof of what the browser
 * read there (decision SC8): masked by the browser as every capture is, with a fixed caption.
 */
import type { SessionContext } from "eve/context";
import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { priceShownIn } from "@core/cards/link-card";
import type { Ctl } from "@core/ports/common";
import { pageMediaOf } from "@core/ports/page-media";
import type { BrowserPort } from "@core/ports/browser";
import { db } from "@db";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import { deliverPicture } from "@agent/lib/cards/deliver";
import { cardPriceFor, photoOfPage } from "@agent/lib/cards/photo";
import { keepProof } from "@agent/lib/cards/album";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import type { turnStack } from "@agent/lib/turn-stack";
import { browserWork } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import {
  boundaryOn,
  screenedRead,
  screenHeld,
} from "@agent/lib/messaging/screen";
import { modelWords } from "@core/content-screen/outside";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/** One picture of a product's page a job, whichever product pages it shows. */
const proofId = "product-page-proof";

/** The caption, in our words: where the browser was, and nothing it cannot know. */
function productPageCaption(url: string) {
  const site = siteOf(hostOfAddress(url) ?? "") || "the store";
  return `The product page on ${site}, as my browser saw it.`;
}

/** Kept with the result, after the store's photo, once a job (SC8). Any failure is no picture. */
async function keepPageProof(
  context: Pick<SessionContext, "session"> & { readonly callId?: string },
  browser: {
    readonly port: BrowserPort;
    readonly stack: Stack;
    readonly ctl: Ctl;
  },
  sessionId: string,
  url: string,
  /** The site's own icon, as the page links it, for the frame. */
  icon?: string
) {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return undefined;
  try {
    const evidence = await evidenceOfTask(db, worker.taskId);
    if (evidence.some(({ id }) => id === proofId)) return undefined;
    const task = await readTask(db, worker.taskId);
    if (!task) return undefined;
    const bytes = await browser.port.capture(
      sessionId,
      { kind: "viewport" },
      browser.ctl
    );
    const caption = productPageCaption(url);
    // Framed, as every proof is, and sent with the job's others as one album (CD3).
    const kept = await keepProof(context, {
      bytes,
      site: siteOf(hostOfAddress(url) ?? "") || "the store",
      stage: "product",
      line: caption,
      icon,
    });
    if (!kept) return undefined;
    await recordEvidence(context, {
      kind: "page",
      source: "send_page_photo",
      id: proofId,
      url,
      text: `A picture of this product page goes to them with the result, captioned: ${caption}`,
    });
    return caption;
  } catch (cause) {
    logFailure("product page picture", cause);
    return undefined;
  }
}

/**
 * A price the worker read on this page, kept only where the page's own words show that figure, so
 * the photo and the card it will report say the same price and neither says one the page does not
 * (decision CD1; wave 7 leftover 9).
 */
function statedPriceOn(
  price: string | undefined,
  pageText: string | undefined
) {
  if (price === undefined || pageText === undefined) return undefined;
  const figure = /\d[\d,.]*/u.exec(price)?.[0];
  if (figure === undefined) return undefined;
  const decimal = /[.,](\d{1,2})$/u.exec(figure);
  const whole = (decimal ? figure.slice(0, decimal.index) : figure).replaceAll(
    /[.,]/gu,
    ""
  );
  const value = Number(`${whole}.${decimal?.[1] ?? "0"}`);
  return value > 0 && priceShownIn(value, pageText) ? price.trim() : undefined;
}

export default registeredTool("tool/send-page-photo", {
  inputSchema: z.object({
    session_id: z.string().min(1),
    price: z.string().trim().min(1).max(40).optional(),
  }),
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before a picture or a word of the page is taken (BW40).
      const browser = await standingBrowser(context, input.session_id);
      const { port, stack, ctl } = browser;
      const media = pageMediaOf(await port.readMedia(input.session_id, ctl));
      // The page's own words, so the card shows only a price the page shows (CD1). Read raw, not
      // through the page's view (SCV-PV8): code only matches a price against them, and none of
      // them goes on. The card's words are the markup's: they go to the person as v0.33.7 sent
      // them, before any screen reads them, and only the evidence's copy is read below (SCV-PV17,
      // open for step 5).
      const shown = browser.page.text;
      // The card's own price for this page, where the job kept one, else the one the worker read
      // here and will report, held to the page's words: never the markup's alone (leftover 9).
      const cardPrice =
        (await cardPriceFor(context, media.url).catch(() => undefined)) ??
        statedPriceOn(input.price, shown);
      // A page about no one thing gives its own picture, as `show_photo`'s does (PPR2, OPA2).
      const found = await photoOfPage(
        stack,
        ctl,
        media,
        shown,
        cardPrice,
        true
      );
      if (!found.found) {
        return {
          sent: false,
          note:
            found.why === "not_one_thing"
              ? "This page is not about one product, hotel or place with its own photo. Do not mention a photo."
              : "The page names no photo that could be fetched. Do not mention a photo.",
        };
      }
      const { photo } = found;
      const delivered = await deliverPicture(context, photo);
      // The page's own markup, through the screen before it is kept, so words it held back are
      // kept as held and back no claim (TF22).
      const words = photo.words ?? photo.caption;
      const screened = await screenedRead(context, words, "web_page");
      // As a model is handed it: notice first where held, the note first where unread. With the
      // boundary's browser step off, as v0.33.7 kept it: notice first where held, else as read
      // (SCV-PV14).
      const shownWords =
        (await boundaryOn(context, "browser")) || screenHeld(screened)
          ? modelWords(screened)
          : words;
      const evidenceId = await recordEvidence(context, {
        kind: "page",
        source: "send_page_photo",
        url: media.url,
        text: `A photo from this page goes to them, showing:\n${shownWords}`,
      });
      const proof =
        media.kind === "product" && delivered !== "not_sent"
          ? await keepPageProof(
              context,
              browser,
              input.session_id,
              media.url,
              media.icon
            )
          : undefined;
      return {
        sent: delivered !== "not_sent",
        shows: photo.facts,
        evidence_id: evidenceId,
        page_picture: proof === undefined ? undefined : "kept",
        note:
          delivered === "not_sent"
            ? "The photo could not be kept for them. Do not mention it."
            : "The photo goes to them with this under it. Do not repeat it in your result beyond what bears on the job.",
      };
    }),
});
