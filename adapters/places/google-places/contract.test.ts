import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { googlePlacesDefinition } from "./definition";

describeAdapterContract("google-places", {
  definition: googlePlacesDefinition,
  env: { GOOGLE_PLACES_API_KEY: "places-key-for-tests" },
  expectedHost: "places.googleapis.com",
  respond: () =>
    Response.json({
      places: [{ id: "ChIJ1", displayName: { text: "Sample Bistro" } }],
    }),
  exercise: async (port, ctl) => {
    await port.search({ text: "italian near soho", maxResults: 3 }, ctl);
  },
});
