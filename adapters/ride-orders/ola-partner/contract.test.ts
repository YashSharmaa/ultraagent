import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { olaPartnerDefinition } from "./definition";

describeAdapterContract("ola-partner", {
  definition: olaPartnerDefinition(),
  env: { OLA_APP_TOKEN: "test-app" },
  hosts: ["devapi.olacabs.com"],
  respond: () => Response.json({ categories: [], ride_estimate: [] }),
  exercise: (port, ctl) =>
    port.search(
      {
        from: {
          address: "1 Sample Road",
          point: { latitude: 12.97, longitude: 77.59 },
        },
        to: {
          address: "2 Example Road",
          point: { latitude: 12.93, longitude: 77.61 },
        },
      },
      ctl
    ),
});
