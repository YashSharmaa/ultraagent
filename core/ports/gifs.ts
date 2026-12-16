/**
 * Reaction GIFs from a GIF library (the files-and-media round, B1; decisions MCH6 and MCH7). The
 * search words are a person's, so a vendor here is gated per market like any other. What comes back
 * is the vendor's own address for each GIF, which a channel fetches itself (`sendAnimationLink`):
 * we never download, cache or pass on a copy, as the vendor's terms ask.
 *
 * A rating cap goes with every search, and an adapter drops anything its vendor rated above it, so
 * a GIF past the cap never reaches a person even when the vendor's own filter lets one through.
 */
import type { Ctl } from "./common";

/** The ratings a search may be held to, mildest first. `r` is never asked for. */
export const gifRatings = ["g", "pg", "pg-13"] as const;
export type GifRating = (typeof gifRatings)[number];

/** Whether a vendor's rating is within the cap. Anything unrated or unknown is not. */
export function withinRating(rating: string | undefined, cap: GifRating) {
  const at = gifRatings.findIndex((one) => one === rating);
  return at >= 0 && at <= gifRatings.indexOf(cap);
}

/** One of our ratings, read from a vendor's or a setting's words, or undefined. */
export function ratingOf(words: string | undefined): GifRating | undefined {
  return gifRatings.find((one) => one === words);
}

export interface GifSearchRequest {
  /** A few words of what the reaction is ("happy dance"), never anything about who they are. */
  readonly query: string;
  readonly rating: GifRating;
  readonly limit: number;
  /** Two letters, ISO 639-1, where known. */
  readonly language?: string | undefined;
}

export interface FoundGif {
  readonly id: string;
  /** The vendor's own https address, passed on unchanged and never fetched by us. */
  readonly url: string;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly title: string;
  readonly rating: GifRating;
}

export interface GifSearchResult {
  readonly gifs: readonly FoundGif[];
  /** The words the vendor asks to be shown with its GIFs, such as "Powered By GIPHY". */
  readonly attribution: string;
}

export interface GifsPort {
  search(request: GifSearchRequest, ctl: Ctl): Promise<GifSearchResult>;
}

/** A closed set, so a code can go on a metric. */
export const gifFailureCodes = {
  /** This process has used its calls for the hour. */
  budget: "gifs.budget",
  unreadable: "gifs.unreadable",
  refused: "gifs.refused",
} as const;
