import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import {
  swiggyInstamartDefinition,
  swiggyInstamartLinkDefinition,
} from "./definition";

describeAdapterContract("swiggy-instamart", {
  definition: swiggyInstamartDefinition(() =>
    Promise.resolve("test-token-not-real")
  ),
  env: { SWIGGY_MCP_CLIENT_ID: "test-client" },
  hosts: ["mcp.swiggy.com"],
  respond: () =>
    Response.json(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent: {
            success: true,
            data: {
              addresses: [{ id: "a1", address: "1 Sample Road Bengaluru" }],
            },
          },
        },
      },
      { headers: { "mcp-session-id": "s1" } }
    ),
  exercise: (port, ctl) =>
    port.search(
      {
        items: ["milk"],
        to: { address: "1 Sample Road Bengaluru" },
        maxResults: 1,
      },
      ctl
    ),
});

describeAdapterContract("swiggy-instamart-link", {
  definition: swiggyInstamartLinkDefinition(),
  env: {},
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: (port) =>
    Promise.resolve({ link: port.link({ kind: "search", text: "milk" }) }),
});
