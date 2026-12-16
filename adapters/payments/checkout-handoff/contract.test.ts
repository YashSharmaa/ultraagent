import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { checkoutHandoffDefinition } from "./definition";

/** Made up. */
const purchase = {
  merchant: { name: "Sample Store", origin: "https://store.example" },
  items: [{ name: "Sample mug", quantity: 1, unitMinor: 1200, sku: "4401" }],
  context:
    "A sample mug the person chose from Sample Store, after comparing it with one other mug.",
  total: { amountMinor: 1200, currency: "USD" },
  checkout: { checkoutUrl: "https://store.example/checkouts/c1" },
  approvalHash: "h",
  idempotencyKey: "k",
};

describeAdapterContract("checkout-handoff", {
  definition: checkoutHandoffDefinition,
  env: {},
  market: "us",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    if (!port.accepts(purchase))
      throw new Error("It should take this purchase.");
    await port.start(purchase, ctl);
  },
});
