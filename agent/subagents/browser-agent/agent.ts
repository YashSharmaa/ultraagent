import { defineDynamic } from "eve";
import { registeredAgent } from "@agent/lib/registry/definitions";
import { resolveModeValue } from "@agent/lib/mode";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { logicalRouteId } from "@core/ports/llm";

export default defineDynamic(async (context) => {
  const { market, correlationHash, traceId } = await resolveTurnRouting(
    context.session.auth
  );
  // Its description is its seed's as deployed (`agent/browser.description`).
  const worker = registeredAgent("agent/browser.description", {
    tool: false,
    // A dynamic subagent config must hold a string. This one names a route and a
    // market, and our default provider resolves it: there is no vendor name here.
    model: logicalRouteId("browserWorker", market, {
      subject: correlationHash,
      traceId,
    }),
    modelContextWindowTokens: 1_050_000,
    reasoning: "low",
    compaction: {
      threshold: 0.05,
    },
  });
  return resolveModeValue(context, {
    interactive: worker,
    "scheduled-worker": worker,
    "task-worker": worker,
  });
});
