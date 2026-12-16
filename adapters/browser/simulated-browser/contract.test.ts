import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { simulatedBrowserDefinition } from "./definition";

describeAdapterContract("simulated-browser", {
  definition: simulatedBrowserDefinition,
  env: {},
  market: "dev",
  noVendor: "It stands in for a browser vendor and opens nothing.",
  respond: () => new Response(null, { status: 204 }),
  exercise: async (port, ctl) => {
    await port.capabilities(ctl).catch(() => undefined);
  },
});
