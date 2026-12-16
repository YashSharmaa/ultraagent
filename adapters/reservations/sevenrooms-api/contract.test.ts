import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { sevenroomsApiDefinition } from "./definition";

describeAdapterContract("sevenrooms-api", {
  definition: sevenroomsApiDefinition,
  env: {
    SEVENROOMS_CLIENT_ID: "sevenrooms_contract_id",
    SEVENROOMS_CLIENT_SECRET: "sevenrooms_contract_secret",
  },
  expectedHost: "api.sevenrooms.com",
  respond: (request) =>
    request.url.endsWith("/auth")
      ? Response.json({ status: 200, data: { token: "contract-token" } })
      : Response.json({ status: 200, data: { availability: [] } }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Contract Bistro",
        placeId: "venue-1",
        partySize: 2,
        at: "2026-12-04T19:30",
      },
      ctl
    );
  },
});
