import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ticketmasterDefinition } from "./definition";

describeAdapterContract("ticketmaster", {
  definition: ticketmasterDefinition,
  env: { TICKETMASTER_API_KEY: "tm-key-for-tests" },
  expectedHost: "app.ticketmaster.com",
  respond: () =>
    Response.json({
      _embedded: { events: [{ id: "e1", name: "Sample Band" }] },
    }),
  exercise: async (port, ctl) => {
    await port.search(
      { keyword: "sample band", city: "Austin", maxResults: 3 },
      ctl
    );
  },
});
