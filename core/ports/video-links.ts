/**
 * A video someone shares as a link (GAP-80, S-31, decision AC4): what its own page says about it,
 * what was said in it where the page hands that over, and the film itself where the page declares a
 * file of it a reader may fetch. Each site is an adapter, because each page's shape is that site's
 * wire format and its host may be named only there.
 *
 * Nothing here works round a site: no token a site's own player makes, no other app's name, no
 * stream deciphered. A page that will not show a reader something says so, and the person hears it.
 */
import { PortError } from "./common";
import type { Ctl } from "./common";

export interface VideoLinkRequest {
  /** https only, as the person sent it. */
  readonly url: string;
  /** The film itself is fetched only up to this many bytes, and not at all at 0. */
  readonly maxVideoBytes: number;
  /** What was said in it is cut here, and the result says so. */
  readonly maxTranscriptChars: number;
}

/** A moment in the video and what is at it: a chapter's name, or a line that was said. */
export interface TimedLine {
  readonly atSeconds: number;
  readonly text: string;
}

export interface VideoLinkRead {
  /** The site's own name for itself, as a person would say it. */
  readonly site: string;
  /** The video's own address on that site. */
  readonly url: string;
  readonly title?: string | undefined;
  /** Who posted it, as the page names them. */
  readonly channel?: string | undefined;
  readonly durationSeconds?: number | undefined;
  /** The page's own description of it, cut to fit. */
  readonly description?: string | undefined;
  /** Chapters the page or its description names, in order. */
  readonly chapters: readonly TimedLine[];
  /** What was said in it, with times, where the page hands that over. */
  readonly transcript?:
    | {
        readonly lines: readonly TimedLine[];
        /** The site made it from the sound itself, and it can be wrong. */
        readonly automatic: boolean;
        readonly language?: string | undefined;
        readonly truncated: boolean;
      }
    | undefined;
  /** Why there is no transcript, in a closed set, so a person can be told plainly. */
  readonly noTranscript?: "none_offered" | "withheld" | "not_read" | undefined;
  /** The film, where the page declares a file of it and it fits. */
  readonly video?:
    | { readonly bytes: Uint8Array; readonly mediaType: string }
    | undefined;
}

export interface VideoLinkPort {
  /** Whether an adapter reads this address at all, with no call made. */
  handles(url: string): boolean;
  read(request: VideoLinkRequest, ctl: Ctl): Promise<VideoLinkRead>;
}

/** The site would not show a reader the page, or put a sign-in in its place. Never worked round. */
export const videoLinkTurnedAway = "video_link.turned_away";
/** Not a video this adapter reads. Retryable, so the next adapter in the chain tries it. */
export const videoLinkNotHandled = "video_link.not_handled";
/** The page is gone, private or not a video. */
export const videoLinkNotFound = "video_link.not_found";

export function notHandled(url: string) {
  return new PortError(
    videoLinkNotHandled,
    `This adapter does not read that address (${String(url.length)} characters).`,
    { retryable: true }
  );
}
