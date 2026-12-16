/**
 * Where monitors run, and the words they speak in. Off unless a market's own block turns
 * `features.monitors` on (deny by default), and a row can only turn it off. Read on every use, so a
 * kill reaches the next sweep and the next tool list (decision MN1).
 */
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { monitorCopySchema } from "@core/monitors/model";
import type { MonitorCopy } from "@core/monitors/model";
import { fillName } from "@core/turn/entry";

export function monitorsOn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features.monitors === true;
}

export function monitorCopyOf(plane: ControlPlane): MonitorCopy {
  return monitorCopySchema.parse(
    Object.fromEntries(
      Object.entries(plane.copy.monitors).map(([key, text]) => [
        key,
        fillName(plane, text),
      ])
    )
  );
}
