import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { bookMyShowLinkDefinition } from "./definition";

describeAdapterContract("bookmyshow-link", {
  definition: bookMyShowLinkDefinition,
  env: {},
  market: "in",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search({ keyword: "sample show", maxResults: 3 }, ctl);
  },
});
