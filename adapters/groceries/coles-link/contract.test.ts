import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { colesLinkDefinition } from "./definition";

describeAdapterContract("coles-link", {
  definition: colesLinkDefinition(),
  env: {},
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: (port) =>
    Promise.resolve({
      link: port.link({ kind: "search", text: "2 litres of milk" }),
    }),
});
