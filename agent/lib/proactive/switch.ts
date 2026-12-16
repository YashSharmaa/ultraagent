/**
 * Where the agent may speak up on its own, and nudge someone who joined and went quiet. Both are
 * off unless a market's own block turns them on (deny by default), and a row can only turn them
 * off. Read on every use, so a kill reaches the next sweep.
 */
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";

export function helpIsOn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features.proactiveHelp === true;
}

export function nudgeIsOn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features.signupNudge === true;
}
