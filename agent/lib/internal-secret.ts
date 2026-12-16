import { createHash, timingSafeEqual } from "node:crypto";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/**
 * A host's own scheduler proves itself with this, and so does this server calling its own
 * internal routes on a host with no platform identity to show. With it unset, nobody can.
 */
export function holdsInternalSecret(request: Request) {
  const secret = readEnvironmentVariable("MESSAGING_SWEEP_SECRET");
  const given = request.headers.get("authorization");
  return (
    secret !== undefined &&
    given !== null &&
    timingSafeEqual(digest(given), digest(`Bearer ${secret}`))
  );
}
