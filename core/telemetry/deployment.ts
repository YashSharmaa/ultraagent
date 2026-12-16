/**
 * Which adapters a deployment-level port may use. Checkpoints and telemetry are about the
 * deployment rather than a person, so a market being off or a person being off a list does
 * not count against an adapter. Its own declaration does, and so does a kill switch: nothing
 * goes anywhere a market's data policy refuses.
 */
import { chainCandidates, decide, ownEntry } from "../control-plane/decide";
import type { PolicyWorld } from "../control-plane/decide";
import type { DecisionReason, PortId } from "../control-plane/types";

function passesApartFromStatus(reasons: readonly DecisionReason[]) {
  return reasons.every((reason) => reason.step === "market");
}

function listedAnywhere(world: PolicyWorld, port: PortId) {
  const listed: string[] = [];
  for (const [market, config] of Object.entries(world.plane.markets)) {
    if (config.devOnly && world.production) continue;
    for (const { adapter } of chainCandidates(world.plane, market, port)) {
      if (!listed.includes(adapter)) listed.push(adapter);
    }
  }
  return listed;
}

/** This adapter, for what concerns this market. */
export function adapterServesMarket(
  world: PolicyWorld,
  port: PortId,
  adapter: string,
  market: string
) {
  if (ownEntry(world.plane.markets, market) === undefined) return false;
  const decision = decide(world, {
    market,
    port,
    adapter,
    betaAllowlisted: true,
    internalSubject: true,
  });
  return (
    decision.outcome === "allow" || passesApartFromStatus(decision.reasons)
  );
}

/**
 * What can serve this deployment, in the order the markets list them. One that some market's
 * policy refuses can still serve the others: a caller that holds a market's data asks
 * `adapterServesMarket` for that market.
 */
export function deploymentAdapters(world: PolicyWorld, port: PortId) {
  return listedAnywhere(world, port).filter((adapter) =>
    Object.entries(world.plane.markets).some(
      ([market, config]) =>
        !(config.devOnly && world.production) &&
        adapterServesMarket(world, port, adapter, market)
    )
  );
}

/**
 * Whether this adapter may hold what concerns no market at all, such as a span from before
 * anyone's market was known. Only something inside the cell may.
 */
export function adapterHoldsUnmarketed(world: PolicyWorld, adapter: string) {
  const handling = world.catalog.get(adapter)?.handling;
  return (
    handling?.vendor.kind === "first-party" &&
    handling.processing.geo === "CELL" &&
    handling.processing.enforcement === "endpoint-bound"
  );
}
