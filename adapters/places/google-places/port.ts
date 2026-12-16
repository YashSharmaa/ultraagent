/**
 * Places API (New), Text Search. The field mask asks for only what a list shows, because Google
 * bills by the fields asked for, and the answer is not kept: its terms let a place id be stored and
 * not the rest. Google's attribution, and any third party's it names, goes with every list.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { Attribution, Offer } from "@core/ports/booking/offers";
import type { PlaceQuery, PlacesPort } from "@core/ports/booking/verticals";

const endpoint = "https://places.googleapis.com/v1/places:searchText";
const searchLimitMs = 5000;

/** What a list of places shows, and nothing billed beyond it. */
export const fieldMask =
  "places.id,places.displayName,places.formattedAddress,places.location,places.rating," +
  "places.userRatingCount,places.priceLevel,places.googleMapsUri,places.websiteUri," +
  "places.reservable,places.currentOpeningHours.openNow,places.attributions";

const placeSchema = z.looseObject({
  id: z.string(),
  displayName: z.looseObject({ text: z.string() }).optional(),
  formattedAddress: z.string().optional(),
  location: z
    .looseObject({ latitude: z.number(), longitude: z.number() })
    .optional(),
  rating: z.number().optional(),
  priceLevel: z.string().optional(),
  googleMapsUri: z.string().optional(),
  websiteUri: z.string().optional(),
  reservable: z.boolean().optional(),
  attributions: z
    .array(
      z.looseObject({
        provider: z.string(),
        providerUri: z.string().optional(),
      })
    )
    .optional(),
});
const responseSchema = z.looseObject({
  places: z.array(z.unknown()).default([]),
});

const priceSigns = {
  PRICE_LEVEL_FREE: "free",
  PRICE_LEVEL_INEXPENSIVE: "$",
  PRICE_LEVEL_MODERATE: "$$",
  PRICE_LEVEL_EXPENSIVE: "$$$",
  PRICE_LEVEL_VERY_EXPENSIVE: "$$$$",
} as const;

function priceSignOf(level: string | undefined) {
  return Object.entries(priceSigns).find(([name]) => name === level)?.[1];
}

/** Text Search's body, with only what this query has. */
interface TextSearchBody {
  textQuery: string;
  pageSize: number;
  openNow?: boolean;
  regionCode?: string;
  locationBias?: {
    circle: {
      center: { latitude: number; longitude: number };
      radius: number;
    };
  };
}

function bodyOf(query: PlaceQuery): TextSearchBody {
  const body: TextSearchBody = {
    textQuery: query.text,
    pageSize: Math.min(Math.max(query.maxResults, 1), 20),
  };
  if (query.openNow !== undefined) body.openNow = query.openNow;
  if (query.regionCode) body.regionCode = query.regionCode.toLowerCase();
  if (query.near) {
    body.locationBias = {
      circle: {
        center: {
          latitude: query.near.latitude,
          longitude: query.near.longitude,
        },
        radius: 3000,
      },
    };
  }
  return body;
}

export function createGooglePlacesPort(deps: AdapterDeps): PlacesPort {
  return {
    books: false,
    async search(query: PlaceQuery, ctl) {
      const key = deps.env.GOOGLE_PLACES_API_KEY;
      if (!key) {
        throw new PortError(
          "places.missing_key",
          "GOOGLE_PLACES_API_KEY is not set.",
          {
            retryable: true,
          }
        );
      }
      const response = await deps
        .fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": key,
            "x-goog-fieldmask": fieldMask,
          },
          body: JSON.stringify(bodyOf(query)),
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(searchLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError("places.unreachable", "Places did not answer.", {
            retryable: true,
            cause,
          });
        });
      if (!response.ok) {
        throw new PortError(
          "places.status",
          `Places answered ${String(response.status)}.`,
          {
            retryable: true,
          }
        );
      }
      const read = responseSchema.safeParse(await response.json());
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!read.success) {
        throw new PortError(
          "places.unreadable",
          "Places answered something unreadable.",
          {
            retryable: true,
          }
        );
      }
      const others: Attribution[] = [];
      const offers = read.data.places
        .slice(0, query.maxResults)
        .flatMap((raw): Offer[] => {
          const place = placeSchema.safeParse(raw);
          if (!place.success) return [];
          const found = place.data;
          for (const credit of found.attributions ?? []) {
            if (!others.some((known) => known.text === credit.provider)) {
              others.push({ text: credit.provider, url: credit.providerUri });
            }
          }
          const price = priceSignOf(found.priceLevel);
          return [
            {
              id: found.id,
              vertical: "place",
              title: found.displayName?.text ?? "Place",
              supplier: "Google Maps",
              where: [price, found.formattedAddress]
                .filter(Boolean)
                .join(" · "),
              rating: found.rating,
              point: found.location,
              link: found.googleMapsUri,
              completion: "link",
            },
          ];
        });
      return {
        offers,
        partial: false,
        attributions: [{ text: "Google Maps" }, ...others],
      };
    },
    book() {
      return Promise.reject(
        new PortUnsupportedError("google-places", "booking")
      );
    },
  };
}
