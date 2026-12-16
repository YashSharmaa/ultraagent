import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { seatGeekDefinition } from "./definition";

describeAdapterContract("seatgeek", {
  definition: seatGeekDefinition,
  env: { SEATGEEK_CLIENT_ID: "sg-client-for-tests" },
  expectedHost: "api.seatgeek.com",
  respond: () => Response.json({ events: [{ id: 1, title: "Sample Band" }] }),
  exercise: async (port, ctl) => {
    await port.search(
      { keyword: "sample band", city: "Austin", maxResults: 3 },
      ctl
    );
  },
});
