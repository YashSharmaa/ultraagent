import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { mailGoogleDefinition } from "./definition";
import { PortError } from "@core/ports/common";
import { mimeParts } from "@tests/helpers/mime-parts";
import { rawMessage } from "./port";

const text = (value: string) => Buffer.from(value).toString("base64url");

const thread = {
  id: "t1",
  messages: [
    {
      id: "m1",
      threadId: "t1",
      labelIds: ["INBOX"],
      snippet: "lunch?",
      payload: {
        mimeType: "multipart/alternative",
        headers: [
          { name: "From", value: "Ana <ana@example.com>" },
          { name: "Subject", value: "lunch" },
          { name: "Message-ID", value: "<a1@example.com>" },
        ],
        parts: [
          { mimeType: "text/plain", body: { data: text("Lunch on Friday?") } },
          {
            mimeType: "application/pdf",
            filename: "menu.pdf",
            body: { attachmentId: "att1", size: 12 },
          },
        ],
      },
    },
  ],
};

function respond(request: { url: string; method: string }) {
  const { pathname } = new URL(request.url);
  if (pathname.endsWith("/messages")) {
    return Response.json({ messages: [{ id: "m1", threadId: "t1" }] });
  }
  if (pathname.endsWith("/messages/send")) {
    return Response.json({ id: "s1", threadId: "t1" });
  }
  if (pathname.includes("/threads/")) return Response.json(thread);
  return Response.json(thread.messages[0]);
}

const mail = {
  to: ["ana@example.com"],
  cc: [],
  bcc: [],
  subject: "Re: lunch",
  body: "Friday works.",
  threadId: "t1",
  inReplyTo: "<a1@example.com>",
  idempotencyId: "abc123",
};

