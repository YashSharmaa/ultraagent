import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { theforkApiDefinition } from "./definition";

describeAdapterContract("thefork-api", {
  definition: theforkApiDefinition,
  env: {
    THEFORK_CLIENT_ID: "thefork_contract_id",
    THEFORK_CLIENT_SECRET: "thefork_contract_secret",
  },
  respond: (request) =>
    request.url.includes("auth.thefork.io")
      ? Response.json({
          access_token: "contract-bearer",
          expires_in: 8600,
          scope: "x",
          token_type: "Bearer",
        })
      : Response.json([
          { datetime: "2026-12-04T19:30:00+01:00", hasNormalStock: true },
        ]),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Contract Bistro",
        placeId: "c564869f-225a-4cb6-b124-2214a6216ec1",
        partySize: 2,
        at: "2026-12-04T19:30",
      },
      ctl
    );
  },
});
