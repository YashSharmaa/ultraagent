/**
 * A file they sent, into a site's file field (decision FN2): a CV into a job form, a document
 * into a portal. The file is read back from their conversation by the path the assignment gives,
 * byte for byte (`lib/their-files.ts`), and goes only after their yes names the file and the site.
 * A button that would also submit or pay is refused here: the upload is one step, and anything
 * that commits them after it goes through `browser_act` and its own question.
 */
import { registeredTool } from "../lib/tool-results";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { commitsByName } from "@core/browser/commit";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import type { ElementTarget } from "@core/ports/browser";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { answeredHolding, cleanRef, holdForAnswer } from "../lib/commit";
import { browserWork, heldByPerson } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { readTheirFile, theirFileWords } from "../lib/their-files";
import { toolWords } from "@agent/lib/registry/define";

const uploadFileWords = toolWords("tool/upload-file");

const inputSchema = z.object({
  session_id: z.string().trim().min(1).max(500),
  ref: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe(uploadFileWords.parameter("ref")),
  file_path: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(uploadFileWords.parameter("file_path")),
  confirm: z
    .object({
      file: z.string().trim().min(1).max(200),
      site: z.string().trim().min(1).max(253),
    })
    .optional()
    .describe(uploadFileWords.parameter("confirm")),
});

type UploadInput = z.infer<typeof inputSchema>;

/**
 * The site an element is on, by its registrable name. A field inside a frame names both the page's
 * site and the frame's, which is the one that gets the file (cold audit 241).
 */
function siteOfTarget(target: ElementTarget) {
  const own = ownSiteOf(hostOfAddress(target.origin) ?? "");
  const top = ownSiteOf(hostOfAddress(target.topOrigin ?? target.origin) ?? "");
  return top === own ? top : `${top} (through ${own})`;
}

/**
 * Whether pressing this would also submit, pay, book or send, by its own name. A field itself (a
 * file input reads as a box) commits nothing by taking a file: only a button is read.
 */
function pressCommits(target: ElementTarget) {
  if (target.role === "textbox") return false;
  return commitsByName({
    role: target.role,
    name: target.name,
    path: target.path,
    search: target.search,
    nearText: target.nearText,
    goesTo: target.goesTo,
  });
}

/**
 * Asked every time, by the file's name and the site's: the site keeps a copy of what they sent.
 * The file and the site are read here, off their conversation and the page, and sent back to be
 * named, so a model's words never stand for either.
 */
const uploadGate: ApprovalPolicy<UploadInput> = async (context) => {
  const input = context.toolInput;
  if (!input?.session_id || !input.ref || !input.file_path) {
    return "user-approval";
  }
  try {
    // Where the browser stands, checked before the field is read (BW40).
    const { port, ctl, stack } = await standingBrowser(
      context,
      input.session_id
    );
    const target = await port.target(
      input.session_id,
      { ref: cleanRef(input.ref) ?? input.ref },
      ctl
    );
    if (!target?.enabled) {
      return {
        type: "denied",
        reason:
          "That ref is not on the page, or cannot be used. Read the page again. Nothing was uploaded.",
      };
    }
    if (pressCommits(target)) {
      return {
        type: "denied",
        reason:
          "That button would also submit or pay. Use the file field itself, or a button that only chooses the file. Nothing was uploaded.",
      };
    }
    const file = await readTheirFile(context, stack, ctl, input.file_path);
    if ("refused" in file) {
      return { type: "denied", reason: theirFileWords(file.refused) };
    }
    const site = siteOfTarget(target);
    if (input.confirm?.file !== file.name || input.confirm.site !== site) {
      return {
        type: "denied",
        reason: `Send this again with confirm: {"file": "${file.name}", "site": "${site}"}, so they are asked about that file and that site by name. Nothing was uploaded.`,
      };
    }
  } catch (cause) {
    if (heldByPerson(cause)) {
      return {
        type: "denied",
        reason: `${cause.message} Nothing was uploaded.`,
      };
    }
    return "user-approval";
  }
  // Asked by name: the browser is kept for their answer, as for a press (BA-HOLD-TIMEOUT, F05).
  await holdForAnswer(context, input.session_id);
  return "user-approval";
};

export default registeredTool("tool/upload-file", {
  inputSchema,
  approval: {
    request: uploadGate,
    prompt: ({ input }) =>
      input.confirm
        ? `Okay to upload "${input.confirm.file}" to ${input.confirm.site}? The site keeps a copy of it.`
        : "Okay to upload your file to this site?",
  },
  execute: (input, context) =>
    browserWork(async () => {
      await answeredHolding(context, input.session_id);
      // Where the browser stands, checked before anything of theirs goes in (BW40).
      const { port, ctl, stack } = await standingBrowser(
        context,
        input.session_id
      );
      const ref = cleanRef(input.ref) ?? input.ref;
      // Checked again here, whatever the approval saw: the page can move under a question.
      const target = await port.target(input.session_id, { ref }, ctl);
      if (!target?.enabled || pressCommits(target)) {
        return {
          uploaded: false,
          message:
            "The page changed since they were asked. Read it again. Nothing was uploaded.",
        };
      }
      const site = siteOfTarget(target);
      const file = await readTheirFile(context, stack, ctl, input.file_path);
      if ("refused" in file) {
        return { uploaded: false, message: theirFileWords(file.refused) };
      }
      if (input.confirm?.file !== file.name || input.confirm.site !== site) {
        return {
          uploaded: false,
          message:
            "That is not the file and site they said yes to. Nothing was uploaded.",
        };
      }
      if (!port.upload) {
        return {
          uploaded: false,
          message:
            "This browser cannot upload files. Report that they need to upload it themselves.",
        };
      }
      const outcome = await port.upload(
        input.session_id,
        { ref, files: [file] },
        ctl
      );
      const evidenceId = await recordEvidence(context, {
        kind: "tool_result",
        source: "upload_file",
        url: outcome.url,
        text: `Uploaded "${file.name}" (${String(Math.ceil(file.bytes.byteLength / 1024))} KB) to ${site} once, after they said yes. The form is not submitted yet.`,
      });
      return {
        uploaded: true,
        evidence_id: evidenceId,
        file: file.name,
        site,
        url: outcome.url,
        next: "Read the page to check the file shows as attached. The form is not submitted: press its Submit or Continue with browser_act, which asks about anything that commits them.",
      };
    }),
});
