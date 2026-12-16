import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { swiggyFoodDefinition } from "./definition";

describeAdapterContract("swiggy-food", {
  definition: swiggyFoodDefinition(),
  env: { SWIGGY_MCP_CLIENT_ID: "test-client" },
  noVendor:
    "Until the connector hands it their own Swiggy token, it refuses before any call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: (port, ctl) =>
    port
      .search({ text: "biryani", to: { address: "Home" }, maxResults: 3 }, ctl)
      .catch(() => []),
});
