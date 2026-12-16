import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { googleFlightsLinkDefinition } from "./definition";

describeAdapterContract("google-flights-link", {
  definition: googleFlightsLinkDefinition,
  env: {},
  market: "us",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 },
      ctl
    );
  },
});
