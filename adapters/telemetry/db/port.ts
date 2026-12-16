import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { TelemetryPort } from "@core/ports/telemetry";

/** Hands what it is given to this deployment's own database, through the sink compose gives it. */
export function createDbTelemetryPort(deps: AdapterDeps): TelemetryPort {
  const sink = () => {
    if (!deps.telemetrySink) {
      throw new PortError(
        "telemetry.no_sink",
        "This deployment gave the telemetry adapter nowhere to write."
      );
    }
    return deps.telemetrySink;
  };
  return {
    async exportSpans(spans) {
      await sink().writeSpans(spans);
    },
    async exportMetrics(points) {
      await sink().writeMetrics(points);
    },
  };
}
