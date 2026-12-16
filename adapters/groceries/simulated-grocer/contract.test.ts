import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { simulatedGrocerDefinition } from "./definition";

describeAdapterContract("simulated-grocer", {
  definition: simulatedGrocerDefinition(),
  env: {},
  market: "dev",
  respond: () => Response.json({ stores: [] }),
  exercise: (port, ctl) =>
    port
      .search(
        {
          items: ["2 litres of milk"],
          to: { address: "1 Sample Street" },
          maxResults: 3,
        },
        ctl
      )
      .catch(() => undefined),
});
