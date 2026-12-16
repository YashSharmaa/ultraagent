import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { upiLinkDefinition } from "./definition";

/** Made up. */
const purchase = {
  merchant: { name: "Sample Store", origin: "https://store.example" },
  items: [{ name: "Sample mug", quantity: 1, unitMinor: 120000, sku: "4401" }],
  context:
    "A sample mug the person chose from Sample Store, after comparing it with one other mug.",
  total: { amountMinor: 120000, currency: "INR" },
  checkout: {
    upi: { payeeAddress: "samplestore@okbank", payeeName: "Sample Store" },
  },
  approvalHash: "h",
  idempotencyKey: "k",
};

describeAdapterContract("upi-link", {
  definition: upiLinkDefinition,
  env: {},
  market: "in",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    if (!port.accepts(purchase))
      throw new Error("It should take this purchase.");
    await port.start(purchase, ctl);
  },
});
