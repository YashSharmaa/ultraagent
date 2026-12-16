import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { ImagePort } from "@core/ports/image";
import type { PortGate } from "../gate";
import { markAsGenerated } from "./marking";

/**
 * A picture only where a market has `imageGeneration` on, which it is nowhere by default: the
 * feature is part of the decision, so turning it off reaches the wire. Whatever an adapter hands
 * back is marked here as generated, so no picture leaves this port without its mark.
 */
export function gatedImagePort(gate: PortGate): ImagePort {
  return {
    generate: (request, ctl) =>
      gate.call(
        "image",
        { features: ["imageGeneration"] },
        ctl,
        async (port, _adapter, watched) => {
          const picture = await port.generate(request, watched);
          const marked = markAsGenerated(picture.bytes);
          if (!marked) {
            throw new PortError(
              "image.unmarkable",
              "The picture came back in a form that cannot be marked as generated."
            );
          }
          return { ...picture, bytes: marked };
        }
      ),
    // An edit of their own photo is a made picture too, marked the same way, and only where a
    // market has both pictures and edits on (decision FI9).
    edit: (request, ctl) =>
      gate.call(
        "image",
        { features: ["imageGeneration", "imageEdits"] },
        ctl,
        async (port, adapter, watched) => {
          if (port.edit === undefined) {
            throw new PortUnsupportedError(adapter, "editing a photo");
          }
          const picture = await port.edit(request, watched);
          const marked = markAsGenerated(picture.bytes);
          if (!marked) {
            throw new PortError(
              "image.unmarkable",
              "The picture came back in a form that cannot be marked as generated."
            );
          }
          return { ...picture, bytes: marked };
        }
      ),
  };
}
