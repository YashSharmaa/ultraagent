import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { consoleTelemetryDefinition } from "./definition";

describeAdapterContract("console", {
  definition: consoleTelemetryDefinition,
  env: { TELEMETRY_CONSOLE: "1" },
  noVendor: "It prints to this machine's terminal.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.exportSpans([], ctl);
    await port.exportMetrics([], ctl);
  },
});
