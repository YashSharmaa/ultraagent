import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { instacartIdpDefinition } from "./definition";

describeAdapterContract("instacart-idp", {
  definition: instacartIdpDefinition(),
  env: { INSTACART_IDP_API_KEY: "test-key-not-real" },
  hosts: ["connect.instacart.com"],
  respond: () =>
    Response.json({
      products_link_url: "https://www.instacart.com/store/shopping_lists/1",
    }),
  exercise: (port) =>
    port.listLink(
      { title: "Groceries", lines: [{ name: "milk", quantity: 2, unit: "L" }] },
      {
        market: "us",
        signal: new AbortController().signal,
      }
    ),
});
