import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { nowbookitLinkDefinition } from "./definition";

describeAdapterContract("nowbookit-link", {
  definition: nowbookitLinkDefinition,
  env: {},
  market: "au",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Sample Bistro",
        near: "Sample City",
        placeId: "sampleacct:samplevenue",
        partySize: 2,
        at: "2026-12-04T20:00",
      },
      ctl
    );
  },
});
