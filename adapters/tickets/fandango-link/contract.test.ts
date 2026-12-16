import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { fandangoLinkDefinition } from "./definition";

describeAdapterContract("fandango-link", {
  definition: fandangoLinkDefinition,
  env: {},
  market: "us",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search({ keyword: "sample show", maxResults: 3 }, ctl);
  },
});
