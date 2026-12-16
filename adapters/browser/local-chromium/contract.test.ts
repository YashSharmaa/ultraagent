import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localChromiumDefinition } from "./definition";

describeAdapterContract("local-chromium", {
  definition: localChromiumDefinition,
  env: { CHROMIUM_PATH: "/nonexistent/chromium" },
  market: "us",
  noVendor:
    "It runs Chromium on this host and reaches only the sites it is sent to, through pinned egress.",
  respond: () => new Response(null, { status: 204 }),
  exercise: async (port, ctl) => {
    await port.capabilities(ctl);
    await port.get("missing", ctl);
  },
});
