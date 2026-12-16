/**
 * Pick-up and drop-off from the places a person saved (round 2b, builder RD, decision RDE4):
 * "home to work", "from the office", "to Mum's". A saved place is a label they chose, an address
 * and, where known, a point; nothing else about them. A word that names no saved place stays an
 * address the provider resolves, and a pick-up left out is wherever the phone is, as the ride
 * apps start.
 */
import type { RideQuery } from "../ports/booking/verticals";

export interface SavedPlace {
  /** Their own word for it: "home", "work", "gym", "mum's". */
  readonly label: string;
  readonly address: string;
  readonly point?:
    | { readonly latitude: number; readonly longitude: number }
    | undefined;
}

/** Words people use for the same two places, so "the office" finds "work". */
const sameAs = [
  {
    canonical: "home",
    words: ["home", "my place", "my house", "my flat", "my apartment", "house"],
  },
  {
    canonical: "work",
    words: ["work", "office", "the office", "my office", "workplace"],
  },
] as const;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/gu, "'")
    .replace(/^(?:to|from|at)\s+/u, "")
    .replace(/^(?:the|my)\s+/u, "")
    .replace(/\s+/gu, " ")
    .trim();

/** The saved place a word names, or undefined when it names none. */
export function savedPlaceFor(
  words: string,
  saved: readonly SavedPlace[]
): SavedPlace | undefined {
  const asked = plain(words);
  if (!asked) return undefined;
  const exact = saved.find((place) => plain(place.label) === asked);
  if (exact) return exact;
  for (const group of sameAs) {
    if (!group.words.some((one) => plain(one) === asked)) continue;
    const found = saved.find((place) => {
      const label = plain(place.label);
      return (
        label === group.canonical ||
        group.words.some((one) => plain(one) === label)
      );
    });
    if (found) return found;
  }
  return undefined;
}

export type RidePlaces =
  | {
      readonly ok: true;
      readonly query: RideQuery;
      readonly used: readonly string[];
    }
  | { readonly ok: false; readonly ask: "destination" | "same_place" };

/**
 * The ride's two ends from what they said: each a saved place by its label, or their words as an
 * address. `used` names the saved places used, so the reply can say "from home".
 */
export function ridePlaces(
  said: {
    readonly to?: string | undefined;
    readonly from?: string | undefined;
  },
  saved: readonly SavedPlace[]
): RidePlaces {
  const toWords = said.to?.trim();
  if (!toWords) return { ok: false, ask: "destination" };
  const used: string[] = [];
  const end = (words: string) => {
    const place = savedPlaceFor(words, saved);
    if (!place) return { address: words };
    used.push(place.label);
    return { address: place.address, point: place.point };
  };
  const to = end(toWords);
  const fromWords = said.from?.trim();
  const from = fromWords ? end(fromWords) : undefined;
  if (from && plain(from.address) === plain(to.address))
    return { ok: false, ask: "same_place" };
  return { ok: true, query: { to, from }, used };
}
