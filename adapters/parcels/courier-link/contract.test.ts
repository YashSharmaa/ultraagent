import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { courierLinkDefinition } from "./definition";

describeAdapterContract("courier-link", {
  definition: courierLinkDefinition(),
  env: {},
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: (port, ctl) =>
    port.track({ carrier: "ups", trackingNumber: "1Z999AA10123456784" }, ctl),
});
