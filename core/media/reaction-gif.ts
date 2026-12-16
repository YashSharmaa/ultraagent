/**
 * A reaction GIF (decisions MCH6 and MCH7): the rating cap a person's market status allows, the
 * search words cleaned to what the reaction is, and the one GIF that goes, with the vendor's own
 * words under it. Pure.
 */
import type { FoundGif, GifRating, GifSearchResult } from "../ports/gifs";
import { ratingOf } from "../ports/gifs";

/** `g` for testers; up to the founders' cap at `internal` (FD1), and never past `pg-13`. */
export function reactionRating(
  internal: boolean,
  caps: { readonly internal: string; readonly otherwise: string }
): GifRating {
  return ratingOf(internal ? caps.internal : caps.otherwise) ?? "g";
}

/**
 * The words that go to the vendor: the reaction alone, at most `maxChars`, with no address, no
 * handle, no number and nothing that is not a word, so a person's details cannot ride along.
 */
export function reactionQuery(words: string, maxChars: number) {
  const clean = words
    .replaceAll(/https?:\/\/\S+/giu, " ")
    .replaceAll(/\S*[@#]\S+/gu, " ")
    .replaceAll(/[^\p{L}\p{M}\s'-]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (clean.length <= maxChars) return clean;
  // Cut at a word's end, never through one.
  const head = clean.slice(0, maxChars + 1);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : clean.slice(0, maxChars)).trim();
}

/** The GIF that goes, and its caption: the vendor's own attribution, unchanged. */
export function chosenReaction(
  result: GifSearchResult
): { readonly gif: FoundGif; readonly caption: string } | undefined {
  const [gif] = result.gifs;
  return gif === undefined ? undefined : { gif, caption: result.attribution };
}
