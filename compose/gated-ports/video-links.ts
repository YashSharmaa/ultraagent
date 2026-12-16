import { notHandled } from "@core/ports/video-links";
import type { VideoLinkPort } from "@core/ports/video-links";
import type { PortGate } from "../gate";

/**
 * A shared video's page, read only where a market has `videoLinks` on (the feature is part of the
 * decision, as `imageGeneration` is for a picture), by the first adapter in the market's chain that
 * reads that address (decision AC4). An address no adapter reads ends the chain, which the caller
 * takes as "not a video link" and says nothing about.
 */
export function gatedVideoLinkPort(
  gate: PortGate
): Pick<VideoLinkPort, "read"> {
  return {
    read: (request, ctl) =>
      gate.call("video-links", { features: ["videoLinks"] }, ctl, (port) => {
        if (!port.handles(request.url)) throw notHandled(request.url);
        return port.read(request, ctl);
      }),
  };
}
