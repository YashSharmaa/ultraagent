/**
 * A real HTTP server that answers like Linq, so the real SDK parses real bytes and a
 * test can see what is really on the wire. Its behaviour is what the docs and
 * @linqapp/sdk 0.47.1 say, read 2026-11-04, and the payloads are typed against the SDK's
 * own webhook types, so a change there breaks this at compile time. No Linq key exists,
 * so nothing here has been compared with the live service.
 */
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { ServiceType } from "@linqapp/sdk/resources/shared";
import type {
  MessageEditedWebhookEvent,
  MessageEventV2,
  MessageFailedWebhookEvent,
  PhoneNumberStatusUpdatedWebhookEvent,
  ReactionEventBase,
} from "@linqapp/sdk/resources/webhooks";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";

export const fakeLine = "+12025551234";
const dmDocUrl =
  "https://docs.linqapp.com/channel/imessage/guides/chats/chat-health";

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: JsonValue | undefined;
  readonly at: number;
}

const partSchema = z.looseObject({
  type: z.string(),
  value: z.string().optional(),
  attachment_id: z.string().optional(),
  url: z.string().optional(),
});

/** A message a person actually received, once, whatever the wire did. */
interface Delivered {
  readonly id: string;
  readonly chatId: string;
  readonly parts: readonly z.infer<typeof partSchema>[];
  readonly replyTo?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly at: number;
}

const sendSchema = z.object({
  message: z.object({
    parts: z.array(partSchema),
    idempotency_key: z.string().max(255).optional(),
    reply_to: z.object({ message_id: z.string() }).optional(),
  }),
});

const attachmentSchema = z.object({
  content_type: z.string(),
  filename: z.string(),
  size_bytes: z.number(),
});

const memoSchema = z.object({
  attachment_id: z.string().optional(),
  voice_memo_url: z.string().optional(),
});

function errorBody(status: number, code: number, message: string) {
  return {
    success: false,
    error: { status, code, message },
    trace_id: "trace_fake",
  };
}

