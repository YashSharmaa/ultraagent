import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { tockApiDefinition } from "./definition";

describeAdapterContract("tock-api", {
  definition: tockApiDefinition,
  env: {},
  noVendor: "A link the person opens; nothing is sent from here",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      { name: "Contract Bistro", partySize: 2, at: "2026-12-04T19:30" },
      ctl
    );
  },
});
