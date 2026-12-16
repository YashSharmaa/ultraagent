import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { simulatedOrdersDefinition } from "./definition";

describeAdapterContract("simulated-orders", {
  definition: simulatedOrdersDefinition(),
  env: {},
  market: "dev",
  respond: () => Response.json({ stores: [] }),
  exercise: (port, ctl) =>
    port
      .search(
        {
          text: "paneer tikka",
          to: { address: "1 Sample Street" },
          maxResults: 3,
        },
        ctl
      )
      .catch(() => undefined),
});
