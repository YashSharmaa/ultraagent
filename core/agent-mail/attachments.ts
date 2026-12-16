/**
 * The attachments of a forwarded mail that are read when it is filed (decision AM11): a PDF
 * invoice or e-ticket, or a Word file, a sheet or a text file, through the same document readers
 * and card guard a file sent in chat goes through. What a file is comes from its bytes, never its
 * name or type. A PDF that holds card details is deleted unread, as in chat, and a document's are
 * taken out. A picture is not read: a value read off a picture could not be checked against the
 * mail word for word, and every filed value is. Pure: the bytes come from the caller, and the
 * reading through `MediaPort`.
 */
import { mediaLimits } from "../media/limits";
import { sniffMedia } from "../media/sniff";
import type { InboundMailAttachment } from "../ports/agent-mail";
import { PortError } from "../ports/common";
import type { Ctl } from "../ports/common";
import { mediaFailureCodes } from "../ports/media";
import type { MediaPort } from "../ports/media";
import { scanForCards } from "../safety/card-guard";
import type { AttachmentWords } from "./filing";

export const attachmentLimits = {
  /** Read from one mail. A booking with its invoice and e-ticket is two. */
  perMail: 3,
  /** One attachment's bytes. A receipt or an e-ticket is far smaller. */
  maxBytes: 10 * 1024 * 1024,
  /** Of one attachment's words, what goes on to be filed. */
  maxChars: 6000,
} as const;

/** Types a sender's mail program writes for a document, or a name that says it is one. */
const documentType =
  /^(?:application\/(?:pdf|x-pdf|msword|vnd\.openxmlformats-officedocument\.[\w.-]+|vnd\.ms-excel|octet-stream)|text\/(?:plain|html|csv))$/u;
const documentName = /\.(?:pdf|docx|xlsx|txt|csv|html?)$/iu;

/**
 * Which attachments to read: files attached to the mail (not pictures drawn in its layout) that
 * say they are a document, of a size worth reading, PDFs first, three at most.
 */
export function attachmentsToRead(
  attachments: readonly InboundMailAttachment[]
) {
  return attachments
    .filter(
      (attachment) =>
        !attachment.inline &&
        attachment.size > 0 &&
        attachment.size <= attachmentLimits.maxBytes &&
        (documentType.test(attachment.contentType) ||
          documentName.test(attachment.filename))
    )
    .toSorted(
      (one, other) =>
        Number(other.contentType.includes("pdf")) -
        Number(one.contentType.includes("pdf"))
    )
    .slice(0, attachmentLimits.perMail);
}

/** Why one was not read. A closed set, safe for a metric. */
export type AttachmentSkip =
  | "card"
  | "picture"
  | "no_words"
  | "too_large"
  | "locked"
  | "unreadable"
  | "unsupported";

export type AttachmentReading =
  | { readonly outcome: "read"; readonly words: AttachmentWords }
  | { readonly outcome: "skipped"; readonly reason: AttachmentSkip };

const skipped = (reason: AttachmentSkip): AttachmentReading => ({
  outcome: "skipped",
  reason,
});

async function readPdf(
  bytes: Uint8Array,
  media: Pick<MediaPort, "checkPdf">,
  ctl: Ctl
): Promise<AttachmentReading> {
  const checked = await media.checkPdf(
    {
      bytes,
      maxMs: mediaLimits.pdf.checkMs,
      maxTextChars: mediaLimits.pdf.maxScannedChars,
    },
    ctl
  );
  if (checked.truncated) return skipped("too_large");
  // As in chat: a PDF with card details in it is deleted before anything reads it.
  if (scanForCards(checked.text).verdict === "card") return skipped("card");
  const text = checked.text.trim();
  // A scan has pictures of words, which nothing here reads, so it has nothing to ground on.
  if (text === "") return skipped("no_words");
  return {
    outcome: "read",
    words: { kind: "pdf", text: text.slice(0, attachmentLimits.maxChars) },
  };
}

async function readDocument(
  bytes: Uint8Array,
  format: "zip" | "text" | "html",
  media: Pick<MediaPort, "extractText">,
  ctl: Ctl
): Promise<AttachmentReading> {
  const { document: limits } = mediaLimits;
  const extracted = await media.extractText(
    {
      bytes,
      format,
      maxChars: limits.maxExtractedChars,
      maxInflatedBytes: limits.maxInflatedBytes,
      maxMs: limits.maxMs,
    },
    ctl
  );
  // As in chat: a document keeps its words with any card details taken out.
  const text = scanForCards(extracted.text).scrubbed.trim();
  if (text === "") return skipped("no_words");
  return {
    outcome: "read",
    words: { kind: "document", text: text.slice(0, attachmentLimits.maxChars) },
  };
}

/** One attachment's words, from its bytes, or why there are none. Never throws for a bad file. */
export async function readAttachment(
  bytes: Uint8Array,
  media: Pick<MediaPort, "checkPdf" | "extractText">,
  ctl: Ctl
): Promise<AttachmentReading> {
  if (bytes.byteLength > attachmentLimits.maxBytes) return skipped("too_large");
  const sniffed = sniffMedia(bytes);
  try {
    switch (sniffed.family) {
      case "pdf":
        return await readPdf(bytes, media, ctl);
      case "zip":
      case "html":
      case "text":
        return await readDocument(bytes, sniffed.family, media, ctl);
      case "image":
      case "svg":
        return skipped("picture");
      default:
        return skipped("unsupported");
    }
  } catch (cause) {
    const code = cause instanceof PortError ? cause.code : undefined;
    if (code === mediaFailureCodes.encrypted) return skipped("locked");
    if (code === mediaFailureCodes.tooLarge) return skipped("too_large");
    if (code === mediaFailureCodes.unsupported) return skipped("unsupported");
    return skipped("unreadable");
  }
}
