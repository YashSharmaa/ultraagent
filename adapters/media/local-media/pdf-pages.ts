/**
 * A scanned PDF's pages as pictures, for the page reader on this machine (F98). A scan is a page
 * that is one picture, so a page's picture is that picture itself, decoded from the file by PDF.js
 * (Apache-2.0, through unpdf, MIT, which we already ship for `checkPdf`) and saved by sharp
 * (Apache-2.0): no renderer draws the page, no script in it runs (evaluation off, as for
 * `checkPdf`), and nothing is fetched. A page whose largest picture is too small to be a scan, or
 * too large to decode safely, has none, and a page of text has none.
 *
 * Each page is read in a worker of its own, one after the other, so one page's pixels are in
 * memory at a time, under the worker's own heap limit: a hostile page fails, and the file with it.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type {
  PdfPagePicture,
  PdfPages,
  PdfPagesRequest,
} from "@core/ports/media";
import {
  createWorkerGate,
  mediaWorkersAtOnce,
  resolvePackage,
  runInWorker,
} from "./worker";
import type { WorkerGate } from "./worker";

/** A page's picture narrower or shorter than this is a logo or a stamp, not a scanned page. */
const minScanSide = 400;

const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");

import(pathToFileURL(workerData.modulePath).href)
  .then(async ({ getDocumentProxy, extractImages }) => {
    const document = await getDocumentProxy(workerData.bytes, {
      isEvalSupported: false,
      useSystemFonts: false,
      verbosity: 0,
    });
    const pages = document.numPages;
    if (workerData.page > pages) return parentPort.postMessage({ pages });
    const images = await extractImages(document, workerData.page);
    let best;
    for (const image of images) {
      const area = image.width * image.height;
      if (area > workerData.maxPixels) continue;
      if (image.width < workerData.minSide || image.height < workerData.minSide) continue;
      if (!best || area > best.width * best.height) best = image;
    }
    if (!best) return parentPort.postMessage({ pages });
    const data = new Uint8Array(best.data.buffer, best.data.byteOffset, best.data.byteLength);
    parentPort.postMessage({
      pages,
      width: best.width,
      height: best.height,
      channels: data.byteLength / (best.width * best.height),
      data,
    });
  })
  .catch((cause) =>
    parentPort.postMessage({
      problem: cause && cause.name === "PasswordException" ? "locked" : "damaged",
    })
  );
`;

const answerSchema = z.object({
  pages: z.number().int().positive().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  channels: z.union([z.literal(1), z.literal(3), z.literal(4)]).optional(),
  data: z.instanceof(Uint8Array).optional(),
  problem: z.enum(["locked", "damaged"]).optional(),
});

/** One file's pages at a time per adapter: each holds a page's pixels. */
const maxConcurrentFiles = 1;

async function loadSharp() {
  try {
    const loaded = await import("sharp");
    return loaded.default;
  } catch (cause) {
    throw new PortError(
      mediaFailureCodes.decoderMissing,
      "The image library would not load on this host.",
      { retryable: true, cause }
    );
  }
}

/**
 * One per adapter instance, which is where its limit on files at once lives; `workers` is the
 * process's one count of media workers of every kind (RLY56).
 */
export function createPdfPageReader(
  workers: WorkerGate = createWorkerGate(mediaWorkersAtOnce)
) {
  const inTurn = createWorkerGate(maxConcurrentFiles);
  return (request: PdfPagesRequest, ctl: Ctl) =>
    inTurn(() => workers(() => readPdfPages(request, ctl)));
}

async function readPdfPages(
  request: PdfPagesRequest,
  ctl: Ctl
): Promise<PdfPages> {
  ctl.signal.throwIfAborted();
  const sharp = await loadSharp();
  const modulePath = resolvePackage("unpdf");
  const started = Date.now();
  const pictures: PdfPagePicture[] = [];
  let pages = 1;
  /* oxlint-disable eslint/no-await-in-loop -- One page's pixels in memory at a time. */
  for (let page = 1; page <= Math.min(pages, request.maxPages); page += 1) {
    const left = request.maxMs - (Date.now() - started);
    if (left <= 0) {
      throw new PortError(
        mediaFailureCodes.timedOut,
        "Reading this file took too long."
      );
    }
    const answer = await runInWorker({
      source: workerSource,
      modulePath,
      bytes: request.bytes,
      answer: answerSchema,
      maxMs: left,
      data: { page, maxPixels: request.maxPixels, minSide: minScanSide },
      ctl,
    });
    if (answer.problem === "locked") {
      throw new PortError(
        mediaFailureCodes.encrypted,
        "This PDF needs a password to open."
      );
    }
    if (answer.problem !== undefined || answer.pages === undefined) {
      throw new PortError(
        mediaFailureCodes.unreadable,
        "This PDF is damaged or incomplete."
      );
    }
    ({ pages } = answer);
    const { width, height, channels, data } = answer;
    if (
      width === undefined ||
      height === undefined ||
      channels === undefined ||
      data === undefined ||
      data.byteLength !== width * height * channels
    ) {
      continue;
    }
    const saved = await sharp(data, { raw: { width, height, channels } })
      .resize({
        width: request.maxSide,
        height: request.maxSide,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 90 })
      .toBuffer({ resolveWithObject: true });
    pictures.push({
      page,
      bytes: new Uint8Array(saved.data),
      mediaType: "image/jpeg",
      width: saved.info.width,
      height: saved.info.height,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { pages, pictures };
}
