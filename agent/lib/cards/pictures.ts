/**
 * A picture a page named, fetched on our server and drawn again before anyone sees it (wave 3d,
 * T). The fetch goes through the market's page-read chain, which checks every address and every
 * redirect, paces each site and names itself honestly. The bytes are read for what they really
 * are, whatever the site said, and an SVG or anything unknown goes no further. What reaches a
 * phone is our own re-encoding, with nothing of the site's file left in it, and the site never
 * hears from the phone at all.
 */
import { cardLimits, fetchablePictureFormats } from "@core/cards/limits";
import { sniffMedia } from "@core/media/sniff";
import type { Ctl } from "@core/ports/common";
import type { MediaPort, NormalizedImage } from "@core/ports/media";
import type { PictureRequest } from "@core/ports/page-read";
import type { turnStack } from "@agent/lib/turn-stack";

/** What a picture's fetch needs of the stack: the page reader, and drawing the picture again. */
export interface PictureStack {
  readonly pageRead: Pick<
    Awaited<ReturnType<typeof turnStack>>["stack"]["pageRead"],
    "fetchPicture"
  >;
  readonly media: Pick<MediaPort, "normalizeImage">;
}

export type PictureUse = "photo" | "card" | "logo" | "thumb" | "page";

const limitsByUse = {
  photo: cardLimits.photo,
  // The store's photo on our link card (CD1), sized to fit the card's page.
  card: cardLimits.cardPhoto,
  logo: cardLimits.logo,
  // A product's own photo in a card's row: small, and the card crops it to fill its square.
  thumb: {
    maxFetchBytes: cardLimits.photo.maxFetchBytes,
    fetchMs: 3000,
    maxSidePx: 160,
    maxBytes: 64 * 1024,
    maxPixels: cardLimits.photo.maxPixels,
    normalizeMs: 3000,
  },
  // A picture on a hosted page (wave 4, A): sharp on a phone, light enough for eight on one page.
  page: {
    maxFetchBytes: cardLimits.photo.maxFetchBytes,
    fetchMs: 5000,
    maxSidePx: 960,
    maxBytes: 220 * 1024,
    maxPixels: cardLimits.photo.maxPixels,
    normalizeMs: 5000,
  },
} as const;

const fetchable: ReadonlySet<string> = new Set(fetchablePictureFormats);

/** A card takes its colours from these (CD2): the photo it shows, a row's thumbnail, a mark. */
const sampledUses: ReadonlySet<PictureUse> = new Set(["card", "thumb", "logo"]);

/** One picture, or undefined for any reason at all: a card or a photo goes on without it. */
export async function fetchPicture(
  stack: PictureStack,
  ctl: Ctl,
  url: string,
  use: PictureUse,
  /**
   * Asked before each redirect, as a page read on the same turn is (`mayFollowRedirect`, PIC13):
   * on a session that has read something, a picture's address that moves to another site nobody
   * here named is not followed. Unset, the site table alone decides each hop, as before.
   */
  mayFollow?: PictureRequest["mayFollow"],
  /** The page that names it, whose origin goes as the referrer (OPA5). */
  page?: string
): Promise<NormalizedImage | undefined> {
  const limits = limitsByUse[use];
  try {
    // A store that answers "too many requests" is left alone, never asked again after a pause:
    // the gate closes its site for every reader (decision SH2, which replaces SC9's one more try).
    const request: PictureRequest = {
      url,
      maxBytes: limits.maxFetchBytes,
      maxMs: limits.fetchMs,
      page,
    };
    const fetched = await stack.pageRead.fetchPicture(
      mayFollow === undefined ? request : { ...request, mayFollow },
      ctl
    );
    const sniffed = sniffMedia(fetched.bytes);
    if (sniffed.family !== "image" || !fetchable.has(sniffed.format)) {
      return undefined;
    }
    return await stack.media.normalizeImage(
      {
        bytes: fetched.bytes,
        format: sniffed.format,
        limits: {
          maxPixels: limits.maxPixels,
          maxBytes: limits.maxBytes,
          maxSidePx: limits.maxSidePx,
          maxMs: limits.normalizeMs,
        },
        sample: sampledUses.has(use) ? cardLimits.sampleSidePx : undefined,
      },
      ctl
    );
  } catch {
    return undefined;
  }
}

/** A picture we drew, as the only kind of address a card may hold. */
export function asDataUri(image: NormalizedImage) {
  return `data:${image.mediaType};base64,${Buffer.from(image.bytes).toString("base64")}`;
}
