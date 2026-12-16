import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { resyApiDefinition } from "./definition";

describeAdapterContract("resy-api", {
  definition: resyApiDefinition,
  env: {
    RESY_API_KEY: "resy_contract_key",
    RESY_AUTH_TOKEN: "resy_contract_token",
  },
  expectedHost: "api.resy.com",
  respond: () => Response.json({ results: { venues: [] } }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Contract Bistro",
        placeId: "1505",
        partySize: 2,
        at: "2026-12-04T19:30",
      },
      ctl
    );
  },
});
