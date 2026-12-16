import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { googleHotelsLinkDefinition } from "./definition";

describeAdapterContract("google-hotels-link", {
  definition: googleHotelsLinkDefinition,
  env: {},
  market: "us",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        near: "Union Square",
        checkIn: "2026-12-04",
        checkOut: "2026-12-06",
        guests: 2,
        rooms: 1,
      },
      ctl
    );
  },
});
