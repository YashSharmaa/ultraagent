/**
 * Where automations run, and the words they speak in (decision AT1). Off unless a market's own
 * block turns `features.automations` on (deny by default), on for the founders at `internal` like
 * every feature there (FD1), and a row can only turn it off. Read on every use, so a kill reaches
 * the next sweep, the next tap and the next tool list.
 */
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { automationCopySchema } from "@core/automations/copy";
import type { AutomationCopy } from "@core/automations/copy";
import { fillName } from "@core/turn/entry";

export function automationsOn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features.automations === true;
}

export function automationCopyOf(plane: ControlPlane): AutomationCopy {
  return automationCopySchema.parse(
    Object.fromEntries(
      Object.entries(plane.copy.automations).map(([key, text]) => [
        key,
        fillName(plane, text),
      ])
    )
  );
}
