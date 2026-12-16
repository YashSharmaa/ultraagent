import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ebayPostOrderDefinition } from "./definition";

describeAdapterContract("ebay-post-order", {
  definition: ebayPostOrderDefinition(),
  env: {
    EBAY_CLIENT_ID: "ebay-id-for-tests",
    EBAY_CLIENT_SECRET: "ebay-secret-for-tests",
  },
  hosts: ["api.ebay.com"],
  respond: () => Response.json({ returnId: "5000123456" }, { status: 201 }),
  exercise: (port, ctl) =>
    port.startReturn(
      {
        access: { accessToken: "user-grant-for-tests" },
        order: {
          orderId: "12-34567-89012",
          itemId: "110000000001",
          transactionId: "0",
        },
        reason: "Too small",
        quantity: 1,
        idempotencyKey: "k1",
      },
      ctl
    ),
});
