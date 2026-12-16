/**
 * A file they sent in the chat, for a site the job is on (decision FN2). The framework staged it
 * into their conversation's own sandbox as `/workspace/.eve/attachments/<hash>/<name>`, the path
 * the coordinator saw it under and put in the assignment. It is read back from the market's blob
 * store under that session's prefix, and only when its bytes still hash to the folder it sits in,
 * so the file uploaded is the one they sent, byte for byte, and nothing a page or a model wrote.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { SessionContext } from "eve/context";
import { pageFileLimits } from "@core/ports/browser";
import type { PageFile } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { sniffMedia } from "@core/media/sniff";
import {
  attachmentPrefixOf,
  blobKeyForPath,
} from "@agent/lib/media/blob-sandbox";
import { jobScope } from "@agent/lib/compute/scope";
import { listOriginals, readOriginal } from "@agent/lib/media/originals";
import type { turnStack } from "@agent/lib/turn-stack";

const attachmentsRoot = "/workspace/.eve/attachments/";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/** Why their file could not be read, in words the worker can say or act on. */
export type TheirFileRefusal =
  | "not_theirs"
  | "gone"
  | "changed"
  | "too_big"
  | "not_a_document";

const refusalWords: Record<TheirFileRefusal, string> = {
  not_theirs:
    "That is not a file they sent in this conversation. Use the attached-file path the assignment gives, exactly.",
  gone: "That file is no longer kept. Report that they need to send it again.",
  changed:
    "That file is not the one they sent. Report that they need to send it again.",
  too_big: "That file is larger than 20 MB, which no page is given here.",
  not_a_document:
    "Only documents and pictures go into a site from here: a PDF, a picture, a text, CSV or office file.",
};

export function theirFileWords(refusal: TheirFileRefusal) {
  return refusalWords[refusal];
}

/** The path as the framework writes it, and nothing outside its attachments folder. */
export function attachmentPath(path: string) {
  const normalized = posix.normalize(path.trim());
  if (!normalized.startsWith(attachmentsRoot)) return undefined;
  const parts = normalized.slice(attachmentsRoot.length).split("/");
  const [hash, name] = parts;
  if (parts.length !== 2 || !hash || !name) return undefined;
  if (!/^[0-9a-f]{16}$/u.test(hash)) return undefined;
  return { path: normalized, hash, name };
}

/** What a file is, from its bytes. A site gets only a document or a picture from here. */
function mediaTypeOf(bytes: Uint8Array) {
  const sniffed = sniffMedia(bytes);
  switch (sniffed.family) {
    case "pdf":
      return "application/pdf";
    case "image":
      return sniffed.format === "jpeg"
        ? "image/jpeg"
        : `image/${sniffed.format}`;
    case "zip":
      return "application/zip";
    case "ole":
      return "application/octet-stream";
    case "text":
      return "text/plain";
    default:
      return undefined;
  }
}

/** The media type an office file's name gives it, once its bytes said it is a zip. */
function officeTypeOf(name: string) {
  const extension = name.toLowerCase().split(".").at(-1);
  if (extension === "docx") {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (extension === "xlsx") {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (extension === "pptx") {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  if (extension === "csv") return "text/csv";
  return undefined;
}

/**
 * Their file at that path, read back from their conversation's sandbox in the blob store, or why
 * not. The worker's own session is never where they sent it: their conversation's root session is.
 */
/**
 * The same file among their conversation's kept files (decision HX14), found through the job's own
 * row and never anything a model wrote: a browser job under a worker has the worker's session as
 * its root, which holds nothing of theirs (eve-integration F2). Kept only where code is on; a file
 * the framework staged as their own bytes (a PDF, a Word or Excel file) hashes the same either way.
 */
async function keptCopy(
  context: Pick<SessionContext, "session">,
  stack: Pick<Stack, "blob">,
  ctl: Ctl,
  hashStart: string
) {
  const scope = await jobScope(context.session.auth).catch(() => undefined);
  if (!scope) return undefined;
  const kept = await listOriginals(scope.conversationId, stack.blob, ctl).catch(
    () => []
  );
  const found = kept.find(
    (file) =>
      file.sha256.startsWith(hashStart) && file.bytes <= pageFileLimits.maxBytes
  );
  return found === undefined
    ? undefined
    : readOriginal(found, stack.blob, ctl).catch(() => undefined);
}

export async function readTheirFile(
  context: Pick<SessionContext, "session">,
  stack: Pick<Stack, "blob">,
  ctl: Ctl,
  path: string
): Promise<PageFile | { readonly refused: TheirFileRefusal }> {
  const at = attachmentPath(path);
  const root = context.session.parent?.rootSessionId;
  if (!at || !root) return { refused: "not_theirs" };
  const key = blobKeyForPath(attachmentPrefixOf(root), at.path);
  if (key === undefined) return { refused: "not_theirs" };
  const bytes =
    (await stack.blob.get(key, ctl).catch(() => undefined)) ??
    (await keptCopy(context, stack, ctl, at.hash));
  if (bytes === undefined) return { refused: "gone" };
  if (bytes.byteLength > pageFileLimits.maxBytes) return { refused: "too_big" };
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  if (hash !== at.hash) return { refused: "changed" };
  const sniffed = mediaTypeOf(bytes);
  const mediaType =
    sniffed === "application/zip" || sniffed === "text/plain"
      ? (officeTypeOf(at.name) ?? sniffed)
      : sniffed;
  if (mediaType === undefined || mediaType === "application/zip") {
    return { refused: "not_a_document" };
  }
  return { name: at.name, mediaType, bytes };
}
