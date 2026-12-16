import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError } from "@core/ports/common";
import {
  everyMailCall,
  graphMail,
  recordingFetch,
  recordingRelay,
} from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import {
  outlookMailDefinition,
  outlookMailRelayDefinition,
} from "./definition";

const message = {
  id: "AAMk1",
  conversationId: "conv-1",
  from: { emailAddress: { name: "Ana", address: "ana@example.com" } },
  toRecipients: [{ emailAddress: { address: "me@example.com" } }],
  subject: "lunch",
  receivedDateTime: "2026-11-08T10:00:00Z",
  internetMessageId: "<a1@example.com>",
  bodyPreview: "Lunch on Friday?",
  categories: [],
  isRead: false,
  isDraft: false,
  flag: { flagStatus: "notFlagged" },
  hasAttachments: true,
  body: { contentType: "text", content: "Lunch on Friday?" },
};

/**
 * Graph as the adapter sees it: a mailbox with one thread and nothing yet sent under a key, and
 * the files added to a draft by `POST /messages/{id}/attachments`, as Graph keeps them (F93).
 */
function graph(state: {
  sentUnderKey: boolean;
  /** A draft an earlier try left under the key, with the files it already holds. */
  draftUnderKey?: readonly string[];
  attached?: {
    draft: string;
    name: string;
    contentType: string;
    bytes: string;
  }[];
}) {
  return (request: { url: string; method: string; body?: string }) => {
    const url = new URL(request.url);
    const path = url.pathname.replace("/v1.0/me", "");
    const filter = url.searchParams.get("$filter") ?? "";
    if (
      path === "/messages" &&
      filter.startsWith("singleValueExtendedProperties")
    ) {
      return Response.json({
        value: state.sentUnderKey
          ? [{ id: "SENT1", conversationId: "conv-1", isDraft: false }]
          : state.draftUnderKey
            ? [{ id: "DRAFT0", conversationId: "conv-1", isDraft: true }]
            : [],
      });
    }
    const files = /^\/messages\/([^/]+)\/attachments$/u.exec(path);
    if (files && request.method === "POST") {
      const file = z
        .object({
          "@odata.type": z.literal("#microsoft.graph.fileAttachment"),
          name: z.string(),
          contentType: z.string(),
          contentBytes: z.string(),
        })
        .parse(JSON.parse(request.body ?? "{}"));
      state.attached?.push({
        draft: files[1] ?? "",
        name: file.name,
        contentType: file.contentType,
        bytes: file.contentBytes,
      });
      return Response.json({ id: `att-${file.name}` }, { status: 201 });
    }
    if (files && (files[1] === "DRAFT1" || files[1] === "DRAFT0")) {
      return Response.json({
        value: [
          ...(files[1] === "DRAFT0" ? (state.draftUnderKey ?? []) : []),
          ...(state.attached ?? [])
            .filter(({ draft }) => draft === files[1])
            .map(({ name }) => name),
        ].map((name) => ({ id: `att-${name}`, name })),
      });
    }
    if (path === "/messages" && request.method === "GET") {
      return Response.json({ value: [message] });
    }
    if (path.endsWith("/attachments")) {
      return Response.json({
        value: [{ id: "att1", name: "menu.pdf", size: 12 }],
      });
    }
    if (path.endsWith("/createReply")) {
      return Response.json({ id: "DRAFT1", conversationId: "conv-1" });
    }
    if (path.endsWith("/send")) return new Response(null, { status: 202 });
    if (path.endsWith("/move")) return Response.json({ id: "moved" });
    return Response.json({ id: "DRAFT1", conversationId: "conv-1" });
  };
}

const mail = {
  to: ["ana@example.com"],
  cc: [],
  bcc: [],
  subject: "Re: lunch",
  body: "Friday works.",
  threadId: "conv-1",
  inReplyTo: "<a1@example.com>",
  idempotencyId: "abc123",
};

const access = { accessToken: "eyJ.contract", provider: "microsoft" as const };

