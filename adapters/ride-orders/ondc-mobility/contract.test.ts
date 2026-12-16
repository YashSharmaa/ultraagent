import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ondcMobilityDefinition } from "./definition";

describeAdapterContract("ondc-mobility", {
  definition: ondcMobilityDefinition(),
  env: {
    ONDC_BAP_CLIENT_URL: "https://bap.replica.invalid",
    ONDC_BAP_ID: "bap.example.invalid",
    ONDC_BAP_URI: "https://bap.example.invalid/beckn",
  },
  hosts: ["bap.replica.invalid"],
  respond: () => Response.json({ responses: [] }),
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
