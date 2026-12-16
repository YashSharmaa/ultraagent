import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { linkDefinition } from "./definition";
import { fakeRails, merchants, storeOrigin } from "./tests/wire";

const rails = fakeRails({ storeTotal: 2400, walletStatus: "approved" });

const purchase = {
  merchant: { name: "Sample Store", origin: storeOrigin },
  items: [{ name: "Sample mug", quantity: 2, unitMinor: 1200, sku: "mug-1" }],
  total: { amountMinor: 2400, currency: "USD" },
  context:
    "Two sample mugs from Sample Store, which the person chose after comparing them with two other mugs.",
  approvalHash: "f".repeat(64),
  idempotencyKey: "f".repeat(64),
  checkout: {},
  wallet: { accessToken: "wallet-token" },
};

describeAdapterContract("link", {
  definition: linkDefinition,
  env: { LINK_CLIENT_ID: "link-client-for-tests", ACP_MERCHANTS: merchants },
  respond: async (request) =>
    rails.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  exercise: async (port, ctl) => {
    const started = await port.start(purchase, ctl);
    if (started.kind !== "awaiting_approval")
      throw new Error("expected approval");
    await port.status(started.railRef, purchase, ctl);
    await port.finish(started.railRef, purchase, ctl);
  },
});
