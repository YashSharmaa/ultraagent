import { defineInstrumentation } from "eve/instrumentation";
import {
  bootControlPlane,
  checkFlowRouteShut,
  productionComposition,
} from "@compose/production";
import { installGuardedDefaultProvider } from "@agent/lib/default-provider";
import { promptCacheKey } from "@agent/lib/messaging/prompt-version";
import { errorTagOf } from "@core/telemetry/sanitize";

// Instrumentation modules load before any model call, and only at runtime.
installGuardedDefaultProvider();

// This server is the one that takes webhooks. If it cannot know what is switched off, or
// a live market cannot be served, it must not stay up looking healthy.
bootControlPlane({ promptVersion: promptCacheKey }).catch((cause: unknown) => {
  // A code only: a refusal from the database would print the failed query's parameters (F54,
  // SFC4). What the plane found wrong is said by `bootControlPlane`'s own lines before this.
  console.error(`control plane: refusing to serve: ${errorTagOf(cause)}`);
  void productionComposition.flushDecisions().finally(() => {
    process.exit(1);
  });
});

// Behind the boot, because it needs this server to be listening.
void checkFlowRouteShut();

export default defineInstrumentation({ events: {} });