describeAdapterContract("google-mail", {
  definition: mailGoogleDefinition,
  env: {
    GOOGLE_OAUTH_CLIENT_ID: "contract-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "gmail.googleapis.com",
  market: "us",
  respond,
  exercise: async (port, ctl) => {
    const access = { accessToken: "ya29.contract" };
    await port.search({ access, text: "lunch", maxResults: 5 }, ctl);
    await port.readThread({ access, threadId: "t1" }, ctl);
    await port.send({ access, mail }, ctl);
  },
});

describe("google-mail", () => {
  it("reads a thread's words and attachments, and sends a reply in the thread", async () => {
    const sent: { url: string; body: string }[] = [];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        sent.push({ url: request.url, body: await request.text() });
        return respond(request);
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const access = { accessToken: "a" };
    const read = await port.readThread({ access, threadId: "t1" }, ctl);
    expect(read.messages[0]?.body).toBe("Lunch on Friday?");
    expect(read.messages[0]?.attachments).toEqual([
      { attachmentId: "att1", filename: "menu.pdf", size: 12 },
    ]);
    await port.send({ access, mail }, ctl);
    const body = z
      .object({ raw: z.string(), threadId: z.string() })
      .parse(JSON.parse(sent.at(-1)?.body ?? "{}"));
    expect(body.threadId).toBe("t1");
    const raw = Buffer.from(body.raw, "base64url").toString("utf8");
    expect(raw).toContain("In-Reply-To: <a1@example.com>");
    expect(raw).toContain("To: ana@example.com");
  });

  it("reads their sent mail with Gmail's own in:sent, never twice (WA10)", async () => {
    const asked: string[] = [];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const request = new Request(input, init);
        asked.push(new URL(request.url).searchParams.get("q") ?? "");
        return Promise.resolve(respond(request));
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const access = { accessToken: "a" };
    await port.search({ access, text: "", folder: "sent", maxResults: 5 }, ctl);
    await port.search(
      { access, text: "in:sent to:ana", folder: "sent", maxResults: 5 },
      ctl
    );
    expect(asked.filter((q) => q !== "")).toEqual([
      "in:sent",
      "in:sent to:ana",
    ]);
  });

  it("lists below a moment with Gmail's own before:, in whole seconds (OWN79)", async () => {
    const asked: string[] = [];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const request = new Request(input, init);
        asked.push(new URL(request.url).searchParams.get("q") ?? "");
        return Promise.resolve(respond(request));
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    await port.search(
      {
        access: { accessToken: "a" },
        text: "",
        folder: "sent",
        maxResults: 5,
        before: 1_764_421_200_999,
      },
      ctl
    );
    expect(asked.filter((q) => q !== "")).toEqual([
      "in:sent before:1764421200",
    ]);
  });

  it("counts a bounce only from Gmail's own notice, as Gmail's own stamp proves it, never from a header anyone can write (OWN97)", async () => {
    const gmailOwn =
      "mx.google.com; dkim=pass header.i=@googlemail.com header.s=20230601 header.b=abc; spf=pass (google.com: domain of postmaster@mail-sor-f69.google.com designates 209.85.220.69 as permitted sender) smtp.helo=mail-sor-f69.google.com; dmarc=pass (p=QUARANTINE sp=QUARANTINE dis=NONE) header.from=googlemail.com";
    const bouncer = "Mail Delivery Subsystem <mailer-daemon@googlemail.com>";
    const notices = {
      // Gmail's own notice: counted.
      own: [
        { name: "Authentication-Results", value: gmailOwn },
        { name: "From", value: bouncer },
        { name: "X-Failed-Recipients", value: "avery@lumen.example" },
        { name: "In-Reply-To", value: "<sent-1@mail.gmail.example>" },
        {
          name: "References",
          value: "<sent-0@mail.gmail.example> <sent-1@mail.gmail.example>",
        },
      ],
      // Anyone's mail carrying the header: names nobody.
      anyone: [
        {
          name: "Authentication-Results",
          value:
            "mx.google.com; dkim=pass header.i=@trap.example; dmarc=pass header.from=trap.example",
        },
        { name: "From", value: "Trap <x@trap.example>" },
        { name: "X-Failed-Recipients", value: "avery@lumen.example" },
      ],
      // Gmail's address in From, with no proof stamped by Gmail: a sender's own header below.
      claimed: [
        {
          name: "Authentication-Results",
          value:
            "mx.google.com; dkim=none; spf=softfail smtp.mailfrom=trap.example; dmarc=fail header.from=googlemail.com",
        },
        {
          name: "Authentication-Results",
          value:
            "mx.google.com; dkim=pass header.i=@googlemail.com; dmarc=pass header.from=googlemail.com",
        },
        { name: "From", value: bouncer },
        { name: "X-Failed-Recipients", value: "avery@lumen.example" },
      ],
      // A domain of the sender's own that only begins with googlemail.com, signed as itself
      // (sb-fix-1, F15): every value is compared whole.
      lookalike: [
        {
          name: "Authentication-Results",
          value:
            "mx.google.com; dkim=pass header.i=@googlemail.com.evil-mail.net header.s=s1 header.b=AbC123; spf=pass smtp.mailfrom=evil-mail.net; dmarc=fail (p=NONE) header.from=googlemail.com",
        },
        { name: "From", value: bouncer },
        { name: "X-Failed-Recipients", value: "avery@lumen.example" },
      ],
      // Another server's stamp on top.
      relayed: [
        {
          name: "Authentication-Results",
          value: `mx.trap.example; ${gmailOwn.slice(15)}`,
        },
        { name: "From", value: bouncer },
        { name: "X-Failed-Recipients", value: "avery@lumen.example" },
      ],
    };
    const byId = new Map(Object.entries(notices));
    const asked: string[][] = [];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const url = new URL(new Request(input, init).url);
        if (url.pathname.endsWith("/messages")) {
          return Promise.resolve(
            Response.json({
              messages: Object.keys(notices).map((id) => ({
                id,
                threadId: id,
              })),
            })
          );
        }
        asked.push(url.searchParams.getAll("metadataHeaders"));
        const id = url.pathname.split("/").at(-1) ?? "";
        return Promise.resolve(
          Response.json({
            id,
            threadId: id,
            labelIds: ["INBOX"],
            payload: { headers: byId.get(id) ?? [] },
          })
        );
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const found = await port.search(
      {
        access: { accessToken: "a" },
        text: "",
        maxResults: 10,
        headersOnly: true,
      },
      ctl
    );
    expect(
      Object.fromEntries(found.map((message) => [message.id, message.bounced]))
    ).toEqual({
      own: ["avery@lumen.example"],
      anyone: undefined,
      claimed: undefined,
      lookalike: undefined,
      relayed: undefined,
    });
    // The messages Gmail's own notice answers, for the roster to hold against their sent mail.
    expect(found.find(({ id }) => id === "own")?.bounceRefersTo).toEqual([
      "<sent-1@mail.gmail.example>",
      "<sent-0@mail.gmail.example>",
    ]);
    expect(asked[0]).toContain("Authentication-Results");
  });

  it("keeps a header to one line and encodes a subject in any script", () => {
    const raw = Buffer.from(
      rawMessage({ ...mail, subject: "नमस्ते\r\nBcc: evil@example.com" }),
      "base64url"
    ).toString("utf8");
    expect(raw).not.toContain("\r\nBcc: evil@example.com");
    expect(raw).toMatch(/Subject: =\?UTF-8\?B\?/u);
  });

  it("sends a file with the mail, its bytes and name as they were made, beside the words (F93)", async () => {
    const sent: { url: string; body: string }[] = [];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        sent.push({ url: request.url, body: await request.text() });
        return respond(request);
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const pdf = new Uint8Array(
      Buffer.from("%PDF-1.7\nINV-2026-0007 total 41,300.00\n%%EOF")
    );
    await port.send(
      {
        access: { accessToken: "a" },
        mail: {
          ...mail,
          threadId: undefined,
          inReplyTo: undefined,
          subject: "Invoice INV-2026-0007: a reminder",
          body: "Hi Ana,\n\nA quick reminder.",
          attachments: [
            {
              filename: "INV-2026-0007.pdf",
              mediaType: "application/pdf",
              bytes: pdf,
            },
          ],
        },
      },
      ctl
    );
    const raw = Buffer.from(
      z.object({ raw: z.string() }).parse(JSON.parse(sent.at(-1)?.body ?? "{}"))
        .raw,
      "base64url"
    ).toString("utf8");
    const read = mimeParts(raw);
    expect(read.headers["content-type"]).toMatch(/^multipart\/mixed;/u);
    expect(read.headers.subject).toBe("Invoice INV-2026-0007: a reminder");
    expect(read.parts).toHaveLength(2);
    expect(read.parts[0]?.text).toBe("Hi Ana,\n\nA quick reminder.");
    expect(read.parts[1]?.headers["content-disposition"]).toBe(
      'attachment; filename="INV-2026-0007.pdf"'
    );
    expect(read.parts[1]?.headers["content-type"]).toBe(
      'application/pdf; name="INV-2026-0007.pdf"'
    );
    expect(
      Buffer.from(read.parts[1]?.bytes ?? []).equals(Buffer.from(pdf))
    ).toBe(true);
  });

  it("keeps a file's name from breaking its headers, and sends nothing past Gmail's size", () => {
    const raw = Buffer.from(
      rawMessage({
        ...mail,
        attachments: [
          {
            filename: 'bill"\r\nBcc: evil@example.com.pdf',
            mediaType: "application/pdf\r\nX: 1",
            bytes: new Uint8Array([1, 2, 3]),
          },
        ],
      }),
      "base64url"
    ).toString("utf8");
    expect(raw).not.toContain("\r\nBcc: evil@example.com");
    expect(mimeParts(raw).parts[1]?.headers["content-type"]).toBe(
      'application/octet-stream; name="bill_ Bcc: evil@example.com.pdf"'
    );
    expect(() =>
      rawMessage({
        ...mail,
        attachments: [
          {
            filename: "huge.pdf",
            mediaType: "application/pdf",
            bytes: new Uint8Array(21 * 1024 * 1024),
          },
        ],
      })
    ).toThrow(PortError);
  });
});

// RLY11: an attachment's answer is read no further than its limit written in base64.
describe("google-mail reading an attachment", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const access = { accessToken: "a" };
  const portAnswering = (bytes: number) => {
    const state = { pulled: 0 };
    const data = Buffer.alloc(bytes, 0x25).toString("base64url");
    const whole = new TextEncoder().encode(
      JSON.stringify({ attachmentId: "att1", size: bytes, data })
    );
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => {
        // Made only when asked: a stream pulls its first chunk as it is made.
        let at = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (at >= whole.byteLength) {
              controller.close();
              return;
            }
            const chunk = whole.subarray(at, at + 64 * 1024);
            at += chunk.byteLength;
            state.pulled = at;
            controller.enqueue(chunk);
          },
        });
        return Promise.resolve(new Response(body));
      },
    });
    const read = (maxBytes: number) =>
      port.readAttachment?.(
        { access, messageId: "m1", attachmentId: "att1", maxBytes },
        ctl
      );
    return { read, state };
  };

  it("reads one inside the limit whole", async () => {
    const { read } = portAnswering(300_000);
    expect((await read(300_000))?.byteLength).toBe(300_000);
  });

  it("refuses one past the limit without holding all of it first", async () => {
    const { read, state } = portAnswering(20 * 1024 * 1024);
    await expect(read(1024 * 1024)).rejects.toSatisfy(
      (error) => error instanceof PortError && error.code === "mail.too_large"
    );
    // Its base64 for 1 MB and the JSON around it, and one chunk more: never the 27 MB of base64.
    expect(state.pulled).toBeLessThan(2 * 1024 * 1024);
  });
});