describeAdapterContract("outlook-mail", {
  definition: outlookMailDefinition,
  env: {
    MICROSOFT_OAUTH_CLIENT_ID: "contract-client",
    MICROSOFT_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "graph.microsoft.com",
  market: "us",
  respond: graph({ sentUnderKey: false }),
  exercise: async (port, ctl) => {
    await port.search({ access, text: "lunch", maxResults: 5 }, ctl);
    await port.readThread({ access, threadId: "conv-1" }, ctl);
    await port.organize(
      { access, messageIds: ["AAMk1"], action: "archive" },
      ctl
    );
    await port.send({ access, mail }, ctl);
  },
});

describe("outlook-mail", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portWith = (state: Parameters<typeof graph>[0]) => {
    const sent: {
      url: string;
      method: string;
      body: string;
      prefer: string | null;
    }[] = [];
    const respond = graph(state);
    const port = outlookMailDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const entry = {
          url: request.url,
          method: request.method,
          body: await request.text(),
          prefer: request.headers.get("prefer"),
        };
        sent.push(entry);
        return respond(entry);
      },
    });
    return { port, sent };
  };

  it("reads a conversation as text, with its attachments and Outlook's flags as labels", async () => {
    const { port, sent } = portWith({ sentUnderKey: false });
    const thread = await port.readThread({ access, threadId: "conv-1" }, ctl);
    expect(thread.messages[0]?.body).toBe("Lunch on Friday?");
    expect(thread.messages[0]?.from).toBe("Ana <ana@example.com>");
    expect(thread.messages[0]?.labels).toEqual(["UNREAD"]);
    expect(thread.messages[0]?.attachments).toEqual([
      { attachmentId: "att1", filename: "menu.pdf", size: 12 },
    ]);
    expect(sent[0]?.prefer).toContain('outlook.body-content-type="text"');
    expect(new URL(sent[0]?.url ?? "").searchParams.get("$filter")).toBe(
      "conversationId eq 'conv-1'"
    );
  });

  it("searches a phrase with no quote that could end it, and lists the inbox when asked for nothing", async () => {
    const { port, sent } = portWith({ sentUnderKey: false });
    await port.search(
      { access, text: 'lunch" OR from:boss', maxResults: 3 },
      ctl
    );
    expect(new URL(sent[0]?.url ?? "").searchParams.get("$search")).toBe(
      '"lunch  OR from:boss"'
    );
    await port.search({ access, text: " ", maxResults: 3 }, ctl);
    expect(new URL(sent[1]?.url ?? "").pathname).toBe(
      "/v1.0/me/mailFolders/inbox/messages"
    );
  });

  it("reads their sent mail from Outlook's own sent folder, newest sent first (WA10)", async () => {
    const { port, sent } = portWith({ sentUnderKey: false });
    await port.search(
      { access, text: "", folder: "sent", maxResults: 50 },
      ctl
    );
    const url = new URL(sent[0]?.url ?? "");
    expect(url.pathname).toBe("/v1.0/me/mailFolders/sentitems/messages");
    expect(url.searchParams.get("$orderby")).toBe("sentDateTime desc");
    expect(url.searchParams.get("$top")).toBe("50");
  });

  it("lists below a moment by the field it orders by, and refuses one beside a phrase (OWN79)", async () => {
    const { port, sent } = portWith({ sentUnderKey: false });
    const before = Date.parse("2026-06-01T00:00:00Z");
    await port.search(
      { access, text: "", folder: "sent", maxResults: 1000, before },
      ctl
    );
    await port.search({ access, text: "", maxResults: 1000, before }, ctl);
    const [mine, theirs] = sent.map(({ url }) => new URL(url));
    expect(mine?.searchParams.get("$filter")).toBe(
      "sentDateTime lt 2026-06-01T00:00:00.000Z"
    );
    expect(mine?.searchParams.get("$orderby")).toBe("sentDateTime desc");
    expect(theirs?.searchParams.get("$filter")).toBe(
      "receivedDateTime lt 2026-06-01T00:00:00.000Z"
    );
    await expect(
      port.search({ access, text: "lunch", maxResults: 5, before }, ctl)
    ).rejects.toMatchObject({ code: "connector.invalid" });
  });

  it("keeps a sent message's place by when it was sent, the field its listing pages by (OWN99)", async () => {
    const urls: string[] = [];
    const port = outlookMailDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        urls.push(request.url);
        return Response.json({
          value: [
            {
              id: "S1",
              conversationId: "conv-9",
              from: { emailAddress: { address: "me@example.com" } },
              toRecipients: [{ emailAddress: { address: "ana@example.com" } }],
              receivedDateTime: "2026-06-01T10:05:00Z",
              sentDateTime: "2026-06-01T09:00:00Z",
            },
          ],
        });
      },
    });
    const before = Date.parse("2026-06-02T00:00:00Z");
    const [mine] = await port.search(
      {
        access,
        text: "",
        folder: "sent",
        maxResults: 1000,
        headersOnly: true,
        before,
      },
      ctl
    );
    const url = new URL(urls[0] ?? "");
    expect(url.searchParams.get("$select")).toContain("sentDateTime");
    expect(url.searchParams.get("$orderby")).toBe("sentDateTime desc");
    expect(mine?.date).toBe("2026-06-01T09:00:00Z");
    const [theirs] = await port.search(
      { access, text: "", maxResults: 1000, headersOnly: true, before },
      ctl
    );
    expect(theirs?.date).toBe("2026-06-01T10:05:00Z");
  });

  it("replies in its conversation, carries the approval's key, and sends it once", async () => {
    const { port, sent } = portWith({ sentUnderKey: false });
    const result = await port.send({ access, mail }, ctl);
    expect(result).toEqual({ id: "DRAFT1", threadId: "conv-1" });
    expect(sent.some(({ url }) => url.endsWith("/AAMk1/createReply"))).toBe(
      true
    );
    const patched = sent.find(({ method }) => method === "PATCH");
    const body = z
      .object({
        toRecipients: z.array(
          z.object({ emailAddress: z.object({ address: z.string() }) })
        ),
        body: z.object({ contentType: z.string(), content: z.string() }),
        singleValueExtendedProperties: z.array(
          z.object({ id: z.string(), value: z.string() })
        ),
      })
      .parse(JSON.parse(patched?.body ?? "{}"));
    expect(body.toRecipients[0]?.emailAddress.address).toBe("ana@example.com");
    expect(body.body).toEqual({
      contentType: "Text",
      content: "Friday works.",
    });
    expect(body.singleValueExtendedProperties[0]?.value).toBe("abc123");
    expect(sent.filter(({ url }) => url.endsWith("/send"))).toHaveLength(1);
  });

  it("sends nothing again when a message already went out under the same approval", async () => {
    const { port, sent } = portWith({ sentUnderKey: true });
    const result = await port.send({ access, mail }, ctl);
    expect(result).toEqual({ id: "SENT1", threadId: "conv-1" });
    expect(sent.filter(({ url }) => url.endsWith("/send"))).toHaveLength(0);
    expect(sent.filter(({ method }) => method !== "GET")).toHaveLength(0);
  });

  it("archives by moving, and stars with a flag", async () => {
    const { port, sent } = portWith({ sentUnderKey: false });
    await port.organize(
      { access, messageIds: ["a", "a"], action: "archive" },
      ctl
    );
    await port.organize({ access, messageIds: ["b"], action: "star" }, ctl);
    expect(sent[0]?.url).toContain("/messages/a/move");
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      destinationId: "archive",
    });
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[1]?.body ?? "{}")).toEqual({
      flag: { flagStatus: "flagged" },
    });
  });

  const invoice = {
    filename: "INV-2026-0007.pdf",
    mediaType: "application/pdf",
    bytes: new Uint8Array(Buffer.from("%PDF-1.7 INV-2026-0007 %%EOF")),
  };

  it("adds the file to the draft before it goes, its bytes as made, and sends once (F93)", async () => {
    const attached: NonNullable<Parameters<typeof graph>[0]["attached"]> = [];
    const { port, sent } = portWith({ sentUnderKey: false, attached });
    await port.send({ access, mail: { ...mail, attachments: [invoice] } }, ctl);
    expect(attached).toEqual([
      {
        draft: "DRAFT1",
        name: "INV-2026-0007.pdf",
        contentType: "application/pdf",
        bytes: Buffer.from(invoice.bytes).toString("base64"),
      },
    ]);
    const order = sent
      .filter(({ method }) => method !== "GET")
      .map(
        ({ method, url }) =>
          `${method} ${new URL(url).pathname.replace("/v1.0/me", "")}`
      );
    expect(order).toEqual([
      "POST /messages/AAMk1/createReply",
      "PATCH /messages/DRAFT1",
      "POST /messages/DRAFT1/attachments",
      "POST /messages/DRAFT1/send",
    ]);
  });

  it("adds only what a draft left under the same key is missing, and nothing past Graph's 3 MB", async () => {
    const attached: NonNullable<Parameters<typeof graph>[0]["attached"]> = [];
    const { port, sent } = portWith({
      sentUnderKey: false,
      draftUnderKey: ["INV-2026-0007.pdf"],
      attached,
    });
    await port.send(
      {
        access,
        mail: {
          ...mail,
          attachments: [invoice, { ...invoice, filename: "timesheet.pdf" }],
        },
      },
      ctl
    );
    expect(attached.map(({ draft, name }) => `${draft} ${name}`)).toEqual([
      "DRAFT0 timesheet.pdf",
    ]);
    expect(sent.filter(({ url }) => url.endsWith("/send"))).toHaveLength(1);
    const big = portWith({ sentUnderKey: false, attached: [] });
    await expect(
      big.port.send(
        {
          access,
          mail: {
            ...mail,
            attachments: [
              { ...invoice, bytes: new Uint8Array(3 * 1024 * 1024 + 1) },
            ],
          },
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && error.code === "mail.too_large"
    );
    expect(big.sent).toEqual([]);
  });
});

