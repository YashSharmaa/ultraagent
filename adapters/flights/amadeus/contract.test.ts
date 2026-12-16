/**
 * The adapter contract for Amadeus, against our fake of its documented wire (round 2, BT).
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { createFakeAmadeus } from "@tests/helpers/fake-amadeus";
import { amadeusDefinition } from "./definition";

const fake = createFakeAmadeus({
  now: () => Date.parse("2026-11-20T12:00:00Z"),
  lastTicketingDate: "2026-11-23",
});

describeAdapterContract("amadeus", {
  definition: amadeusDefinition,
  env: {
    AMADEUS_CLIENT_ID: "contract-id",
    AMADEUS_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "test.api.amadeus.com",
  respond: (request) =>
    fake.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body === "" ? undefined : request.body,
    }),
  exercise: async (port, ctl) => {
    await port.search(
      { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 },
      ctl
    );
  },
});
