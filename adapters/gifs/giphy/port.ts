/**
 * GIPHY's GIF search (decisions MCH6 and MCH7), from its API page read on 2026-11-16: one GET to
 * `api.giphy.com/v1/gifs/search` with `api_key`, `q` (50 characters at most), `limit` (50 at most on
 * a beta key), `rating` (g, pg, pg-13 or r; we never ask for r) and `lang`. Each GIF comes back with
 * its own rating and the addresses of its renditions.
 *
 * What goes is a few words of what the reaction is, and nothing of the person. What comes back is
 * GIPHY's own https address for each GIF, passed on unchanged for the channel to fetch: nothing here
 * downloads, caches or proxies a GIF. Anything GIPHY rated above the cap asked for is dropped here as
 * well, so its own filter is not the only one. A beta key allows 100 calls an hour, and this
 * instance keeps under the number it is given; past it, the call fails as over budget, and nothing
 * is sent. The key goes in the query string, as GIPHY asks, so no error here carries the address or
 * the cause of a failed fetch.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { gifFailureCodes, ratingOf, withinRating } from "@core/ports/gifs";
import type {
  FoundGif,
  GifRating,
  GifSearchRequest,
  GifSearchResult,
  GifsPort,
} from "@core/ports/gifs";

const giphyHost = "api.giphy.com";
const searchUrl = `https://${giphyHost}/v1/gifs/search`;
/** GIPHY's words, which it asks to be shown with its GIFs. */
export const giphyAttribution = "Powered By GIPHY";
const maxQueryChars = 50;
const maxLimit = 50;
const callLimitMs = 5000;
const hourMs = 60 * 60 * 1000;
/** A beta key's allowance, used where the composition gives none. */
const defaultCallsPerHour = 100;

/** GIPHY writes sizes as text ("480"); anything that is not a whole positive number is left out. */
const pixelsSchema = z.coerce
  .number()
  .int()
  .positive()
  .optional()
  .catch(undefined);
const renditionSchema = z.looseObject({
  url: z.string().optional(),
  width: pixelsSchema,
  height: pixelsSchema,
});
const gifSchema = z.looseObject({
  id: z.string(),
  title: z.string().optional(),
  rating: z.string().optional(),
  images: z
    .looseObject({
      original: renditionSchema.optional(),
      downsized: renditionSchema.optional(),
      fixed_height: renditionSchema.optional(),
    })
    .optional(),
});
const searchSchema = z.looseObject({ data: z.array(z.unknown()) });

/** GIPHY's own hosts, over TLS: an address anywhere else is not passed on. */
function isGiphyAddress(value: string) {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === "https:" && /(?:^|\.)giphy\.com$/u.test(hostname);
  } catch {
    return false;
  }
}

/** One GIF, its smaller rendition first (under 2 MB, so a phone fetches it quickly). */
function foundOf(
  gif: z.infer<typeof gifSchema>,
  cap: GifRating
): FoundGif | undefined {
  const rating = ratingOf(gif.rating);
  if (rating === undefined || !withinRating(rating, cap)) return undefined;
  const rendition = [gif.images?.downsized, gif.images?.original].find(
    (candidate) => candidate?.url !== undefined && isGiphyAddress(candidate.url)
  );
  if (rendition?.url === undefined) return undefined;
  return {
    id: gif.id,
    url: rendition.url,
    width: rendition.width,
    height: rendition.height,
    title: (gif.title ?? "").slice(0, 200),
    rating,
  };
}

export function createGiphyPort(
  deps: Pick<AdapterDeps, "env" | "fetch" | "now">,
  options: { readonly callsPerHour?: number } = {}
): GifsPort {
  const allowance = options.callsPerHour ?? defaultCallsPerHour;
  /** When each call this hour was made, on this instance only. */
  const calls: number[] = [];

  function takeCall() {
    const now = deps.now();
    while (calls.length > 0 && (calls[0] ?? 0) <= now - hourMs) calls.shift();
    if (calls.length >= allowance) {
      throw new PortError(
        gifFailureCodes.budget,
        "This hour's GIF searches are used up.",
        { retryable: true }
      );
    }
    calls.push(now);
  }

  return {
    async search(
      request: GifSearchRequest,
      ctl: Ctl
    ): Promise<GifSearchResult> {
      const key = deps.env.GIPHY_API_KEY;
      if (!key) {
        throw new PortError(
          gifFailureCodes.refused,
          "No GIF search key is set."
        );
      }
      const query = request.query.replaceAll(/[\p{Cc}\p{Cf}]/gu, " ").trim();
      if (query === "") return { gifs: [], attribution: giphyAttribution };
      takeCall();
      const url = new URL(searchUrl);
      url.searchParams.set("api_key", key);
      url.searchParams.set("q", query.slice(0, maxQueryChars));
      url.searchParams.set(
        "limit",
        String(Math.max(1, Math.min(maxLimit, Math.floor(request.limit))))
      );
      url.searchParams.set("rating", request.rating);
      url.searchParams.set("bundle", "messaging_non_clips");
      if (
        request.language !== undefined &&
        /^[a-z]{2}$/u.test(request.language)
      ) {
        url.searchParams.set("lang", request.language);
      }
      let response: Response;
      try {
        response = await deps.fetch(url, {
          headers: { accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        });
      } catch {
        // The cause can carry the address, and the address carries the key.
        throw new PortError(
          "gifs.unreachable",
          "The GIF search did not answer.",
          {
            retryable: true,
          }
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          response.status === 429
            ? gifFailureCodes.budget
            : gifFailureCodes.refused,
          `The GIF search answered ${String(response.status)}.`,
          { retryable: response.status === 429 || response.status >= 500 }
        );
      }
      const parsed = searchSchema.safeParse(
        await response.json().catch(() => null)
      );
      if (!parsed.success) {
        throw new PortError(
          gifFailureCodes.unreadable,
          "The GIF search answered in a shape we do not read."
        );
      }
      return {
        // Each GIF on its own: one GIPHY wrote oddly is dropped, and the rest still go.
        gifs: parsed.data.data
          .flatMap((raw) => {
            const gif = gifSchema.safeParse(raw);
            return gif.success ? [gif.data] : [];
          })
          .map((gif) => foundOf(gif, request.rating))
          .filter((gif): gif is FoundGif => gif !== undefined),
        attribution: giphyAttribution,
      };
    },
  };
}
