import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { uberGuestRidesDefinition } from "./definition";

describeAdapterContract("uber-guest-rides", {
  definition: uberGuestRidesDefinition(),
  env: {
    UBER_GUEST_CLIENT_ID: "test-client",
    UBER_GUEST_CLIENT_SECRET: "test-secret",
    UBER_GUEST_ORG_UUID: "org-test",
  },
  hosts: ["auth.uber.com", "api.uber.com"],
  respond: (request) =>
    request.url.startsWith("https://auth.uber.com/")
      ? Response.json({ access_token: "t", expires_in: 3600 })
      : Response.json({ product_estimates: [] }),
  exercise: (port, ctl) =>
    port.search(
      {
        from: {
          address: "1 Sample Street",
          point: { latitude: 40.7, longitude: -74 },
        },
        to: {
          address: "2 Example Avenue",
          point: { latitude: 40.75, longitude: -73.98 },
        },
      },
      ctl
    ),
});
