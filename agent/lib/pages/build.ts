/**
 * The page builder (wave 4, A; decisions HP1 to HP9). What a model asked for becomes a stored page:
 * each page a block names is read through the market's page-read chain, under the same gate as
 * `web_fetch`, and its own main picture is fetched and drawn again on our server, as wave 3d's
 * photo cards are (CT1). The facts beside a picture (price, store, rating, a clean link) are code's
 * reading of that page's markup, never the model's. A page the rules do not allow is not read at all,
 * and its block simply shows without a picture. A picture is never a link to someone else's
 * server, so opening the page tells no site about whoever reads it.
 */
import { photoFacts, shownLink } from "@core/cards/caption";
import type { ControlPlane } from "@core/control-plane/types";
import { sniffMedia } from "@core/media/sniff";
import type { PageInput, PagePicture, StoredPage } from "@core/pages/model";
import { pagesNamedIn } from "@core/pages/model";
import { assemblePage } from "@core/pages/assemble";
import type { SeenPage } from "@core/pages/assemble";
import type { Ctl } from "@core/ports/common";
import type { PreviewPicture } from "@core/turn/link-preview";
import { aiImageLine } from "@core/brand/mark";
import { asDataUri, fetchPicture } from "@agent/lib/cards/pictures";
import { logFailure } from "@agent/lib/messaging/trace";
import type { turnStack } from "@agent/lib/turn-stack";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/** Pages read for pictures on one page, and how many at once. */
export const pageLimits = {
  maxPagesRead: 12,
  readsAtOnce: 4,
  /** Smaller than this on its short side, a picture is an icon, not the thing. */
  minSidePx: 160,
  /** Pictures a page names, tried best first, before going on without one. */
  tries: 3,
} as const;

/**
 * Which pages may be read for a picture, and what a read leaves behind. In a turn these are the
 * gate `web_fetch` meets (`agent/tools/pages.ts`); for background research, the addresses its
 * workers read under their own gate (`agent/lib/pages/research.ts`).
 */
export interface ReadingRules {
  readonly mayRead: (url: string) => Promise<boolean>;
  readonly mayFollow: (from: string, to: string) => Promise<boolean> | boolean;
  readonly noteRead?:
    | ((url: string, title?: string) => Promise<void>)
    | undefined;
}

