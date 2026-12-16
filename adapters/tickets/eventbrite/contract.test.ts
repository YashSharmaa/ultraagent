import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { eventbriteDefinition } from "./definition";

describeAdapterContract("eventbrite", {
  definition: eventbriteDefinition,
  env: { EVENTBRITE_API_TOKEN: "eb-token-for-tests" },
  expectedHost: "www.eventbriteapi.com",
  respond: () =>
    Response.json({ id: "123456789012", name: { text: "Sample Night" } }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        keyword:
          "https://www.eventbrite.com/e/sample-night-tickets-123456789012",
        maxResults: 1,
      },
      ctl
    );
  },
});
