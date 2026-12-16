import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { fedexTrackingDefinition } from "./definition";

describeAdapterContract("fedex-tracking", {
  definition: fedexTrackingDefinition(),
  env: {
    FEDEX_CLIENT_ID: "fedex-id-for-tests",
    FEDEX_CLIENT_SECRET: "fedex-secret-for-tests",
  },
  hosts: ["apis.fedex.com"],
  respond: (request) =>
    request.url.includes("/oauth/")
      ? Response.json({ access_token: "t", expires_in: 3599 })
      : Response.json({
          output: {
            completeTrackResults: [{ trackResults: [{ scanEvents: [] }] }],
          },
        }),
  exercise: (port, ctl) =>
    port.track({ carrier: "fedex", trackingNumber: "123456789012" }, ctl),
});
