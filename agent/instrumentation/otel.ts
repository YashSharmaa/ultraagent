import { otel } from "eve/instrumentation/otel";

export default otel({
  traceChannelRequests: true,
  // Spans carry timing and structure. A person's words never belong in a trace.
  tracePolicy: () => ({
    emit: true,
    recordInputs: false,
    recordOutputs: false,
  }),
});
