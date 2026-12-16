/**
 * The store's own photo of a product, or a hotel's or a place's, from a page that was read (wave
 * 3d, T), now drawn as our own link card (the cards round, CD1): the photo on a plate, a band in a
 * pastel taken from the photo on our server (CD2), the name, the site with its own icon, and
 * chips for the price, the rating and the delivery as the page states them. The link goes beside
 * it as a button or a bare link (CD5), never as an address in its words.
 *
 * The page's main picture, best first, is fetched and drawn again on our server; a picture too
 * small to be the thing itself is passed over. Where no browser of ours can draw the card, the
 * photo goes as it is, with its words under it, as before.
 */
import type { SessionContext } from "eve/context";
import controlPlane from "@config/control-plane";
import { visualMark } from "@core/brand/mark";
import {
  ownPicturesOf,
  photoCaption,
  photoFacts,
  worthAPhoto,
} from "@core/cards/caption";
import type { PhotoFacts } from "@core/cards/caption";
import { cardLimits } from "@core/cards/limits";
import {
  linkCardHtml,
  linkCardOf,
  linkCardWidthPx,
  linkCardWords,
  openLabel,
} from "@core/cards/link-card";
import type { LinkCard } from "@core/cards/link-card";
import { toneOfPhoto } from "@core/cards/palette";
import type { FileLink } from "@core/ports/channel";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { NormalizedImage } from "@core/ports/media";
import type { PageMedia } from "@core/ports/page-media";
import { mayFollowRedirect, notePageRead } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { foundInRecord } from "@core/orchestration/hand-back";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { turnStack } from "@agent/lib/turn-stack";
import { deliverPicture, wordsOf } from "./deliver";
import type { CardPicture } from "./deliver";
import { readPageForPicture } from "./page-for-picture";
import { asDataUri, fetchPicture } from "./pictures";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/** Smaller than this on its short side, a picture is a thumbnail or an icon, not the photo. */
const minPhotoSidePx = 200;
const cardRenderMs = 6000;

export interface PagePhoto extends CardPicture {
  readonly facts: PhotoFacts;
}

/** Why there is no photo, in a few words the model can act on. */
export type NoPhoto = "not_one_thing" | "no_picture";

/** "Open on decathlon.in" and the page, where it can be opened at all. */
function linksOf(card: LinkCard | undefined): readonly FileLink[] {
  return card?.link === undefined
    ? []
    : [{ label: openLabel(card.domain), url: card.link }];
}

/** The photo's words, as before, less the address: that goes beside it now (CD5). */
function captionWithoutLink(facts: PhotoFacts) {
  return photoCaption({ ...facts, link: undefined });
}

/**
 * The card drawn by our own Chromium, or undefined where it cannot be: no browser of ours here,
 * or nothing on the page to name. The site's own icon is fetched beside the photo, as a mark.
 */
async function drawLinkCard(
  stack: Stack,
  ctl: Ctl,
  card: LinkCard,
  image: NormalizedImage,
  icon: Promise<NormalizedImage | undefined>
) {
  try {
    const favicon = await icon;
    const html = linkCardHtml(
      card,
      {
        photo: asDataUri(image),
        photoWidth: image.width,
        photoHeight: image.height,
        favicon: favicon === undefined ? undefined : asDataUri(favicon),
        tone: toneOfPhoto(image.sample),
      },
      visualMark(controlPlane)
    );
    if (html === undefined) return undefined;
    return await stack.browser.renderCard(
      {
        html,
        width: linkCardWidthPx,
        maxHeight: cardLimits.card.maxHeightPx,
        scale: cardLimits.card.scale,
        maxMs: cardRenderMs,
      },
      ctl
    );
  } catch (cause) {
    logFailure("link card", cause);
    return undefined;
  }
}

/**
 * A page's own picture, where it is about no one thing (decision PPR2): the first picture its tags
 * declare that comes in at a photo's size, sent as it is with the page's own name and site under it
 * and the page beside it as a button, so they see where it came from. Undefined where none does.
 */
