import { PortError } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type { MediaPort } from "@core/ports/media";
import { bytesBucket } from "@core/telemetry/sanitize";
import type { PortGate } from "../gate";

/** An order of magnitude, so a span shows what was handled and is no fingerprint of it. */
function sized(request: { readonly bytes: Uint8Array }) {
  return { bytes_bucket: bytesBucket(request.bytes.byteLength) };
}

export function gatedMediaPort(gate: PortGate): MediaPort {
  return {
    normalizeImage: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        return port.normalizeImage(request, ctl);
      }),
    transcodeAudio: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        return port.transcodeAudio(request, ctl);
      }),
    // A GIF as a short MP4 for a channel with no GIF (MCH3). One that cannot encode video passes it
    // on, and none at all leaves the GIF to go as it is, for the channel to refuse or link.
    animationToVideo: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        if (!port.animationToVideo) {
          throw new PortError(
            mediaFailureCodes.unsupported,
            "This media adapter does not encode video.",
            { retryable: true }
          );
        }
        return port.animationToVideo(request, ctl);
      }),
    // An adapter that cannot open video passes it on to the next, and none is the typed error.
    readVideo: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        if (!port.readVideo) {
          throw new PortError(
            mediaFailureCodes.unsupported,
            "This media adapter does not open video.",
            { retryable: true }
          );
        }
        return port.readVideo(request, ctl);
      }),
    // An album as one picture (F91, SFC5). One that cannot draw it passes it on, and none at all
    // leaves each photo to go on its own.
    drawSheet: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note({
          bytes_bucket: bytesBucket(
            request.pictures.reduce(
              (sum, picture) => sum + picture.bytes.byteLength,
              0
            )
          ),
        });
        if (!port.drawSheet) {
          throw new PortError(
            mediaFailureCodes.unsupported,
            "This media adapter does not draw albums.",
            { retryable: true }
          );
        }
        return port.drawSheet(request, ctl);
      }),
    extractText: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        return port.extractText(request, ctl);
      }),
    checkPdf: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        return port.checkPdf(request, ctl);
      }),
    // A scanned PDF's pages as pictures, for the page reader on this machine (F98). An adapter
    // that cannot read them passes it on, and none at all leaves a scan to go as the file alone.
    pdfPages: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        if (!port.pdfPages) {
          throw new PortError(
            mediaFailureCodes.unsupported,
            "This media adapter does not read a PDF's pages.",
            { retryable: true }
          );
        }
        return port.pdfPages(request, ctl);
      }),
    // A file code made, read for what could run or reach out (HX16). An adapter that cannot read
    // made files passes it on, and none at all means nothing is handed back.
    inspectFile: (request, ctl) =>
      gate.call("media", {}, ctl, (port, _adapter, _watched, note) => {
        note(sized(request));
        if (!port.inspectFile) {
          throw new PortError(
            mediaFailureCodes.unsupported,
            "This media adapter does not read made files.",
            { retryable: true }
          );
        }
        return port.inspectFile(request, ctl);
      }),
    rasterizeSvg: (request, ctl) =>
      gate.call("media", {}, ctl, (port) => port.rasterizeSvg(request, ctl)),
  };
}
