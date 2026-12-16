import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ownReaderDefinition } from "./definition";

describeAdapterContract("own-reader", {
  definition: ownReaderDefinition,
  env: {},
  expectedHost: "93.184.216.34",
  market: "us",
  respond: () =>
    new Response("<title>T</title><p>Some text</p>", {
      headers: { "content-type": "text/html" },
    }),
  exercise: async (port, ctl) => {
    await port.read({ url: "http://93.184.216.34/page" }, ctl);
  },
});