/** One made-up message of `size` bytes of quoted text, as format=full gives it. */
function threadMessage(index: number, size: number) {
  return {
    id: `m${String(index)}`,
    threadId: "t1",
    internalDate: String(Date.UTC(2026, 10, 1) + index * 3_600_000),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "Made Up <made.up@example.com>" },
        { name: "Subject", value: "Re: the long one" },
      ],
      body: {
        data: Buffer.from(
          `Reply ${String(index)}. ${"quoted ".repeat(size / 7)}`
        ).toString("base64url"),
      },
    },
  };
}

// RLY55: a thread too long to read in one answer (a reply chain quoting every message before it)
// is read as its ids, then its newest 20 one at a time, never failed as too large.
describe("google-mail reading a long thread", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const access = { accessToken: "a" };
  const cap = 512 * 1024;
  it("reads its newest 20 one at a time where the whole thread is past the cap", async () => {
    const asked: string[] = [];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      vendorCalls: {
        inFlight: 4,
        attempts: 1,
        firstWaitMs: 0,
        longestWaitMs: 0,
        answerBytes: cap,
      },
      fetch: (input) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input)
        );
        asked.push(
          `${url.pathname.replace(/^.*\/users\/me/u, "")}${url.search}`
        );
        const format = url.searchParams.get("format");
        // Forty messages, each quoting about 40 KB: 1.6 MB whole, past the cap.
        if (url.pathname.endsWith("/threads/t1")) {
          return Promise.resolve(
            Response.json(
              format === "minimal"
                ? {
                    id: "t1",
                    messages: Array.from({ length: 40 }, (_, at) => ({
                      id: `m${String(at)}`,
                      threadId: "t1",
                    })),
                  }
                : {
                    id: "t1",
                    messages: Array.from({ length: 40 }, (_, at) =>
                      threadMessage(at, 40_000)
                    ),
                  }
            )
          );
        }
        const id = Number(/\/messages\/m(\d+)$/u.exec(url.pathname)?.[1]);
        return Promise.resolve(Response.json(threadMessage(id, 40_000)));
      },
    });
    const read = await port.readThread({ access, threadId: "t1" }, ctl);
    expect(read.messages.map(({ id }) => id)).toEqual(
      Array.from({ length: 20 }, (_, at) => `m${String(at + 20)}`)
    );
    expect(read.messages.at(-1)?.body).toContain("Reply 39.");
    expect(asked.slice(0, 2)).toEqual([
      "/threads/t1?format=full",
      "/threads/t1?format=minimal",
    ]);
    expect(asked).toHaveLength(22);
  });
});
