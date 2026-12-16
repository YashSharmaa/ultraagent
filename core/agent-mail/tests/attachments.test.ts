import { describe, expect, it } from "vitest";
import { PortError } from "../../ports/common";
import type { MediaPort } from "../../ports/media";
import {
  attachmentLimits,
  attachmentsToRead,
  readAttachment,
} from "../attachments";

const ctl = { market: "us", signal: new AbortController().signal };
const bytes = (text: string) => new TextEncoder().encode(text);

/** A media port that says what a PDF or a document holds, as the real readers would. */
function media(said: {
  readonly pdf?: string;
  readonly document?: string;
  readonly fails?: string;
}): Pick<MediaPort, "checkPdf" | "extractText"> {
  return {
    checkPdf: () =>
      said.fails
        ? Promise.reject(new PortError(said.fails, "no"))
        : Promise.resolve({ pages: 1, text: said.pdf ?? "", truncated: false }),
    extractText: () =>
      Promise.resolve({
        kind: "docx",
        text: said.document ?? "",
        truncated: false,
      }),
  };
}

/** An attachment as the vendor lists it. */
function attached(
  id: string,
  contentType: string,
  size = 1000,
  inline = false,
  filename = `${id}.bin`
) {
  return { id, filename, contentType, size, inline };
}

describe("attachmentsToRead", () => {
  it("reads documents attached to the mail, PDFs first, three at most", () => {
    const chosen = attachmentsToRead([
      attached("logo", "image/png", 10, true),
      attached("photo", "image/jpeg"),
      attached(
        "lease",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ),
      attached(
        "ticket",
        "application/octet-stream",
        1000,
        false,
        "e-ticket.PDF"
      ),
      attached("invoice", "application/pdf"),
      attached("huge", "application/pdf", attachmentLimits.maxBytes + 1),
      attached("notes", "text/plain"),
    ]);
    expect(chosen.map((each) => each.id)).toEqual([
      "invoice",
      "lease",
      "ticket",
    ]);
  });
});

describe("readAttachment", () => {
  it("reads a PDF's words through the media port", async () => {
    await expect(
      readAttachment(
        bytes("%PDF-1.4 x"),
        media({ pdf: "Amount due: 42.50" }),
        ctl
      )
    ).resolves.toEqual({
      outcome: "read",
      words: { kind: "pdf", text: "Amount due: 42.50" },
    });
  });

  it("deletes a PDF with card details unread, and takes them out of a document", async () => {
    const card = "Paid with 4242 4242 4242 4242, total 12.00";
    await expect(
      readAttachment(bytes("%PDF-1.4 x"), media({ pdf: card }), ctl)
    ).resolves.toEqual({ outcome: "skipped", reason: "card" });
    const document = await readAttachment(
      bytes("PK\u0003\u0004 x"),
      media({ document: card }),
      ctl
    );
    expect(document.outcome).toBe("read");
    expect(JSON.stringify(document)).not.toContain("4242 4242 4242 4242");
  });

  it("reads no picture, no scan without words and no locked file, and says why", async () => {
    await expect(
      readAttachment(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), media({}), ctl)
    ).resolves.toEqual({ outcome: "skipped", reason: "picture" });
    await expect(
      readAttachment(bytes("%PDF-1.4 x"), media({ pdf: "   " }), ctl)
    ).resolves.toEqual({ outcome: "skipped", reason: "no_words" });
    await expect(
      readAttachment(
        bytes("%PDF-1.4 x"),
        media({ fails: "media.encrypted" }),
        ctl
      )
    ).resolves.toEqual({ outcome: "skipped", reason: "locked" });
  });
});