// RLY11: an attachment's size is asked first, and its bytes read no further than the limit.

/** A body of `total` bytes in 64 KB chunks, counting what was pulled off the wire. */
function streamed(total: number) {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= total) {
        controller.close();
        return;
      }
      const size = Math.min(64 * 1024, total - state.pulled);
      state.pulled += size;
      controller.enqueue(new Uint8Array(size).fill(0x25));
    },
  });
  return { body, state };
}

describe("outlook-mail reading an attachment", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const attachmentAt = "/v1.0/me/messages/AAMk1/attachments/att1";
  const portWith = (part: {
    readonly type?: string;
    readonly size: number;
    readonly bytes: number;
  }) => {
    const asked: string[] = [];
    // Made only when its bytes are asked for: a stream pulls its first chunk as it is made.
    const file = { state: { pulled: 0 } };
    const port = outlookMailDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const url = new URL(new Request(input, init).url);
        asked.push(`${url.pathname}${url.search}`);
        if (url.pathname === `${attachmentAt}/$value`) {
          const made = streamed(part.bytes);
          file.state = made.state;
          return Promise.resolve(new Response(made.body));
        }
        if (url.pathname === attachmentAt) {
          return Promise.resolve(
            Response.json({
              "@odata.type": part.type ?? "#microsoft.graph.fileAttachment",
              id: "att1",
              name: "deck.pdf",
              contentType: "application/pdf",
              size: part.size,
            })
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });
    const read = (maxBytes: number) =>
      port.readAttachment?.(
        { access, messageId: "AAMk1", attachmentId: "att1", maxBytes },
        ctl
      );
    return { read, asked, file };
  };

  it("asks its size alone first, then reads its raw bytes", async () => {
    const { read, asked } = portWith({ size: 1200, bytes: 1000 });
    const bytes = await read(5000);
    expect(bytes?.byteLength).toBe(1000);
    expect(asked).toEqual([
      `${attachmentAt}?$select=id,name,size,contentType`,
      `${attachmentAt}/$value`,
    ]);
  });

  it("refuses one over the limit by its size, and never reads a byte of it", async () => {
    const { read, asked, file } = portWith({
      size: 150 * 1024 * 1024,
      bytes: 150 * 1024 * 1024,
    });
    await expect(read(10 * 1024 * 1024)).rejects.toMatchObject({
      code: "mail.too_large",
    });
    expect(asked).toHaveLength(1);
    expect(file.state.pulled).toBe(0);
  });

  it("stops reading bytes past the limit when its size said less", async () => {
    const { read, file } = portWith({
      size: 1000,
      bytes: 40 * 1024 * 1024,
    });
    await expect(read(1024 * 1024)).rejects.toMatchObject({
      code: "mail.too_large",
    });
    expect(file.state.pulled).toBeLessThan(2 * 1024 * 1024);
  });

  it("says a message or a link attached is not a file, and reads nothing of it", async () => {
    const { read, asked } = portWith({
      type: "#microsoft.graph.itemAttachment",
      size: 10,
      bytes: 10,
    });
    await expect(read(5000)).rejects.toMatchObject({ code: "mail.not_a_file" });
    expect(asked).toHaveLength(1);
  });
});

