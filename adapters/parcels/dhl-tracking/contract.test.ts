import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { dhlTrackingDefinition } from "./definition";

describeAdapterContract("dhl-tracking", {
  definition: dhlTrackingDefinition(),
  env: { DHL_API_KEY: "dhl-key-for-tests" },
  hosts: ["api-eu.dhl.com"],
  respond: () => Response.json({ shipments: [{ events: [] }] }),
  exercise: (port, ctl) =>
    port.track({ carrier: "dhl", trackingNumber: "1234567890" }, ctl),
});
