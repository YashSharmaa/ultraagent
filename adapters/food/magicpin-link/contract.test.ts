import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { magicpinFoodLinkDefinition } from "./definition";

describeAdapterContract("magicpin-food-link", {
  definition: magicpinFoodLinkDefinition(),
  env: {},
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: (port, ctl) => {
    port.link({ kind: "search", text: "paneer tikka" });
    return port
      .quote(
        { vertical: "food", storeId: "s", lines: [], to: { address: "x" } },
        ctl
      )
      .catch(() => ({ refused: true }));
  },
});
