import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localDocumentsDefinition } from "./definition";

describeAdapterContract("local-documents", {
  definition: localDocumentsDefinition,
  env: {},
  noVendor: "Files are made and read back in this process.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    const made = await port.render(
      {
        spec: {
          format: "csv",
          title: "Contract",
          columns: ["a"],
          rows: [["b"]],
        },
        author: "Contract test",
        createdAt: 0,
      },
      ctl
    );
    const back = await port.readBack(
      { format: made.format, bytes: made.bytes },
      ctl
    );
    if (!back.text.includes("b")) throw new Error("It did not read back.");
  },
});
