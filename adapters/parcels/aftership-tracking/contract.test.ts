import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { aftershipTrackingDefinition } from "./definition";

describeAdapterContract("aftership-tracking", {
  definition: aftershipTrackingDefinition(),
  env: { AFTERSHIP_API_KEY: "aftership-key-for-tests" },
  hosts: ["api.aftership.com"],
  respond: () =>
    Response.json(
      { data: { id: "t1", tag: "InTransit", checkpoints: [] } },
      { status: 201 }
    ),
  exercise: (port, ctl) =>
    port.track({ carrier: "auspost", trackingNumber: "LX123456789AU" }, ctl),
});
