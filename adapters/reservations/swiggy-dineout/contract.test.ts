import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { swiggyDineoutDefinition } from "./definition";

describeAdapterContract("swiggy-dineout", {
  definition: swiggyDineoutDefinition,
  env: {},
  market: "in",
  noVendor:
    "Its adapter face builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Sample Bistro",
        near: "Bengaluru",
        partySize: 2,
        at: "2026-12-04T20:00",
      },
      ctl
    );
  },
});
