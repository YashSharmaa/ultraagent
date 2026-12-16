import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { upsTrackingDefinition } from "./definition";

describeAdapterContract("ups-tracking", {
  definition: upsTrackingDefinition(),
  env: {
    UPS_CLIENT_ID: "ups-id-for-tests",
    UPS_CLIENT_SECRET: "ups-secret-for-tests",
  },
  hosts: ["onlinetools.ups.com"],
  respond: (request) =>
    request.url.includes("/oauth/")
      ? Response.json({ access_token: "t", expires_in: 14_399 })
      : Response.json({
          trackResponse: { shipment: [{ package: [{ activity: [] }] }] },
        }),
  exercise: (port, ctl) =>
    port.track({ carrier: "ups", trackingNumber: "1Z999AA10123456784" }, ctl),
});