// RLY9: every answer on our own grant is read whole or not at all.
describe("outlook-mail reading an answer past the cap", () => {
  it("fails a listing past the deployment's cap as too large, and reads no further", async () => {
    let pulled = 0;
    const port = outlookMailDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      vendorCalls: {
        inFlight: 4,
        attempts: 4,
        firstWaitMs: 1,
        longestWaitMs: 1,
        answerBytes: 256 * 1024,
      },
      fetch: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                pulled += 64 * 1024;
                controller.enqueue(
                  new TextEncoder().encode(" ".repeat(65_536))
                );
              },
            })
          )
        ),
    });
    await expect(
      port.search(
        { access, text: "", maxResults: 1000 },
        { market: "us", signal: new AbortController().signal }
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError &&
        error.code === "connector.too_large" &&
        !error.retryable
    );
    expect(pulled).toBeLessThanOrEqual(256 * 1024 + 2 * 64 * 1024);
  });
});

// OLK3: the same adapter on an Outlook the connection service holds, through the gate's relay.
const deps = (fetch: typeof globalThis.fetch) => ({
  env: {},
  now: () => 0,
  routeFor: () => ({ model: "none" as const }),
  fetch,
});

/** What reached Graph, as both paths must send it: all but the token and the body's type. */
const asSent = ({ method, url, body, headers }: SeenRequest) => ({
  method,
  url,
  body,
  prefer: headers.prefer,
});
const relayed = recordingRelay(graphMail);
describeAdapterContract("outlook-mail-relay", {
  definition: outlookMailRelayDefinition,
  env: {},
  market: "us",
  respond: () => new Response(null, { status: 500 }),
  noVendor:
    "Every request goes through the relay the gate hands it, never its own fetch.",
  exercise: async (port, ctl) => {
    await everyMailCall(
      port,
      { accessToken: "", provider: "microsoft", relay: relayed.relay },
      ctl
    );
  },
});

