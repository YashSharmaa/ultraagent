import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { googleMapsLinkDefinition } from "./definition";

describeAdapterContract("google-maps-link", {
  definition: googleMapsLinkDefinition,
  env: {},
  market: "us",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Sample Bistro",
        near: "SoHo",
        placeId: "ChIJsample",
        partySize: 2,
        at: "2026-12-04T20:00",
      },
      ctl
    );
  },
});
