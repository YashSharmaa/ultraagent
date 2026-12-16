import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { dbTelemetryDefinition } from "./definition";

describeAdapterContract("db", {
  definition: dbTelemetryDefinition,
  env: {},
  noVendor: "This cell's own Postgres. Nothing goes over a vendor's network.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.exportSpans([], ctl).catch(() => undefined);
    await port.exportMetrics([], ctl).catch(() => undefined);
  },
});
