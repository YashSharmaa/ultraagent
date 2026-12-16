import type { AdapterDeps } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import { drawAlbumSheet } from "./album";
import { animationToVideoBytes } from "./animation";
import { createMadeFileInspector, extractDocumentText } from "./document";
import { createHeicDecoder } from "./heic";
import { normalizeImageBytes, rasterizeOwnSvg } from "./image";
import { createPdfChecker } from "./pdf";
import { createPdfPageReader } from "./pdf-pages";
import { transcodeAudioBytes } from "./transcode";
import { createWorkerGate, mediaWorkersAtOnce } from "./worker";
import { readVideoBytes } from "./video";

export function createLocalMediaPort(deps: AdapterDeps): MediaPort {
  // One count of media workers for the whole instance, the process's (RLY56): a decode, a PDF's
  // check, its pages and a made file's parser each wait for one of its places.
  const workers = createWorkerGate(mediaWorkersAtOnce);
  const decodeHeic = createHeicDecoder(workers);
  const checkPdf = createPdfChecker(workers);
  const pdfPages = createPdfPageReader(workers);
  const inspectFile = createMadeFileInspector(deps.now, workers);
  const transcoder = {
    binary: deps.env.FFMPEG_PATH ?? "ffmpeg",
    searchPath: deps.env.PATH,
  };
  return {
    normalizeImage: (request, ctl) =>
      normalizeImageBytes(request, decodeHeic, deps.now, ctl),
    transcodeAudio: (request, ctl) =>
      transcodeAudioBytes(request, transcoder, ctl),
    readVideo: (request, ctl) => readVideoBytes(request, transcoder, ctl),
    animationToVideo: (request, ctl) =>
      animationToVideoBytes(request, transcoder, ctl),
    drawSheet: (request, ctl) => drawAlbumSheet(request, ctl),
    extractText: (request, ctl) =>
      extractDocumentText(request, deps.now, ctl, checkPdf),
    checkPdf,
    pdfPages,
    inspectFile,
    rasterizeSvg: (request, ctl) => rasterizeOwnSvg(request, ctl),
  };
}
