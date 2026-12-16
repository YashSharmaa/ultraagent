import type { GifsPort } from "@core/ports/gifs";
import type { PortGate } from "../gate";

/**
 * Reaction GIFs (decisions MCH6 and MCH7). Behind the `reactionGifs` feature, on for the founders
 * and off for testers (FD1); with no key set, nothing answers, and the tool says GIFs are not on.
 */
export function gatedGifsPort(gate: PortGate): GifsPort {
  return {
    search: (request, ctl) =>
      gate.call(
        "gifs",
        { features: ["reactionGifs"] },
        ctl,
        (port, _adapter, watched) => port.search(request, watched)
      ),
  };
}
