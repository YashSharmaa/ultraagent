import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { opentableApiDefinition } from "./definition";

describeAdapterContract("opentable-api", {
  definition: opentableApiDefinition,
  env: {
    OPENTABLE_CLIENT_ID: "opentable_contract_id",
    OPENTABLE_CLIENT_SECRET: "opentable_contract_secret",
  },
  respond: (request) =>
    request.url.includes("oauth")
      ? Response.json({ access_token: "contract-bearer", expires_in: 3600 })
      : Response.json({
          times_available: [{ date_time: "2026-12-04T19:30", party_size: 2 }],
        }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Contract Bistro",
        placeId: "1234",
        partySize: 2,
        at: "2026-12-04T19:30",
      },
      ctl
    );
  },
});
