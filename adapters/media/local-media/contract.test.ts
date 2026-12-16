import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localMediaDefinition } from "./definition";

describeAdapterContract("local-media", {
  definition: localMediaDefinition,
  env: {},
  noVendor: "Decoding happens in this process and in a binary on this host.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    const text = await port.extractText(
      {
        bytes: new TextEncoder().encode("hello"),
        format: "text",
        maxChars: 100,
        maxInflatedBytes: 1024,
        maxMs: 1000,
      },
      ctl
    );
    if (text.text !== "hello") throw new Error("It did not read the text.");
  },
});
