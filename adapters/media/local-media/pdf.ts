/**
 * Whether a PDF will really open. A model provider turns away a broken or locked PDF with
 * a 400, and the framework sends a session's files on every model call, so one such file
 * would fail every later turn of that session. A real parser asks the question first: on
 * every kind of PDF tried against the vendor, this and it gave the same answer, including
 * that a file with only an owner's password opens fine and one with a user's does not.
 *
 * It also reads every word it can find, because a model reads the same file whole.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type { CheckPdfRequest, CheckedPdf } from "@core/ports/media";
import {
  createWorkerGate,
  mediaWorkersAtOnce,
  resolvePackage,
  runInWorker,
} from "./worker";
import type { WorkerGate } from "./worker";

// Scripts in a font program are the classic way into PDF.js, so evaluation stays off.
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");

/** Words on a page, what a form holds on it, and what is written on its notes. */
async function wordsOn(page) {
  const { items } = await page.getTextContent();
  const annotations = await page.getAnnotations();
  return [
    items.map((item) => (item.str ?? "") + (item.hasEOL ? "\\n" : "")).join(""),
    ...annotations.flatMap(({ fieldValue, contents }) => [
      ...[fieldValue].flat().filter((value) => typeof value === "string"),
      typeof contents === "string" ? contents : "",
    ]),
  ].join("\\n");
}

/** What its properties say. A vendor can read those, and a person can type in them. */
async function propertiesOf(document) {
  const { info } = await document.getMetadata();
  return Object.values(info ?? {})
    .filter((value) => typeof value === "string")
    .join("\\n");
}

import(pathToFileURL(workerData.modulePath).href)
  .then(({ getDocumentProxy }) =>
    getDocumentProxy(workerData.bytes, {
      isEvalSupported: false,
      useSystemFonts: false,
      verbosity: 0,
    })
  )
  .then(async (document) => {
    let text = await propertiesOf(document);
    for (let number = 1; number <= document.numPages; number += 1) {
      text += "\\n" + (await wordsOn(await document.getPage(number)));
      if (text.length > workerData.maxTextChars) break;
    }
    parentPort.postMessage({
      pages: document.numPages,
      text: text.slice(0, workerData.maxTextChars),
      truncated: text.length > workerData.maxTextChars,
    });
  })
  .catch((cause) =>
    parentPort.postMessage({
      problem:
        cause && cause.name === "PasswordException" ? "locked" : "damaged",
    })
  );
`;

const answerSchema = z.object({
  pages: z.number().int().positive().optional(),
  text: z.string().optional(),
  truncated: z.boolean().optional(),
  problem: z.enum(["locked", "damaged"]).optional(),
});

/** One message can carry ten of these, and each holds its file twice over. */
const maxConcurrentChecks = 2;

/**
 * One per adapter instance, which is where its limit on concurrent checks lives; `workers` is the
 * process's one count of media workers of every kind (RLY56).
 */
export function createPdfChecker(
  workers: WorkerGate = createWorkerGate(mediaWorkersAtOnce)
) {
  const inTurn = createWorkerGate(maxConcurrentChecks);
  return (request: CheckPdfRequest, ctl: Ctl) =>
    inTurn(() => workers(() => checkPdfBytes(request, ctl)));
}

async function checkPdfBytes(
  request: CheckPdfRequest,
  ctl: Ctl
): Promise<CheckedPdf> {
  ctl.signal.throwIfAborted();
  const { pages, text, truncated, problem } = await runInWorker({
    source: workerSource,
    modulePath: resolvePackage("unpdf"),
    bytes: request.bytes,
    answer: answerSchema,
    maxMs: request.maxMs,
    data: { maxTextChars: request.maxTextChars },
    ctl,
  });
  if (pages !== undefined && text !== undefined) {
    return { pages, text, truncated: truncated === true };
  }
  if (problem === "locked") {
    throw new PortError(
      mediaFailureCodes.encrypted,
      "This PDF needs a password to open."
    );
  }
  throw new PortError(
    mediaFailureCodes.unreadable,
    "This PDF is damaged or incomplete."
  );
}