function hostName(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

async function pictureOf(
  stack: Stack,
  ctl: Ctl,
  images: readonly string[],
  from: string | undefined
): Promise<PagePicture | undefined> {
  /* oxlint-disable eslint/no-await-in-loop -- Best first, and the next only if this one fails. */
  for (const source of images.slice(0, pageLimits.tries)) {
    const image = await fetchPicture(stack, ctl, source, "page");
    if (image && Math.min(image.width, image.height) >= pageLimits.minSidePx) {
      return { uri: asDataUri(image), from };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return undefined;
}

/** One page a block named: read under the rules, its picture fetched, its facts read by code. */
export async function seePage(
  stack: Stack,
  ctl: Ctl,
  url: string,
  rules: ReadingRules
): Promise<SeenPage | "refused" | undefined> {
  if (!(await rules.mayRead(url))) return "refused";
  try {
    const page = await stack.pageRead.read(
      { url, mayFollow: rules.mayFollow },
      ctl
    );
    // What it says is in this session now, as any page read is.
    await rules.noteRead?.(url, page.title);
    const media = page.media;
    const site = hostName(page.url);
    const facts = media ? photoFacts(media) : undefined;
    const picture = media
      ? await pictureOf(stack, ctl, media.images, site)
      : undefined;
    return {
      picture,
      name: facts?.name,
      facts: {
        link: facts?.link ?? shownLink(page.url),
        store: facts?.store,
        price: facts?.price,
        rating: facts?.rating,
      },
    };
  } catch (cause) {
    logFailure("page picture", cause);
    return undefined;
  }
}

/**
 * The picture a page's link preview would show (decision DDD7): the first picture the page declares
 * for a shared link (its `og:image` and the like, ahead of its structured data's), fetched on our server and sampled, so its own
 * size and pixels say whether it is content or a mark; `none` where it declares none, and the
 * preview is words alone; `unread` where it could not be read or fetched. Only a page the rules
 * allow is read. Never throws.
 */
export async function previewPictureOf(
  stack: Stack,
  ctl: Ctl,
  url: string,
  rules: ReadingRules
): Promise<PreviewPicture> {
  try {
    if (!(await rules.mayRead(url))) return "unread";
    const page = await stack.pageRead.read(
      { url, mayFollow: rules.mayFollow },
      ctl
    );
    // The picture the preview itself shows: og:image first, as a preview takes it (CNX10).
    const [declared] =
      page.media?.previewImages ?? page.media?.declaredImages ?? [];
    if (declared === undefined) return "none";
    const image = await fetchPicture(stack, ctl, declared, "card");
    return image === undefined
      ? "unread"
      : { width: image.width, height: image.height, sample: image.sample };
  } catch (cause) {
    logFailure("preview picture", cause);
    return "unread";
  }
}

/** A generated picture for the top, where the market has pictures on, made small enough to keep. */
async function illustrationOf(
  stack: Stack,
  ctl: Ctl,
  plane: ControlPlane,
  prompt: string
): Promise<PagePicture | undefined> {
  if (!(await stack.available("image", ctl))) return undefined;
  try {
    const drawn = await stack.image.generate(
      { prompt, aspect: "landscape", quality: "draft" },
      ctl
    );
    const sniffed = sniffMedia(drawn.bytes);
    const image =
      sniffed.family === "image"
        ? await stack.media
            .normalizeImage(
              {
                bytes: drawn.bytes,
                format: sniffed.format,
                limits: {
                  maxPixels: 40_000_000,
                  maxBytes: 360 * 1024,
                  maxSidePx: 1400,
                  maxMs: 6000,
                },
              },
              ctl
            )
            .catch(() => undefined)
        : undefined;
    // The image port marks every picture as generated before it hands one over; the caption is
    // the visible half of that mark (DR6).
    return {
      uri: image
        ? asDataUri(image)
        : `data:image/png;base64,${Buffer.from(drawn.bytes).toString("base64")}`,
      generated: true,
      caption: aiImageLine(plane),
    };
  } catch (cause) {
    // A page without its picture is still the page.
    logFailure("page illustration", cause);
    return undefined;
  }
}

export interface BuiltPage {
  readonly page: StoredPage;
  /** Pages named for a picture, how many gave one, and which the gate would not read. */
  readonly named: number;
  readonly pictured: number;
  readonly notRead: readonly string[];
  readonly illustrated: boolean;
}

export async function buildPage(input: {
  readonly rules: ReadingRules;
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly plane: ControlPlane;
  readonly request: PageInput;
  readonly checkedAt: number;
  readonly until: number;
  readonly madeBy: string;
  /** The conversation's time zone, so the page's days read on their clock (OS-5). */
  readonly zone?: string | undefined;
}): Promise<BuiltPage> {
  const { rules, stack, ctl, plane, request } = input;
  const named = pagesNamedIn(request).slice(0, pageLimits.maxPagesRead);
  const seen = new Map<string, SeenPage>();
  const notRead: string[] = [];
  // A few at a time, so one slow site does not hold the others and no site gets a burst.
  for (let at = 0; at < named.length; at += pageLimits.readsAtOnce) {
    const batch = named.slice(at, at + pageLimits.readsAtOnce);
    /* oxlint-disable-next-line eslint/no-await-in-loop -- Batches, each one side by side. */
    const results = await Promise.all(
      batch.map((url) => seePage(stack, ctl, url, rules))
    );
    results.forEach((result, which) => {
      const url = batch[which] ?? "";
      if (result === "refused") notRead.push(url);
      else if (result) seen.set(url, result);
    });
  }
  const hero = request.illustration
    ? await illustrationOf(stack, ctl, plane, request.illustration)
    : undefined;
  const page = assemblePage(request, {
    checkedAt: input.checkedAt,
    until: input.until,
    madeBy: input.madeBy,
    hero,
    seen,
    zone: input.zone,
    leftOff: {
      email: plane.copy.hostedPages.leftOffEmail,
      number: plane.copy.hostedPages.leftOffNumber,
    },
  });
  return {
    page,
    named: named.length,
    pictured: [...seen.values()].filter((one) => one.picture).length,
    notRead,
    illustrated: hero !== undefined,
  };
}
