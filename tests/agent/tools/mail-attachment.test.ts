/**
 * OWN82 through the real tool: an invoice whose amount sits only in its PDF is read for a job's
 * worker, its words kept as a connector read (so its figure stands as a read's and can feed
 * `work-out`), and a file it cannot read is said as unread, never as nothing there. Made-up mail.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  bytes: Uint8Array | Error;
  read: string[];
  pdfText: string;
}

const state = vi.hoisted((): State => ({
  bytes: new Uint8Array(),
  read: [],
  pdfText: "",
}));

vi.mock("@agent/lib/google-workspace/client", () => ({
  withConnectedAccount: <T>(
    ..._args: Parameters<typeof Client.withConnectedAccount<T>>
  ) => {
    const execute = _args[4];
    const mail = {
      readAttachment: () =>
        state.bytes instanceof Error
          ? Promise.reject(state.bytes)
          : Promise.resolve(state.bytes),
    };
    const media = {
      checkPdf: () =>
        Promise.resolve({ pages: 1, text: state.pdfText, truncated: false }),
      extractText: () =>
        Promise.resolve({ kind: "document", text: "", truncated: false }),
    };
    // SAFETY: the tool reaches the stack's mail and media ports alone, and this answers both.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two ports it takes.
    const stack = { mail, media } as never;
    return execute(
      stack,
      { accessToken: "made-up" },
      {
        market: "au",
        signal: new AbortController().signal,
      }
    );
  },
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    read: string
  ) => {
    state.read.push(read);
    return Promise.resolve({ ...JSON.parse(read), evidence_id: "e1" });
  },
}));

const { mailAttachmentRead } = await import("@agent/tools/mail_attachment");

/** What the tool handed back, read as the one object it is. */
const handedBack = z.looseObject({});

async function run() {
  return handedBack.parse(
    await mailAttachmentRead.execute(
      { account: "google", messageId: "m-114", attachmentId: "att-1" },
      toolContextFor({ toolName: "mail-attachment-read" })
    )
  );
}

beforeEach(() => {
  state.read = [];
  state.pdfText =
    "Invoice 114, Harbour Print\nAmount due: A$4,200\nDue 12 December";
  state.bytes = new TextEncoder().encode("%PDF-1.7\n%made-up\n");
});

describe("one mail attachment's words, for a job's worker (OWN82)", () => {
  it("reads an invoice's PDF and keeps its words as a connector read", async () => {
    expect(await run()).toMatchObject({ evidence_id: "e1" });
    expect(state.read).toHaveLength(1);
    expect(state.read[0]).toContain("A$4,200");
  });

  it("says a file too large, gone, or of no form it reads as unread, and keeps nothing", async () => {
    state.bytes = new PortError("mail.too_large", "too big");
    expect(await run()).toEqual({ read: false, why: "too_large" });
    state.bytes = new PortError("connector.not_found", "gone");
    expect(await run()).toEqual({ read: false, why: "gone" });
    // A picture is no document: nothing reads its words.
    state.bytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(await run()).toEqual({ read: false, why: "unreadable" });
    // A PDF with no words in it, a scan, is unread too.
    state.bytes = new TextEncoder().encode("%PDF-1.7\n%made-up\n");
    state.pdfText = "  ";
    expect(await run()).toEqual({ read: false, why: "unreadable" });
    expect(state.read).toEqual([]);
  });
});
