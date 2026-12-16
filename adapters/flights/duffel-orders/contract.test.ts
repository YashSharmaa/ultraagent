/**
 * The adapter contract for Duffel orders, against our fake of its documented wire (round 2, BT).
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { createFakeDuffelOrders } from "@tests/helpers/fake-duffel-orders";
import { duffelOrdersDefinition } from "./definition";

const fake = createFakeDuffelOrders({
  now: () => Date.parse("2026-11-20T12:00:00Z"),
});

describeAdapterContract("duffel-orders", {
  definition: duffelOrdersDefinition,
  env: { DUFFEL_API_TOKEN: "duffel_test_contract" },
  expectedHost: "api.duffel.com",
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
