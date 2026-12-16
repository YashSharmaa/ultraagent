/**
 * A file a site offers, such as a bill, a receipt or a menu (decision FN3, GAP-72): the press
 * that downloads it, the file kept in memory under a cap, sniffed from its bytes, read by the
 * document reader, and kept to go to them with the job's result. Its words are the site's and
 * reach the worker as untrusted data, so nothing is quoted from it that the reading did not show.
 * A press that commits them is never one: that is `browser_act`'s, asked about by name.
 */
import { registeredTool } from "../lib/tool-results";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { commitsByName } from "@core/browser/commit";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import { sniffMedia } from "@core/media/sniff";
import type { PageFile } from "@core/ports/browser";
import { asUntrustedData } from "@core/safety/untrusted";
import { scanForCards } from "@core/safety/card-guard";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import { keepMadeFile } from "@agent/lib/documents/files";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { screenedRead } from "@agent/lib/messaging/screen";
import { cleanRef } from "../lib/commit";
import { browserWork, heldByPerson } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { toolWords } from "@agent/lib/registry/define";

const downloadFileWords = toolWords("tool/download-file");

const inputSchema = z.object({
  session_id: z.string().trim().min(1).max(500),
  ref: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe(downloadFileWords.parameter("ref")),
});

type DownloadInput = z.infer<typeof inputSchema>;

/** How much of a downloaded file's words the worker reads, and how long the reader may take. */
const readChars = 6000;
const readMs = 8000;

/** A press that downloads is never one that commits; anything that would is refused unread. */
const downloadGate: ApprovalPolicy<DownloadInput> = async (context) => {
  const input = context.toolInput;
  if (!input?.session_id || !input.ref) return "not-applicable";
  try {
    // Where the browser stands, checked before the press is read (BW40).
    const { port, ctl } = await standingBrowser(context, input.session_id);
    const target = await port.target(
      input.session_id,
      { ref: cleanRef(input.ref) ?? input.ref },
      ctl
    );
    if (
      target &&
      commitsByName({
        role: target.role,
        name: target.name,
        path: target.path,
        search: target.search,
        nearText: target.nearText,
        goesTo: target.goesTo,
      })
    ) {
      return {
        type: "denied",
        reason:
          "That press would commit them, so it is not a download. Find the link or button that only downloads the file. Nothing was pressed.",
      };
    }
  } catch (cause) {
    if (heldByPerson(cause)) {
      return {
        type: "denied",
        reason: `${cause.message} Nothing was pressed.`,
      };
    }
  }
  return "not-applicable";
};

/** What the file is, from its bytes and only then its name: a document or a picture, or nothing. */
function documentKind(file: PageFile) {
  const sniffed = sniffMedia(file.bytes);
  const extension = file.name.toLowerCase().split(".").at(-1) ?? "";
  switch (sniffed.family) {
    case "pdf":
      return { format: "pdf", mediaType: "application/pdf" };
    case "image":
      return {
        format: sniffed.format,
        mediaType:
          sniffed.format === "jpeg" ? "image/jpeg" : `image/${sniffed.format}`,
      };
    case "text":
      return extension === "csv"
        ? { format: "csv", mediaType: "text/csv" }
        : extension === "ics"
          ? { format: "ics", mediaType: "text/calendar" }
          : { format: "txt", mediaType: "text/plain" };
    case "zip":
      return extension === "xlsx" || extension === "docx"
        ? { format: extension, mediaType: file.mediaType }
        : undefined;
    default:
      return undefined;
  }
}

export default registeredTool("tool/download-file", {
  inputSchema,
  approval: { request: downloadGate },
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything is pressed or read (BW40).
      const { port, ctl, stack, page } = await standingBrowser(
        context,
        input.session_id
      );
      const worker = taskWorkerIdentity(context.session.auth);
      const task = worker ? await readTask(db, worker.taskId) : undefined;
      if (!worker || !task) {
        return {
          downloaded: false,
          message: "Downloads are kept only for a job.",
        };
      }
      if (!port.download) {
        return {
          downloaded: false,
          message:
            "This browser cannot keep a download. Report the link to the file instead.",
        };
      }
      const ref = cleanRef(input.ref) ?? input.ref;
      const file = await port.download(input.session_id, ref, ctl);
      const kind = documentKind(file);
      if (!kind) {
        return {
          downloaded: false,
          message:
            "That download is not a document or a picture, so it was not kept. Nothing was sent to them.",
        };
      }
      // The site's words, read by our reader: a PDF's pages and words, a text file's words.
      let pages: number | undefined;
      let words = "";
      if (kind.format === "pdf") {
        const checked = await stack.media
          .checkPdf(
            { bytes: file.bytes, maxMs: readMs, maxTextChars: readChars },
            ctl
          )
          .catch(() => undefined);
        if (!checked) {
          return {
            downloaded: false,
            message:
              "The PDF the site sent does not open, so it was not kept. Report that.",
          };
        }
        pages = checked.pages;
        words = checked.text;
      } else if (kind.mediaType.startsWith("text/")) {
        words = new TextDecoder().decode(file.bytes.slice(0, readChars * 4));
      }
      // The content screen reads what the model will (WGD1): an attack in it is held back.
      const screened = await screenedRead(
        context,
        scanForCards(asUntrustedData(words.slice(0, readChars))).scrubbed,
        "document"
      );
      const reading = screened.text;
      const kept = await keepMadeFile({
        stack,
        ctl,
        conversationId: task.conversationId,
        userId: task.userId,
        market: task.market,
        taskId: worker.rootId,
        kind: "document",
        file: { ...file, mediaType: kind.mediaType, format: kind.format },
        title: file.name,
      });
      if (!kept) {
        return {
          downloaded: false,
          message: "The file could not be kept for the result just now.",
        };
      }
      const site = ownSiteOf(hostOfAddress(page.url) ?? "");
      const evidenceId = await recordEvidence(context, {
        kind: "file_readback",
        source: "download_file",
        // Words the screen could not read, or that no screen read here, reach the judge said to be
        // unchecked, as the worker is told them (SBD4); held words are their notice already.
        text: `${file.name}, downloaded from ${site || "the site"}${pages === undefined ? "" : `, ${String(pages)} pages`}\n${screened.status !== "injected" && screened.note !== undefined ? `${screened.note}\n` : ""}${reading}`,
      });
      return {
        downloaded: true,
        evidence_id: evidenceId,
        size_kb: Math.ceil(file.bytes.byteLength / 1024),
        pages,
        reads_untrusted: reading,
        note: "It goes to them with your result, as a file. Any claim about what is in it cites this evidence_id, and only what reads_untrusted shows.",
        screen: screened.note,
      };
    }),
});
