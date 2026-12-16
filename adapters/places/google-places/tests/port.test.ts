/** Places API (New) Text Search, against a fake in its own shapes. Made-up places. */
import { describe, expect, it } from "vitest";
import { createGooglePlacesPort, fieldMask } from "../port";

describe("a Places text search", () => {
  it("asks only for the fields a list shows, and carries Google's attribution and any it names", async () => {
    const seen: Request[] = [];
    const port = createGooglePlacesPort({
      env: { GOOGLE_PLACES_API_KEY: "k" },
      fetch: async (input, init) => {
        seen.push(new Request(input, init));
        return Response.json({
          places: [
            {
              id: "ChIJ1",
              displayName: { text: "Sample Bistro", languageCode: "en" },
              formattedAddress: "1 Sample St, New York",
              location: { latitude: 40.72, longitude: -74 },
              rating: 4.6,
              priceLevel: "PRICE_LEVEL_MODERATE",
              googleMapsUri: "https://maps.google.com/?cid=1",
              attributions: [
                {
                  provider: "Sample Guide",
                  providerUri: "https://guide.example",
                },
              ],
            },
            { displayName: { text: "no id, so not read" } },
          ],
        });
      },
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    const found = await port.search(
      {
        text: "italian near soho",
        maxResults: 5,
        openNow: true,
        regionCode: "US",
      },
      { market: "us", signal: new AbortController().signal }
    );
    const request = seen[0];
    expect(request?.headers.get("x-goog-fieldmask")).toBe(fieldMask);
    expect(fieldMask.split(",")).toContain("places.attributions");
    expect(await request?.json()).toEqual({
      textQuery: "italian near soho",
      pageSize: 5,
      openNow: true,
      regionCode: "us",
    });
    expect(found.offers).toEqual([
      {
        id: "ChIJ1",
        vertical: "place",
        title: "Sample Bistro",
        supplier: "Google Maps",
        where: "$$ · 1 Sample St, New York",
        rating: 4.6,
        point: { latitude: 40.72, longitude: -74 },
        link: "https://maps.google.com/?cid=1",
        completion: "link",
      },
    ]);
    expect(found.attributions).toEqual([
      { text: "Google Maps" },
      { text: "Sample Guide", url: "https://guide.example" },
    ]);
    expect(port.books).toBe(false);
  });
});
