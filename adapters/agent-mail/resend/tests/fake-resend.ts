/**
 * Resend in its own wire format, for tests: a received mail by id, and a send. Nothing here
 * reaches Resend, and every address is on a reserved test domain.
 */
import { createHmac } from "node:crypto";
import type { JsonValue } from "@core/control-plane/types";

export const ourDomain = "in.agent.example";
export const ourAuthserv = "mx.resend.example";
export const webhookSecret = `whsec_${Buffer.from("fake-resend-signing-key-0123456789").toString("base64")}`;

export function signedWebhook(
  payload:
    | ReturnType<typeof receivedEvent>
    | Readonly<Record<string, JsonValue>>,
  options: {
    readonly at: number;
    readonly secret?: string;
    readonly id?: string;
  }
) {
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const id = options.id ?? "msg_2Kx";
  const timestamp = String(Math.floor(options.at / 1000));
  const key = Buffer.from(
    (options.secret ?? webhookSecret).replace(/^whsec_/u, ""),
    "base64"
  );
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.`)
    .update(body)
    .digest("base64");
  return {
    method: "POST",
    url: "https://agent.example/webhooks/agent-mail",
    headers: {
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    },
    body,
  };
}

export function receivedEvent(
  emailId: string,
  to: readonly string[],
  receivedFor: readonly string[] = []
) {
  return {
    type: "email.received",
    created_at: "2026-11-08T10:00:00.000Z",
    data: {
      email_id: emailId,
      created_at: "2026-11-08T10:00:00.000Z",
      from: "Yash <yash@example.com>",
      to,
      cc: [],
      bcc: [],
      received_for: receivedFor,
      subject: "Fwd: Your order",
      attachments: [],
    },
  };
}

/** Where Resend's signed links point here: raw messages and attachments. */
export const fakeCdnHost = "inbound-cdn.resend.example";

interface FakeAttachment {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly inline?: boolean;
}

export interface FakeMail {
  readonly id: string;
  readonly from: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly authenticationResults?: readonly string[];
  /** What Resend's receiving server computed, as its `authentication` field gives it. */
  readonly authentication?: {
    readonly spf?: string;
    readonly dkim?: string;
    readonly dmarc?: string;
  };
  readonly autoSubmitted?: string;
  readonly returnPath?: string;
  readonly receivedFor?: readonly string[];
  /** The raw message, one character per byte, behind `raw.download_url`. */
  readonly raw?: string;
  readonly attachments?: readonly FakeAttachment[];
  /** Its `Message-ID` and `References`, as a mail program writes them. */
  readonly messageId?: string;
  readonly references?: string;
  /**
   * Any other header, by its lower-case name, such as `precedence` or `list-id`, or one of those
   * above written again (a second `from` as a list).
   */
  readonly headers?: Readonly<Record<string, string | readonly string[]>>;
}

/**
 * Answers like Resend's API: `GET /emails/receiving/:id`, its attachments by id, and `POST
 * /emails`; and like its CDN, for the signed links those give. `downloads` says what was fetched
 * from the CDN and whether our key went with it, which it never should.
 */
export function fakeResend(mails: readonly FakeMail[]) {
  const sent: { readonly headers: Headers; readonly body: unknown }[] = [];
  const downloads: { readonly path: string; readonly keySent: boolean }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.host === fakeCdnHost) {
      downloads.push({
        path: url.pathname,
        keySent: request.headers.has("authorization"),
      });
      const [, kind, id, attachmentId] = url.pathname.split("/");
      const mail = mails.find((item) => item.id === id);
      if (kind === "raw" && mail?.raw !== undefined) {
        return new Response(Buffer.from(mail.raw, "latin1"));
      }
      const file = mail?.attachments?.find((each) => each.id === attachmentId);
      if (kind === "att" && file) return new Response(file.bytes.slice());
      return new Response(null, { status: 404 });
    }
    if (url.host !== "api.resend.com") {
      return new Response(null, { status: 599 });
    }
    if (request.headers.get("authorization") !== "Bearer re_test_key") {
      return Response.json({ message: "API key is invalid" }, { status: 401 });
    }
    const attachment =
      /^\/emails\/receiving\/(?<id>[^/]+)\/attachments\/(?<attachment>[^/]+)$/u.exec(
        url.pathname
      );
    if (request.method === "GET" && attachment?.groups) {
      const mail = mails.find((item) => item.id === attachment.groups?.id);
      const file = mail?.attachments?.find(
        (each) => each.id === attachment.groups?.attachment
      );
      if (!mail || !file) {
        return Response.json({ message: "Not found" }, { status: 404 });
      }
      return Response.json({
        object: "attachment",
        id: file.id,
        filename: file.filename,
        size: file.bytes.byteLength,
        content_type: file.contentType,
        content_disposition: file.inline ? "inline" : "attachment",
        content_id: file.inline ? `cid-${file.id}` : null,
        download_url: `https://${fakeCdnHost}/att/${mail.id}/${file.id}?signature=sig-123`,
        expires_at: "2026-11-08T11:00:00.000Z",
      });
    }
    const received = /^\/emails\/receiving\/(?<id>[^/]+)$/u.exec(url.pathname);
    if (request.method === "GET" && received?.groups) {
      const mail = mails.find((item) => item.id === received.groups?.id);
      if (!mail)
        return Response.json({ message: "Not found" }, { status: 404 });
      const headers: Record<string, string | string[]> = {};
      headers.from = mail.from;
      if (mail.authenticationResults) {
        headers["authentication-results"] = [...mail.authenticationResults];
      }
      if (mail.autoSubmitted) headers["auto-submitted"] = mail.autoSubmitted;
      if (mail.returnPath !== undefined) {
        headers["return-path"] = `<${mail.returnPath}>`;
      }
      if (mail.messageId) headers["message-id"] = mail.messageId;
      if (mail.references) headers.references = mail.references;
      for (const [name, value] of Object.entries(mail.headers ?? {})) {
        headers[name] = [value].flat();
      }
      return Response.json({
        object: "email",
        id: mail.id,
        from: mail.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text ?? null,
        html: mail.html ?? null,
        created_at: "2026-11-08T10:00:00.000Z",
        headers,
        received_for: mail.receivedFor ?? [],
        authentication: mail.authentication ?? null,
        raw:
          mail.raw === undefined
            ? null
            : {
                download_url: `https://${fakeCdnHost}/raw/${mail.id}?signature=sig-456`,
                expires_at: "2026-11-08T11:00:00.000Z",
              },
        attachments: (mail.attachments ?? []).map((file) => ({
          id: file.id,
          filename: file.filename,
          content_type: file.contentType,
          content_disposition: file.inline ? "inline" : "attachment",
          content_id: file.inline ? `cid-${file.id}` : null,
          size: file.bytes.byteLength,
        })),
      });
    }
    if (request.method === "POST" && url.pathname === "/emails") {
      sent.push({ headers: request.headers, body: await request.json() });
      return Response.json({ id: `sent_${String(sent.length)}` });
    }
    return Response.json({ message: "Not found" }, { status: 404 });
  };
  return { fetch, sent, downloads };
}