async function ownPictureOfPage(
  stack: Stack,
  ctl: Ctl,
  media: PageMedia,
  mayFollow: Parameters<typeof fetchPicture>[4],
  pictures: readonly string[] = ownPicturesOf(media)
): Promise<PagePhoto | undefined> {
  /* oxlint-disable eslint/no-await-in-loop -- Best first, and the next only if this one fails. */
  for (const url of pictures.slice(0, cardLimits.photo.tries)) {
    const image = await fetchPicture(
      stack,
      ctl,
      url,
      "card",
      mayFollow,
      media.url
    );
    if (image && Math.min(image.width, image.height) >= minPhotoSidePx) {
      const facts = photoFacts(media);
      const domain = new URL(media.url).hostname.replace(/^www\./u, "");
      return {
        kind: "photo",
        bytes: image.bytes,
        mediaType: image.mediaType,
        caption: captionWithoutLink(facts),
        words: photoCaption(facts),
        links: [{ label: openLabel(domain), url: media.url }],
        facts,
      };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return undefined;
}

/**
 * The lead picture in the body of a page about no one thing, a gallery or a page that declares none
 * (decision OPA6): the largest of a photo's size and shape its markup holds, outside what it
 * declares, fetched by our code from the address the page itself holds, never a model's. It can be
 * an advert's or another story's (CBK28), so only `of`'s route takes it, and sends it only on a sure
 * yes from the look that it shows what they asked to see. Undefined where there is none.
 */
export function leadBodyPictureOfPage(
  stack: Stack,
  ctl: Ctl,
  media: PageMedia | undefined,
  mayFollow?: Parameters<typeof fetchPicture>[4]
): Promise<PagePhoto | undefined> {
  if (media?.kind !== "page") return Promise.resolve(undefined);
  const declared = new Set(media.declaredImages ?? []);
  const body = media.images.filter((url) => !declared.has(url));
  return body.length === 0
    ? Promise.resolve(undefined)
    : ownPictureOfPage(stack, ctl, media, mayFollow, body);
}

export async function photoOfPage(
  stack: Stack,
  ctl: Ctl,
  media: PageMedia | undefined,
  /** The page's visible text, for a rating or a delivery line its markup does not give. */
  pageText?: string,
  /** The card's price for this same page, which the photo says too (GAP-32, FI14). */
  cardPrice?: string,
  /**
   * Whether a page about no one thing may give its own declared picture (PPR2): `show_photo` and
   * `send_page_photo`, on a turn or in a job (OPA2). A shopping job's own photo of its pick
   * (`finish_task`, SC10) leaves it unset: that photo is a product's, hotel's or place's.
   */
  ownPicture = false,
  /**
   * Asked before each redirect of every picture fetched for it, as the page's own read was
   * (`mayFollowRedirect`, PIC13). Unset, the site table alone decides each hop.
   */
  mayFollow?: Parameters<typeof fetchPicture>[4]
): Promise<
  | { readonly found: true; readonly photo: PagePhoto }
  | { readonly found: false; readonly why: NoPhoto }
> {
  // A page about no one thing, asked for its picture: its own declared one, or none (PPR2).
  const aboutNoOneThing = media?.kind === "page";
  if (ownPicture && media !== undefined && ownPicturesOf(media).length > 0) {
    const own = await ownPictureOfPage(stack, ctl, media, mayFollow);
    return own === undefined
      ? { found: false, why: "no_picture" }
      : { found: true, photo: own };
  }
  if (!worthAPhoto(media)) {
    return {
      found: false,
      why: ownPicture && aboutNoOneThing ? "no_picture" : "not_one_thing",
    };
  }
  const card = linkCardOf(media, { pageText, cardPrice });
  // The site's own mark is fetched once, beside the photo, and only used if the card is drawn.
  const icon =
    media.icon === undefined
      ? Promise.resolve(undefined)
      : fetchPicture(stack, ctl, media.icon, "logo", mayFollow);
  /* oxlint-disable eslint/no-await-in-loop -- Best first, and the next only if this one fails. */
  for (const url of media.images.slice(0, cardLimits.photo.tries)) {
    const image = await fetchPicture(
      stack,
      ctl,
      url,
      "card",
      mayFollow,
      media.url
    );
    if (image && Math.min(image.width, image.height) >= minPhotoSidePx) {
      // A price the page's own words do not show stays off the photo too (CD1), and the card's
      // own price, where there is a card, is the one it says (GAP-32, FI14).
      const read = photoFacts(media);
      const facts =
        cardPrice !== undefined
          ? { ...read, price: cardPrice }
          : card === undefined ||
              card.chips.some(({ kind }) => kind === "price")
            ? read
            : { ...read, price: undefined };
      const links = linksOf(card);
      const drawn =
        card === undefined
          ? undefined
          : await drawLinkCard(stack, ctl, card, image, icon);
      if (drawn !== undefined && card !== undefined) {
        return {
          found: true,
          photo: {
            kind: "card",
            bytes: drawn.bytes,
            mediaType: drawn.mediaType,
            // The card says it all: nothing under it but the button or the bare link.
            caption: "",
            words: linkCardWords(card),
            links,
            facts,
          },
        };
      }
      return {
        found: true,
        photo: {
          kind: "photo",
          bytes: image.bytes,
          mediaType: image.mediaType,
          caption: captionWithoutLink(facts),
          words: photoCaption(facts),
          links,
          facts,
        },
      };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { found: false, why: "no_picture" };
}

type Context = Pick<SessionContext, "session"> & {
  readonly callId?: string | undefined;
  readonly abortSignal?: AbortSignal | undefined;
};

type PhotoShown =
  | {
      readonly outcome: "kept";
      readonly evidenceId: string | undefined;
      readonly facts: PhotoFacts;
    }
  | { readonly outcome: "sent"; readonly facts: PhotoFacts }
  | { readonly outcome: "none"; readonly why: NoPhoto }
  | { readonly outcome: "not_sent" | "unavailable" | "unreadable" };

/**
 * Read a page through the market's page-read chain and send its own photo, or keep it for a
 * worker's result with what it shows written down for the judge. `show_photo` does this, and so
 * does a shopping worker's `finish_task` for its top pick when it handed back a card and no photo
 * (decision SC10). The address is one the caller has already cleared.
 */
/** A page's host and path, in lower case, whatever its tracking or its slash. */
function pageKey(url: string) {
  try {
    const parsed = new URL(url);
    return `${parsed.host.replace(/^www\./u, "")}${parsed.pathname.replace(/\/$/u, "")}`.toLowerCase();
  } catch {
    return url;
  }
}

function samePage(a: string, b: string) {
  return pageKey(a) === pageKey(b);
}

/**
 * The price the job's card of picks shows for this page, where a worker kept one (GAP-32, FI14):
 * "₹16,990 on the photo against ₹17,990 on the card" was the founders' run, since each read its
 * own. The card's price is the one checked against the page's words, so it is the one said.
 */
/** The price the job's own card gives this same page, where it has one (GAP-32, FI14). */
export async function cardPriceFor(context: Context, url: string) {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return undefined;
  const evidence = await evidenceOfTask(db, worker.taskId).catch(() => []);
  const offer = foundInRecord(evidence).options?.offers.find(
    (pick) => pick.link !== undefined && samePage(pick.link, url)
  );
  return offer?.price === undefined ? undefined : priceText(offer.price);
}

export async function keepPhotoOfPage(
  context: Context,
  url: string,
  /** Whether a page about no one thing may give its own declared picture (PPR2). */
  ownPicture = false
): Promise<PhotoShown> {
  const { auth } = context.session;
  try {
    const { stack, ctl } = await turnStack(context);
    // The plain reader first, and a browser of ours where it was turned away (OPA5).
    const page = await readPageForPicture(context, stack, ctl, url);
    const found = await photoOfPage(
      stack,
      ctl(context.abortSignal),
      page.media,
      page.text,
      await cardPriceFor(context, page.url),
      ownPicture,
      (from, to) => mayFollowRedirect(auth, from, to)
    );
    if (!found.found) {
      await notePageRead(auth, url, page.title);
      return { outcome: "none", why: found.why };
    }
    const { photo } = found;
    // What it says is in this session now, as a page read is.
    await notePageRead(auth, url, wordsOf(photo));
    const delivered = await deliverPicture(context, photo);
    if (delivered === "kept") {
      const evidenceId = await recordEvidence(context, {
        kind: "page",
        // A page's own picture is not a pick's photo, which a shopping hand-back counts (SC10, OPA2).
        source: page.media?.kind === "page" ? "page_picture" : "show_photo",
        url: page.url,
        text: `A photo from this page goes to them with the result, showing:\n${wordsOf(photo)}`,
      });
      return { outcome: "kept", evidenceId, facts: photo.facts };
    }
    return delivered === "sent"
      ? { outcome: "sent", facts: photo.facts }
      : { outcome: "not_sent" };
  } catch (cause) {
    return {
      outcome: cause instanceof EmptyChainError ? "unavailable" : "unreadable",
    };
  }
}
