/**
 * Which one link in a reply may show its preview card, pure (decision WV5, CBK12). A preview makes
 * the channel's own servers fetch the address, with nobody clicking it, so an address a model wrote
 * could carry something out. Only an address our code saw listed (a search's listing on this turn,
 * or a page a job read), exactly as listed, qualifies: nothing of theirs can have been added to it
 * on the way. A tracking parameter the style guard takes off makes it shorter, never longer.
 *
 * At most one a reply, for its main topic (the founders, 2026-11-24: "only for the main topic,
 * because if there are too many links, what is the main topic"): the link of the pick or the lead
 * where the caller knows it (`main`), else the first that qualifies in the reply's first part that
 * holds a link at all. A reply whose first links are all a model's has none, whatever comes after.
 */

import { looksLikeAMark } from "../cards/palette";
import type { PixelSample } from "../cards/palette";

const addresses = () => /https?:\/\/[^\s<>"“”]+/gu;

/** What `dropCitations` in the style guard does to an address. */
function withoutTracking(address: string) {
  return address
    .replace(
      /(https?:\/\/[^\s?]+)\?utm_source=[\w.-]+(?:&(\S*))?/u,
      (_match, base: string, rest: string | undefined) =>
        rest ? `${base}?${rest}` : base
    )
    .replaceAll(/&utm_source=[\w.-]+/gu, "");
}

/** Trailing punctuation ends a sentence, not an address. */
function trimmed(address: string) {
  return address.replace(/[.,;:!?)\]]+$/u, "");
}

export function previewAddress(input: {
  /** The bubbles as they will go out. */
  readonly bubbles: readonly string[];
  /** What the model wrote, before the style guard, where an address is as the search listed it. */
  readonly written: string;
  /** Whether our code saw this exact address listed or read. */
  readonly listed: (address: string) => boolean;
  /** The main topic's own link, as it was listed: the pick's or the lead's source (CBK12). */
  readonly main?: string | undefined;
}): string | undefined {
  const shownIn = (bubble: string) =>
    [...bubble.matchAll(addresses())].map(([found]) => trimmed(found));
  const written = [...input.written.matchAll(addresses())].map(([found]) =>
    trimmed(found)
  );
  const qualifies = (address: string) => {
    const source = written.find(
      (found) => found === address || withoutTracking(found) === address
    );
    return source !== undefined && input.listed(source);
  };
  const shown = input.bubbles.flatMap(shownIn);
  const { main } = input;
  if (main !== undefined) {
    const mainShown = shown.find(
      (address) => address === main || address === withoutTracking(main)
    );
    if (mainShown !== undefined && qualifies(mainShown)) return mainShown;
  }
  const firstPart = input.bubbles
    .map(shownIn)
    .find((found) => found.length > 0);
  return firstPart?.find(qualifies);
}

/** A page of ours or its share copy: `/files/` and its token, nothing before or after it. */
const ownPagePath = /^\/files\/[A-Za-z0-9_-]{43,44}$/u;

/**
 * Our own link, minted by code, may show its preview (decision PR6, amending WV5): the chat's
 * servers fetch a page of ours and its card picture, which carry nothing a model wrote and nothing
 * of the person's beyond what the page already shows. Only an https address on this deployment's
 * own public origin, to a page by its token, with no query, fragment or credentials. Undefined for
 * anything else, so a caller can pass the result straight on.
 */
export function ownLinkPreview(
  address: string,
  origin: string | undefined
): string | undefined {
  if (origin === undefined) return undefined;
  try {
    const url = new URL(address);
    const own = new URL(origin);
    return url.protocol === "https:" &&
      url.origin === own.origin &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      ownPagePath.test(url.pathname)
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** What a page's own picture came to, as the preview card would show it (DDD7). */
export type PreviewPicture =
  | "none"
  | "unread"
  | {
      readonly width: number;
      readonly height: number;
      readonly sample?: PixelSample | undefined;
    };

/** Smaller than this on its short side, a picture is an icon, as a page's photo is held (HP). */
const iconSidePx = 160;

/**
 * Whether a research answer's one link preview adds something (decision DDD7, the founders' rule of
 * 2026-11-24: one preview for the main topic, none where it adds nothing): a page with no picture
 * of its own previews as words, small; a picture that is content does; an icon, a mark on a plain
 * ground (`looksLikeAMark`), or a picture our code could not read and measure does not. Read from
 * the picture's own size and pixels alone, never from the site's name. Pure.
 */
export function previewPictureAdds(picture: PreviewPicture) {
  if (picture === "none") return true;
  if (picture === "unread") return false;
  if (Math.min(picture.width, picture.height) < iconSidePx) return false;
  return picture.sample !== undefined && !looksLikeAMark(picture.sample);
}
