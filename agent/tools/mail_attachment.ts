/**
 * One mail attachment's words, read only, for a job's worker (decision OWN82): an invoice whose
 * amount sits only in its PDF was never read, so a pending total came out short and the gap was not
 * said. By the message and the attachment id a thread read handed over, on their Gmail or on our own
 * Microsoft grant; a PDF's words by our PDF reader, an Office file's by our document reader, a text
 * file as it is, and nothing else. Nothing is rendered or run, and its words are someone else's:
 * screened as mail and kept as a connector read, so a figure in it stands as any read's does and
 * can feed `work-out`. An Outlook held through the connection they made serves no file's bytes.
 */
import { z } from "zod";
import { attachmentText } from "@config/settings";
import { sniffMedia } from "@core/media/sniff";
import { PortError } from "@core/ports/common";
import { connectorTextShown } from "@core/safety/connector-text";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { toolWords } from "@agent/lib/registry/define";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import { resolveConnectedTools } from "@agent/lib/tool-scope";

const attachmentWords = toolWords("tool/mail-attachment-read");

/** Why no words came back, as a closed code the worker reads. */
type Unread = "too_large" | "gone" | "locked" | "unreadable" | "not_served";

export const mailAttachmentRead = registeredTool("tool/mail-attachment-read", {
  inputSchema: z.object({
    account: z
      .enum(["google", "microsoft"])
      .describe(attachmentWords.parameter("account")),
    messageId: z
      .string()
      .min(1)
      .max(400)
      .describe(attachmentWords.parameter("messageId")),
    attachmentId: z
      .string()
      .min(1)
      .max(1000)
      .describe(attachmentWords.parameter("attachmentId")),
  }),
  async execute(input, ctx) {
    const read = await withConnectedAccount(
      ctx,
      input.account,
      "mail",
      "mail.read",
      async (
        stack,
        access,
        ctl
      ): Promise<
        | { readonly text: string; readonly truncated: boolean }
        | { readonly unread: Unread }
      > => {
        if (!stack.mail.readAttachment) return { unread: "not_served" };
        let bytes: Uint8Array;
        try {
          bytes = await stack.mail.readAttachment(
            {
              access,
              messageId: input.messageId,
              attachmentId: input.attachmentId,
              maxBytes: attachmentText.maxBytes,
            },
            ctl
          );
        } catch (cause) {
          if (cause instanceof PortError && cause.code === "mail.too_large") {
            return { unread: "too_large" };
          }
          if (
            cause instanceof PortError &&
            cause.code === "connector.not_found"
          ) {
            return { unread: "gone" };
          }
          throw cause;
        }
        const family = sniffMedia(bytes).family;
        try {
          if (family === "pdf") {
            const checked = await stack.media.checkPdf(
              {
                bytes,
                maxMs: attachmentText.maxMs,
                maxTextChars: attachmentText.maxChars,
              },
              ctl
            );
            return { text: checked.text, truncated: checked.truncated };
          }
          if (family === "zip") {
            const extracted = await stack.media.extractText(
              {
                bytes,
                format: "zip",
                maxChars: attachmentText.maxChars,
                maxInflatedBytes: attachmentText.maxInflatedBytes,
                maxMs: attachmentText.maxMs,
              },
              ctl
            );
            return { text: extracted.text, truncated: extracted.truncated };
          }
          if (family === "text") {
            const extracted = await stack.media.extractText(
              {
                bytes,
                format: "text",
                maxChars: attachmentText.maxChars,
                maxInflatedBytes: attachmentText.maxInflatedBytes,
                maxMs: attachmentText.maxMs,
              },
              ctl
            );
            return { text: extracted.text, truncated: extracted.truncated };
          }
        } catch (cause) {
          if (cause instanceof PortError && cause.code === "media.encrypted") {
            return { unread: "locked" };
          }
          if (cause instanceof PortError && cause.code.startsWith("media.")) {
            return { unread: "unreadable" };
          }
          throw cause;
        }
        return { unread: "unreadable" };
      }
    );
    if ("unread" in read || read.text.trim() === "") {
      // Said as a gap in what was read, never as nothing there.
      return {
        read: false,
        why: "unread" in read ? read.unread : "unreadable",
      };
    }
    return asConnectorRead(
      ctx,
      JSON.stringify({
        attachment: { messageId: input.messageId },
        text: connectorTextShown(read.text, attachmentText.maxChars),
        truncated: read.truncated,
      }),
      { issued: [input.messageId, input.attachmentId] }
    );
  },
});

/** A job's worker alone, with their Gmail or our own Microsoft grant here (TOOL-OFFER.a). */
export default defineDynamic((context) =>
  resolveConnectedTools(context, ["google", "microsoft"], {
    "task-worker": { "mail-attachment-read": mailAttachmentRead },
  })
);
