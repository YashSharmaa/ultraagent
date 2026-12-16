import type { AgeAssurancePort } from "@core/ports/age";
import type { PortGate } from "../gate";

/**
 * The first method a market takes. A method it does not take is off in the decision itself, so
 * asking for an age where nothing can establish one reads as an empty chain, and the caller
 * treats that as nothing being established, which is what it is.
 */
export function gatedAgePort(gate: PortGate): AgeAssurancePort {
  return {
    start: (request, ctl) =>
      gate.call("age", { span: "none" }, ctl, (port, _adapter, watched) =>
        port.start(request, watched)
      ),
    read: (answer, ctl) =>
      gate.call("age", { span: "none" }, ctl, (port, _adapter, watched) =>
        port.read(answer, watched)
      ),
  };
}