async function readBytes(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

function json(response: ServerResponse, status: number, body: JsonValue) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/** Linq's own rules for what a message may hold. */
function invalidParts(parts: z.infer<typeof sendSchema>["message"]["parts"]) {
  const onlyAlone = parts.some(
    (part) => part.type === "link" || part.type === "app_clip"
  );
  if (onlyAlone && parts.length > 1) return "A link must be the only part.";
  for (const [index, part] of parts.entries()) {
    if (part.type === "text" && parts[index + 1]?.type === "text") {
      return "Consecutive text parts are not allowed.";
    }
    if (part.type === "link" && (part.value?.length ?? 0) > 2048) {
      return "The link is too long.";
    }
  }
  return undefined;
}

interface Upload {
  readonly contentType: string;
  readonly size: number;
  bytes?: Buffer;
}

interface HostedFile {
  readonly bytes: Buffer;
  readonly readOnce: boolean;
  reads: number;
}

/** What Linq shows once, when a webhook is made. Only ever a fixture. */
export const fakeSubscriptionSecret = "whsec_ZmFrZS1zdWJzY3JpcHRpb24tc2VjcmV0";

const subscriptionBody = z.object({
  target_url: z.string(),
  subscribed_events: z.array(z.string()),
  phone_numbers: z.array(z.string()).default([]),
});

export interface FakeLinq {
  readonly url: string;
  /** Everything that arrived, in order. */
  readonly requests: Recorded[];
  /** What a person would have seen, deduplicated by idempotency key as Linq does. */
  readonly delivered: Delivered[];
  /** Files that finished uploading, by attachment id. */
  readonly uploads: Map<string, Upload>;
  /** Point the real adapter's vendor hosts at this server. */
  readonly fetch: typeof fetch;
  requestsTo(method: string, pathEnd: RegExp): Recorded[];
  /** A file on the attachment host. Its URL is what a webhook would carry. */
  hostFile(path: string, bytes: Buffer, options: { readOnce: boolean }): string;
  reads(path: string): number;
  /** Lose the next answers: the send still lands, and the client hears a failure. */
  loseAnswers(count: number): void;
  failNext(
    status: number,
    code: number,
    count?: number,
    retryAfterSeconds?: number
  ): void;
  /** The same, only for sending messages, so a typing signal does not use it up. */
  failSends(
    status: number,
    code: number,
    count?: number,
    retryAfterSeconds?: number
  ): void;
  optOut(chatId: string): void;
  flagLine(flagged?: boolean): void;
  /** Say it is this many ms later, for Linq's own limits. */
  advance(ms: number): void;
  setChatHealth(status: "HEALTHY" | "AT_RISK" | "CRITICAL" | "OPTED_OUT"): void;
  setLineReputation(status: "HEALTHY" | "AT_RISK" | "CRITICAL"): void;
  close(): Promise<void>;
}

export async function startFakeLinq(
  options: { readonly apiKey?: string } = {}
): Promise<FakeLinq> {
  const apiKey = options.apiKey ?? "test-linq-key";
  const requests: Recorded[] = [];
  const delivered: Delivered[] = [];
  const byKey = new Map<string, Delivered>();
  const uploads = new Map<string, Upload>();
  const files = new Map<string, HostedFile>();
  const edits = new Map<string, number>();
  const optedOut = new Set<string>();
  let flagged = false;
  let lost = 0;
  interface ScriptedFailure {
    status: number;
    code: number;
    count: number;
    retryAfter?: number | undefined;
  }
  let failures: ScriptedFailure | undefined;
  let sendFailures: ScriptedFailure | undefined;
  let health: "HEALTHY" | "AT_RISK" | "CRITICAL" | "OPTED_OUT" = "HEALTHY";
  let reputation: "HEALTHY" | "AT_RISK" | "CRITICAL" = "HEALTHY";
  /** The line's contact card, once an operator has set one. */
  let contactCard: { readonly first_name: string } | undefined;
  /** Where an operator has pointed this account's events. */
  const subscriptions: (z.infer<typeof subscriptionBody> & {
    readonly id: string;
    readonly is_active: boolean;
  })[] = [];
  let skew = 0;

  const clock = () => Date.now() + skew;

  const refuseWith = (
    scripted: ScriptedFailure | undefined,
    response: ServerResponse
  ) => {
    if (!scripted || scripted.count <= 0) return false;
    scripted.count -= 1;
    if (scripted.retryAfter !== undefined) {
      response.setHeader("retry-after", String(scripted.retryAfter));
    }
    json(
      response,
      scripted.status,
      errorBody(scripted.status, scripted.code, "A fake failure.")
    );
    return true;
  };
  const refuseIfBroken = (response: ServerResponse) =>
    refuseWith(failures, response);

  /** Linq's own limit, in its own words, on the sends it has actually taken. */
  const overPairLimit = (chatId: string, response: ServerResponse) => {
    const inWindow = delivered.filter(
      (message) => message.chatId === chatId && clock() - message.at < 60_000
    );
    if (inWindow.length < 30) return false;
    const retryAfter = 45;
    response.writeHead(429, {
      "content-type": "application/json",
      "retry-after": String(retryAfter),
    });
    response.end(
      JSON.stringify({
        success: false,
        error: {
          status: 429,
          code: 1007,
          message: `Rate limited. Try again in ${String(retryAfter)} seconds.`,
          retry_after: retryAfter,
        },
        trace_id: "trace_fake",
      })
    );
    return true;
  };

  function send(
    response: ServerResponse,
    chatId: string,
    body: JsonValue | undefined
  ) {
    const parsed = sendSchema.safeParse(body);
    if (!parsed.success) {
      json(response, 400, errorBody(400, 1003, "Invalid request body."));
      return;
    }
    const { message } = parsed.data;
    const invalid = invalidParts(message.parts);
    if (invalid) {
      json(response, 400, errorBody(400, 1004, invalid));
      return;
    }
    if (flagged) {
      json(response, 403, errorBody(403, 2027, "The line is restricted."));
      return;
    }
    if (optedOut.has(chatId)) {
      json(response, 403, errorBody(403, 2024, "Asked to stop."));
      return;
    }
    const key = message.idempotency_key;
    const known = key ? byKey.get(key) : undefined;
    let landed: Delivered;
    if (known) {
      landed = known;
    } else {
      if (overPairLimit(chatId, response)) return;
      if (message.reply_to?.message_id === "message-that-is-gone") {
        json(response, 404, errorBody(404, 2002, "Message not found."));
        return;
      }
      landed = {
        id: randomUUID(),
        chatId,
        parts: message.parts,
        replyTo: message.reply_to?.message_id,
        idempotencyKey: key,
        at: clock(),
      };
      delivered.push(landed);
      if (key) byKey.set(key, landed);
    }
    if (lost > 0) {
      lost -= 1;
      json(response, 500, errorBody(500, 3001, "Server connection error."));
      return;
    }
    json(response, 200, {
      chat_id: chatId,
      message: {
        id: landed.id,
        created_at: new Date(landed.at).toISOString(),
        delivery_status: "queued",
        is_read: false,
        parts: jsonValueSchema.parse(landed.parts),
        sent_at: null,
        service: chatId.startsWith("sms") ? "SMS" : "iMessage",
      },
    });
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://fake");
    const path = url.pathname;
    const raw = await readBytes(request);
    const method = request.method ?? "GET";
    const body =
      raw.length > 0 && !path.startsWith("/upload/")
        ? jsonValueSchema.parse(JSON.parse(raw.toString("utf8")))
        : undefined;
    requests.push({
      method,
      path,
      headers: request.headers,
      body,
      at: clock(),
    });

    // The attachment host needs no key, and is a separate name from the API.
    if (path.startsWith("/attachments/")) {
      const file = files.get(path);
      if (!file || (file.readOnce && file.reads > 0)) {
        json(response, 404, errorBody(404, 2003, "attachment not found"));
        return;
      }
      file.reads += 1;
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(file.bytes);
      return;
    }

    // Presigned, and signed with exactly the headers it was handed out with.
    if (path.startsWith("/upload/")) {
      const id = path.slice("/upload/".length);
      const upload = uploads.get(id);
      if (
        !upload ||
        request.headers["content-type"] !== upload.contentType ||
        raw.length !== upload.size
      ) {
        response.writeHead(403);
        response.end();
        return;
      }
      upload.bytes = raw;
      response.writeHead(200);
      response.end();
      return;
    }

    if (request.headers.authorization !== `Bearer ${apiKey}`) {
      json(response, 401, errorBody(401, 2004, "Unauthorized"));
      return;
    }
    if (!path.startsWith("/api/partner/v3/")) {
      json(response, 404, errorBody(404, 1001, "Unknown route."));
      return;
    }
    const route = path.slice("/api/partner/v3".length);

    const typing = /^\/chats\/([^/]+)\/typing$/u.exec(route);
    if (typing) {
      if (refuseIfBroken(response)) return;
      response.writeHead(204);
      response.end();
      return;
    }

    if (/^\/chats\/[^/]+\/share_contact_card$/u.test(route)) {
      if (refuseIfBroken(response)) return;
      if (method === "POST" && contactCard === undefined) {
        json(response, 404, errorBody(404, 2012, "Contact card not found."));
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }

    if (route === "/webhook-subscriptions") {
      if (method === "GET") {
        json(response, 200, { subscriptions });
        return;
      }
      const wanted = subscriptionBody.parse(body);
      if (subscriptions.some((one) => one.target_url === wanted.target_url)) {
        json(response, 409, errorBody(409, 2020, "That address is in use."));
        return;
      }
      const made = {
        ...wanted,
        id: `subscription-${String(subscriptions.length + 1)}`,
        is_active: true,
      };
      subscriptions.push(made);
      json(response, 201, { ...made, signing_secret: fakeSubscriptionSecret });
      return;
    }

    const subscriptionId = /^\/webhook-subscriptions\/([^/]+)$/u.exec(
      route
    )?.[1];
    if (subscriptionId && method === "PUT") {
      const one = subscriptions.find(({ id }) => id === subscriptionId);
      if (!one) {
        json(response, 404, errorBody(404, 2003, "No such subscription."));
        return;
      }
      Object.assign(
        one,
        subscriptionBody.parse({ ...one, ...z.looseObject({}).parse(body) })
      );
      json(response, 200, one);
      return;
    }

    if (route === "/contact_card") {
      if (method === "GET") {
        json(response, 200, {
          contact_cards: contactCard
            ? [{ ...contactCard, phone_number: fakeLine, is_active: true }]
            : [],
        });
        return;
      }
      const card = z
        .looseObject({
          first_name: z.string().optional(),
          last_name: z.string().optional(),
        })
        .parse(body);
      if (method === "POST" && contactCard !== undefined) {
        json(response, 409, errorBody(409, 2014, "A card is already active."));
        return;
      }
      contactCard = {
        first_name: card.first_name ?? contactCard?.first_name ?? "",
      };
      json(response, 200, {
        ...contactCard,
        phone_number: fakeLine,
        is_active: true,
      });
      return;
    }

    const read = /^\/chats\/([^/]+)\/read$/u.exec(route);
    if (read && method === "POST") {
      if (refuseIfBroken(response)) return;
      response.writeHead(204);
      response.end();
      return;
    }

    const messages = /^\/chats\/([^/]+)\/messages$/u.exec(route);
    if (messages?.[1] && method === "POST") {
      if (refuseIfBroken(response) || refuseWith(sendFailures, response)) {
        return;
      }
      send(response, messages[1], body);
      return;
    }

    const memo = /^\/chats\/([^/]+)\/voicememo$/u.exec(route);
    if (memo?.[1] && method === "POST") {
      if (refuseIfBroken(response)) return;
      const parsed = memoSchema.safeParse(body);
      const attachment = parsed.data?.attachment_id;
      const upload = attachment ? uploads.get(attachment) : undefined;
      if (!parsed.success || (!upload?.bytes && !parsed.data.voice_memo_url)) {
        json(response, 400, errorBody(400, 1005, "Nothing to send."));
        return;
      }
      const landed: Delivered = {
        id: randomUUID(),
        chatId: memo[1],
        parts: [{ type: "voice_memo", attachment_id: attachment }],
        at: clock(),
      };
      delivered.push(landed);
      json(response, 200, {
        voice_memo: {
          id: landed.id,
          chat: {
            id: memo[1],
            handles: [],
            is_active: true,
            is_group: false,
            service: "iMessage",
          },
          created_at: new Date(landed.at).toISOString(),
          from: fakeLine,
          status: "queued",
          to: [],
          voice_memo: {
            id: attachment ?? randomUUID(),
            filename: "memo.m4a",
            mime_type: "audio/x-m4a",
            size_bytes: upload?.size ?? 0,
            url: "https://cdn.linqapp.com/attachments/memo.m4a",
          },
        },
      });
      return;
    }

    if (route === "/attachments" && method === "POST") {
      if (refuseIfBroken(response)) return;
      const parsed = attachmentSchema.safeParse(body);
      if (!parsed.success) {
        json(response, 400, errorBody(400, 1003, "Invalid request body."));
        return;
      }
      const id = randomUUID();
      uploads.set(id, {
        contentType: parsed.data.content_type,
        size: parsed.data.size_bytes,
      });
      json(response, 200, {
        attachment_id: id,
        download_url: `https://cdn.linqapp.com/attachments/${id}`,
        expires_at: new Date(clock() + 900_000).toISOString(),
        http_method: "PUT",
        required_headers: { "Content-Type": parsed.data.content_type },
        upload_url: `https://uploads.linq.test/upload/${id}`,
      });
      return;
    }

    const attachment = /^\/attachments\/([^/]+)$/u.exec(route);
    if (attachment?.[1] && method === "GET") {
      const hosted = files.get(`/attachments/${attachment[1]}`);
      if (!hosted) {
        json(response, 404, errorBody(404, 2003, "attachment not found"));
        return;
      }
      json(response, 200, {
        id: attachment[1],
        content_type: "image/jpeg",
        created_at: new Date(clock()).toISOString(),
        filename: "photo.jpg",
        size_bytes: hosted.bytes.length,
        status: "complete",
        download_url: `https://cdn.linqapp.com/attachments/${attachment[1]}`,
      });
      return;
    }

    const reacted = /^\/messages\/([^/]+)\/reactions$/u.exec(route);
    if (reacted && method === "POST") {
      if (refuseIfBroken(response)) return;
      json(response, 200, { status: "ok" });
      return;
    }

    const message = /^\/messages\/([^/]+)$/u.exec(route);
    if (message?.[1] && method === "GET") {
      const landed = delivered.find((entry) => entry.id === message[1]);
      if (!landed) {
        json(response, 404, errorBody(404, 2002, "Message not found."));
        return;
      }
      json(response, 200, {
        id: landed.id,
        chat_id: landed.chatId,
        created_at: new Date(landed.at).toISOString(),
        delivery_status: "sent",
        is_delivered: true,
        is_from_me: true,
        is_read: false,
        updated_at: new Date(landed.at).toISOString(),
        sent_at: new Date(landed.at).toISOString(),
      });
      return;
    }
    if (message?.[1] && method === "PATCH") {
      const landed = delivered.find((entry) => entry.id === message[1]);
      if (!landed) {
        json(response, 404, errorBody(404, 2002, "Message not found."));
        return;
      }
      const count = edits.get(landed.id) ?? 0;
      if (clock() - landed.at >= 15 * 60 * 1000 || count >= 5) {
        json(
          response,
          400,
          errorBody(400, 1005, "This message can no longer be edited.")
        );
        return;
      }
      edits.set(landed.id, count + 1);
      json(response, 200, {
        id: landed.id,
        chat_id: landed.chatId,
        created_at: new Date(landed.at).toISOString(),
        delivery_status: "sent",
        is_delivered: true,
        is_from_me: true,
        is_read: false,
        updated_at: new Date(clock()).toISOString(),
      });
      return;
    }

    const chat = /^\/chats\/([^/]+)$/u.exec(route);
    if (chat?.[1] && method === "GET") {
      json(response, 200, {
        id: chat[1],
        created_at: new Date(clock()).toISOString(),
        display_name: null,
        handles: [],
        health_status: {
          doc_url: dmDocUrl,
          status: health,
          updated_at: new Date(clock()).toISOString(),
        },
        is_archived: false,
        is_group: false,
        updated_at: new Date(clock()).toISOString(),
      });
      return;
    }

    if (route === "/phone_numbers" && method === "GET") {
      json(response, 200, {
        phone_numbers: [
          {
            id: "line-1",
            phone_number: fakeLine,
            reputation: { doc_url: dmDocUrl, status: reputation },
          },
        ],
      });
      return;
    }

    json(response, 404, errorBody(404, 1001, "Unknown route."));
  }

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  const url = `http://127.0.0.1:${String(port)}`;

  const vendorHosts = new Set([
    "api.linqapp.com",
    "cdn.linqapp.com",
    "uploads.linq.test",
  ]);

  return {
    url,
    requests,
    delivered,
    uploads,
    fetch: (input, init) => {
      const original = new URL(
        input instanceof Request ? input.url : input.toString()
      );
      if (!vendorHosts.has(original.hostname)) {
        throw new Error(`Refusing a real request to ${original.hostname}.`);
      }
      const target = `${url}${original.pathname}${original.search}`;
      return input instanceof Request
        ? fetch(new Request(target, input), init)
        : fetch(target, init);
    },
    requestsTo: (method, pathEnd) =>
      requests.filter(
        (request) => request.method === method && pathEnd.test(request.path)
      ),
    hostFile: (path, bytes, { readOnce }) => {
      files.set(path, { bytes, readOnce, reads: 0 });
      return `https://cdn.linqapp.com${path}`;
    },
    reads: (path) => files.get(path)?.reads ?? 0,
    loseAnswers: (count) => {
      lost = count;
    },
    failSends: (status, code, count = 1, retryAfter) => {
      sendFailures = { status, code, count, retryAfter };
    },
    failNext: (status, code, count = 1, retryAfter) => {
      failures = { status, code, count, retryAfter };
    },
    optOut: (chatId) => {
      optedOut.add(chatId);
    },
    flagLine: (value = true) => {
      flagged = value;
    },
    advance: (ms) => {
      skew += ms;
    },
    setChatHealth: (status) => {
      health = status;
    },
    setLineReputation: (status) => {
      reputation = status;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((cause) => {
          if (cause) reject(cause);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}

// Webhooks ------------------------------------------------------------------------

export const fakeWebhookSecret = `whsec_${Buffer.from(
  "a fake signing secret for tests"
).toString("base64")}`;

const handleNow = (
  handle: string,
  isMe: boolean,
  service: ServiceType = "iMessage"
) => ({
  handle,
  id: randomUUID(),
  is_me: isMe,
  joined_at: "2026-01-04T05:48:51.321Z",
  left_at: null,
  service,
  status: "active" as const,
});

interface ChatOptions {
  readonly chatId?: string;
  readonly isGroup?: boolean;
  readonly service?: "iMessage" | "SMS" | "RCS";
}

function chatOf(options: ChatOptions): MessageEventV2.Chat {
  return {
    id: options.chatId ?? "chat-1",
    is_group: options.isGroup ?? false,
    owner_handle: handleNow(fakeLine, true, options.service),
    health_status: {
      status: "HEALTHY",
      doc_url: dmDocUrl,
      updated_at: "2026-11-04T12:00:00.000Z",
    },
  };
}

/** What every webhook carries around its `data`. */
export interface FakeEnvelope<TData extends object = object> {
  readonly api_version: string;
  readonly webhook_version: string;
  readonly event_type: string;
  readonly event_id: string;
  readonly created_at: string;
  readonly trace_id: string;
  readonly partner_id: string;
  readonly data: TData;
}

function envelope<TData extends object>(
  eventType: string,
  data: TData,
  createdAt: string
): FakeEnvelope<TData> {
  return {
    api_version: "v3",
    webhook_version: "2026-02-03",
    event_type: eventType,
    event_id: randomUUID(),
    created_at: createdAt,
    trace_id: "trace_fake",
    partner_id: "partner-fake",
    data,
  };
}

export interface FakeInbound extends ChatOptions {
  readonly from?: string;
  readonly text?: string;
  readonly messageId?: string;
  readonly zeroRetention?: boolean;
  readonly reconciledAt?: string;
  readonly sentAt?: string;
  readonly media?: readonly {
    readonly id: string;
    readonly url: string;
    readonly filename: string;
    readonly mimeType: string;
    readonly size: number;
  }[];
  readonly at: number;
}

/** The body of a `message.received`, as Linq's events page shows it. */
export function messageReceived(input: FakeInbound) {
  const service = input.service ?? "iMessage";
  const parts: MessageEventV2["parts"] = [
    ...(input.text === undefined
      ? []
      : [{ type: "text" as const, value: input.text }]),
    ...(input.media ?? []).map((file) => ({
      type: "media" as const,
      id: file.id,
      url: file.url,
      filename: file.filename,
      mime_type: file.mimeType,
      size_bytes: file.size,
    })),
  ];
  const sentAt = input.sentAt ?? new Date(input.at).toISOString();
  const data: MessageEventV2 & { zero_retention?: boolean | undefined } = {
    chat: chatOf(input),
    id: input.messageId ?? randomUUID(),
    direction: "inbound",
    sender_handle: handleNow(input.from ?? "+12025550123", false, service),
    parts,
    sent_at: sentAt,
    delivered_at: null,
    read_at: null,
    effect: null,
    reply_to: null,
    service,
    reconciled_at: input.reconciledAt,
    zero_retention: input.zeroRetention,
  };
  return envelope("message.received", data, sentAt);
}

/** A status event for something we sent. On a zero-retention line its parts are empty. */
export function messageStatus(
  eventType: "message.sent" | "message.delivered" | "message.read",
  input: ChatOptions & {
    readonly messageId: string;
    readonly at: number;
    readonly zeroRetention?: boolean;
  }
) {
  const service = input.service ?? "iMessage";
  const data: MessageEventV2 & { zero_retention?: boolean | undefined } = {
    chat: chatOf(input),
    id: input.messageId,
    direction: "outbound",
    sender_handle: handleNow(fakeLine, true, service),
    parts: [],
    service,
    sent_at: new Date(input.at).toISOString(),
    zero_retention: input.zeroRetention,
  };
  return envelope(eventType, data, new Date(input.at).toISOString());
}

export function messageFailed(input: {
  readonly chatId?: string;
  readonly messageId: string;
  readonly code: number;
  readonly at: number;
}) {
  const data: MessageFailedWebhookEvent.Data = {
    chat_id: input.chatId ?? "chat-1",
    message_id: input.messageId,
    code: input.code,
    detail_code: 100_001,
    reason: "Message send timed out",
    service: null,
    failed_at: new Date(input.at).toISOString(),
  };
  return envelope("message.failed", data, new Date(input.at).toISOString());
}

export function messageEdited(input: {
  readonly chatId?: string;
  readonly messageId: string;
  readonly text: string;
  readonly from?: string;
  readonly direction?: "inbound" | "outbound";
  readonly isGroup?: boolean;
  readonly at: number;
}) {
  const chat = chatOf(input);
  const data: MessageEditedWebhookEvent.Data = {
    chat: {
      id: chat.id,
      health_status: chat.health_status,
      is_group: input.isGroup ?? false,
      owner_handle: handleNow(fakeLine, true),
    },
    id: input.messageId,
    direction: input.direction ?? "inbound",
    sender_handle: handleNow(input.from ?? "+12025550123", false),
    part: { index: 0, text: input.text },
    edited_at: new Date(input.at).toISOString(),
  };
  return envelope("message.edited", data, new Date(input.at).toISOString());
}

export function reaction(
  eventType: "reaction.added" | "reaction.removed",
  input: {
    readonly chatId?: string;
    readonly messageId: string;
    readonly type: ReactionEventBase["reaction_type"];
    readonly customEmoji?: string;
    readonly from?: string;
    readonly isFromMe?: boolean;
    readonly service?: "iMessage" | "SMS" | "RCS" | null;
    readonly reactionId?: string;
    readonly at: number;
  }
) {
  const service = input.service === undefined ? "iMessage" : input.service;
  const data: ReactionEventBase & { reaction_id?: string } = {
    chat_id: input.chatId ?? "chat-1",
    message_id: input.messageId,
    part_index: 0,
    reaction_id: input.reactionId ?? randomUUID(),
    reaction_type: input.type,
    custom_emoji: input.customEmoji ?? null,
    is_from_me: input.isFromMe ?? false,
    from_handle: handleNow(
      input.from ?? "+12025550123",
      input.isFromMe ?? false,
      service ?? undefined
    ),
    service: service ?? undefined,
    reacted_at: new Date(input.at).toISOString(),
    sticker: null,
  };
  return envelope(eventType, data, new Date(input.at).toISOString());
}

export function lineStatus(input: {
  readonly status: "ACTIVE" | "FLAGGED";
  readonly reputation: "HEALTHY" | "AT_RISK" | "CRITICAL";
  readonly at: number;
}) {
  const data: PhoneNumberStatusUpdatedWebhookEvent.Data = {
    phone_number: fakeLine,
    previous_status: "ACTIVE",
    new_status: input.status,
    previous_reputation: "HEALTHY",
    new_reputation: input.reputation,
    changed_at: new Date(input.at).toISOString(),
  };
  return envelope(
    "phone_number.status_updated",
    data,
    new Date(input.at).toISOString()
  );
}

/**
 * A delivery as Linq sends it. The tests hold this up against the SDK's own verifier, so
 * a wrong signature here cannot pass for a right one.
 */
export function signedWebhook(
  payload: FakeEnvelope,
  options: {
    readonly secret?: string;
    readonly at: number;
    readonly id?: string;
    readonly url?: string;
  }
) {
  const text = JSON.stringify(payload);
  const id = options.id ?? `msg_${randomUUID()}`;
  const seconds = Math.floor(options.at / 1000);
  const secret = options.secret ?? fakeWebhookSecret;
  const key = Buffer.from(secret.replace(/^whsec_/u, ""), "base64");
  const signature = `v1,${createHmac("sha256", key)
    .update(`${id}.${String(seconds)}.${text}`)
    .digest("base64")}`;
  return {
    method: "POST",
    url: options.url ?? "https://agent.example/webhooks/imessage",
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(seconds),
      "webhook-signature": signature,
    },
    body: new TextEncoder().encode(text),
  };
}

/**
 * Someone new texts iMessage first (design 1.8.5, decision ID11): "hi", the question, their yes
 * with a name, and then the welcome's own question, a year where their market asks one and the
 * get-to-know question skipped, so what a harness sends next is real work. Each step waits for its
 * line, and nothing here reaches a model. `post` sends a payload the way the harness signs them.
 */
export async function admitOnImessage<TPosted>(input: {
  readonly linq: FakeLinq;
  readonly post: (payload: FakeEnvelope) => Promise<TPosted>;
  readonly chatId: string;
  readonly from: string;
  readonly name?: string | undefined;
  readonly timeoutMs?: number | undefined;
  /** Their first message, "hi" unless it must carry something, such as a beta invite's code. */
  readonly first?: string | undefined;
}) {
  const { linq, chatId, from } = input;
  const timeoutMs = input.timeoutMs ?? 20_000;
  const said = () =>
    linq.delivered
      .filter((message) => message.chatId === chatId)
      .map((message) =>
        message.parts.map((part) => part.value ?? "").join("\n")
      );
  const waitFor = async (what: string, test: (lines: string[]) => boolean) => {
    const deadline = Date.now() + timeoutMs;
    /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
    while (Date.now() < deadline) {
      if (test(said())) return;
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw new Error(`Timed out waiting for ${what} on ${chatId}.`);
  };
  const send = (text: string) =>
    input.post(messageReceived({ chatId, from, text, at: Date.now() }));
  const before = said().length;
  await send(input.first ?? "hi");
  await waitFor("the consent question", (lines) =>
    lines.slice(before).some((line) => /reply yes/iu.test(line))
  );
  // Past the window in which a message is taken to have crossed the question.
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  const asked = said().length;
  await send(input.name === undefined ? "yes" : `yes, ${input.name}`);
  await waitFor("the thanks", (lines) =>
    lines.slice(asked).some((line) => /you're in/iu.test(line))
  );
  // The welcome's question follows the thanks as its own message, where the market asks one: a
  // year, or what they spend their time on. It is waited for, not given a fixed moment, which a
  // busy machine outruns (then the next thing a harness sends would answer it instead).
  const yearAsked = /year were you born/iu;
  const introAsked = /what do you spend most of your time on/iu;
  const lineAfter = async (
    since: number,
    patterns: readonly RegExp[],
    waitMs: number
  ) => {
    const deadline = Date.now() + Math.min(waitMs, timeoutMs);
    /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
    for (;;) {
      const found = said()
        .slice(since)
        .find((line) => patterns.some((pattern) => pattern.test(line)));
      if (found !== undefined || Date.now() >= deadline) return found;
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  const skipIntro = async () => {
    const at = said().length;
    await send("skip");
    await waitFor("the question skipped", (lines) => lines.length > at);
  };
  const welcome = await lineAfter(asked, [yearAsked, introAsked], 5000);
  if (welcome !== undefined && yearAsked.test(welcome)) {
    const at = said().length;
    await send("1990");
    await waitFor("the year's thanks", (lines) => lines.length > at);
    // The year's thanks carries the get-to-know question where the market asks it.
    if ((await lineAfter(at, [introAsked], 1500)) !== undefined) {
      await skipIntro();
    }
    return;
  }
  if (welcome !== undefined) await skipIntro();
}
