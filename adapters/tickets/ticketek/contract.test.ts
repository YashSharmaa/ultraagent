import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ticketekDefinition } from "./definition";

describeAdapterContract("ticketek", {
  definition: ticketekDefinition,
  env: {
    TICKETEK_API_KEY: "tk-key-for-tests",
    TICKETEK_ACCESS_TOKEN: "tk-token-for-tests",
  },
  expectedHost: "ignition.ticketek.com.au",
  market: "au",
  respond: () =>
    Response.json({
      status: { rid: "r1", "time-ms": 3 },
      hits: {
        found: 1,
        start: 0,
        hit: [{ id: "p1", fields: { name: "Sample Comedy" } }],
      },
    }),
  exercise: async (port, ctl) => {
    await port.search(
      { keyword: "sample comedy", city: "Sydney", maxResults: 3 },
      ctl
    );
  },
});