describe("outlook-mail through a relay", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("sends every request as the token path does, with no authorization and only accept and prefer", async () => {
    const byToken = recordingFetch(graphMail);
    await everyMailCall(
      outlookMailDefinition.create(deps(byToken.fetch)),
      access,
      ctl
    );
    const through = recordingRelay(graphMail);
    const own = recordingFetch(graphMail);
    await everyMailCall(
      outlookMailRelayDefinition.create(deps(own.fetch)),
      { accessToken: "", provider: "microsoft", relay: through.relay },
      ctl
    );
    expect(own.seen).toEqual([]);
    expect(through.seen.map(asSent)).toEqual(byToken.seen.map(asSent));
    for (const request of through.handed) {
      expect(Object.keys(request.headers).toSorted()).toEqual([
        "accept",
        "prefer",
      ]);
    }
  });

  it("passes a relay refusal on with its code, and never tries it again", async () => {
    let sends = 0;
    const port = outlookMailRelayDefinition.create(
      deps(() => Promise.reject(new TypeError("never")))
    );
    const relay = {
      send: () => {
        sends += 1;
        return Promise.reject(new PortError("apps.unavailable", "No answer."));
      },
    };
    await expect(
      port.search(
        {
          access: { accessToken: "", provider: "microsoft", relay },
          text: "lunch",
          maxResults: 5,
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError &&
        error.code === "apps.unavailable" &&
        !error.retryable
    );
    expect(sends).toBe(1);
  });
});
