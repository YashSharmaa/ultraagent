import type { JsonObject } from "eve/events";
import { otelIntegration } from "eve/instrumentation/otel";
import { turnAttributes } from "@agent/lib/messaging/attributes";

// Tags each model-call span with the request ID that agent/hooks/evlog.ts puts
// on the turn's wide event, so traces and wide events correlate: the turn's own
// trace id, never the session's, which a kept log would hold for 180 days
// (observability plan 3.11, A4). evlog's own evlogRuntimeContext depends on its
// v26 hook state, which eve 1.0 never fills.
export default otelIntegration({
  runtimeContext({ session }): JsonObject {
    const traceId = turnAttributes(session.auth)?.traceId;
    return traceId === undefined ? {} : { "evlog.request_id": traceId };
  },
});
