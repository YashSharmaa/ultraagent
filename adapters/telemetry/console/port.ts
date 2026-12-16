import type { TelemetryPort } from "@core/ports/telemetry";

/** One line each. What it prints has already been through the allow-list. */
export function createConsoleTelemetryPort(): TelemetryPort {
  return {
    exportSpans(spans) {
      for (const span of spans) {
        console.info(
          `[span] ${span.traceId} ${span.name} ${String(Math.round(span.durationMs))}ms ${span.outcome} ${JSON.stringify(span.attributes)}`
        );
      }
      return Promise.resolve();
    },
    exportMetrics(points) {
      for (const point of points) {
        console.info(
          `[metric] ${point.name} ${String(point.value)} ${JSON.stringify(point.labels)}`
        );
      }
      return Promise.resolve();
    },
  };
}
