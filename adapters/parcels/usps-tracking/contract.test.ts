import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { uspsTrackingDefinition } from "./definition";

describeAdapterContract("usps-tracking", {
  definition: uspsTrackingDefinition(),
  env: {
    USPS_CLIENT_ID: "usps-id-for-tests",
    USPS_CLIENT_SECRET: "usps-secret-for-tests",
  },
  hosts: ["apis.usps.com"],
  respond: (request) =>
    request.url.includes("/oauth2/")
      ? Response.json({ access_token: "t", expires_in: 28_800 })
      : Response.json({
          trackingNumber: "9400111899223197428490",
          trackingEvents: [],
        }),
  exercise: (port, ctl) =>
    port.track(
      { carrier: "usps", trackingNumber: "9400111899223197428490" },
      ctl
    ),
});
