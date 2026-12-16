/**
 * Real HTTP servers that answer like Claude, so the real SDKs parse real bytes: the
 * Messages API's server-sent events, and the same events as Bedrock frames them, in its
 * binary event stream with checksums the real decoder verifies. No account was available
 * to capture these from, so the shapes come from the published API reference and from
 * what the SDK's own parser requires. A live test checks them when keys exist.
 */
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { crc32 } from "node:zlib";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

interface FakeClaudeRequest {
  readonly method: string;
  /** The host the client meant to reach, before this server stood in for it. */
  readonly host: string;
  readonly path: string;
  readonly body: JsonObject;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export type FakeClaudeReply =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly chunks?: number;
      /** Thinking comes first, as it does on a model that cannot turn it off. */
      readonly thinking?: boolean;
      readonly inferenceGeo?: string;
    }
  | { readonly kind: "tool"; readonly name: string; readonly args: string }
  | {
      readonly kind: "http";
      readonly status: number;
      readonly body?: JsonValue;
      readonly headers?: Readonly<Record<string, string>>;
    }
  /** Accepts the request and then says nothing, until the client gives up. */
  | { readonly kind: "hang" }
  /** Streams some text and then drops the connection. */
  | { readonly kind: "broken_stream"; readonly text: string }
  /**
   * The model declines, as a stop reason, with no text or after some: the classifiers can stop a
   * reply part-way through.
   */
  | { readonly kind: "refusal"; readonly text?: string }
  /** Text that stops early, because it ran out of output tokens. */
  | { readonly kind: "cut_off"; readonly text: string }
  /** The vendor's own error event, after the stream has started. */
  | { readonly kind: "overloaded_in_stream" };

function usageOf(geo: string | undefined) {
  return {
    input_tokens: 12,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 4,
    output_tokens: 3,
    inference_geo: geo ?? null,
  };
}

function messageStart(model: string, geo?: string) {
  return {
    type: "message_start",
    message: {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: usageOf(geo),
    },
  };
}

function splitText(text: string, chunks: number) {
  const size = Math.max(1, Math.ceil(text.length / chunks));
  const parts: string[] = [];
  for (let start = 0; start < text.length; start += size) {
    parts.push(text.slice(start, start + size));
  }
  return parts;
}

function thinkingEvents(index: number): readonly JsonObject[] {
  return [
    {
      type: "content_block_start",
      index,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index,
      delta: { type: "signature_delta", signature: "fake-signature" },
    },
    { type: "content_block_stop", index },
  ];
}

function textEvents(
  index: number,
  text: string,
  chunks: number
): readonly JsonObject[] {
  return [
    {
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    },
    ...splitText(text, chunks).map((part) => ({
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text: part },
    })),
    { type: "content_block_stop", index },
  ];
}

function closing(stopReason: string): readonly JsonObject[] {
  return [
    {
      type: "message_delta",
      delta: {
        stop_reason: stopReason,
        stop_sequence: null,
        stop_details:
          stopReason === "refusal"
            ? { type: "refusal", category: "cyber" }
            : null,
      },
      usage: { output_tokens: 3 },
    },
    { type: "message_stop" },
  ];
}

function textStream(
  model: string,
  reply: Extract<FakeClaudeReply, { kind: "text" }>
): readonly JsonObject[] {
  const first = reply.thinking ? 1 : 0;
  return [
    messageStart(model, reply.inferenceGeo),
    ...(reply.thinking ? thinkingEvents(0) : []),
    ...textEvents(first, reply.text, reply.chunks ?? 3),
    ...closing("end_turn"),
  ];
}

function toolStream(
  model: string,
  name: string,
  args: string
): readonly JsonObject[] {
  return [
    messageStart(model),
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_fake", name, input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: args },
    },
    { type: "content_block_stop", index: 0 },
    ...closing("tool_use"),
  ];
}

function messageJson(
  model: string,
  content: readonly JsonObject[],
  stopReason: string,
  geo?: string
) {
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model,
    content: [...content],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: usageOf(geo),
  };
}

// Framing ---------------------------------------------------------------------

function sse(event: JsonObject) {
  const name = z.string().parse(event.type);
  return `event: ${name}\ndata: ${JSON.stringify(event)}\n\n`;
}

function eventHeader(name: string, value: string) {
  const nameBytes = Buffer.from(name);
  const valueBytes = Buffer.from(value);
  const size = Buffer.alloc(2);
  size.writeUInt16BE(valueBytes.length);
  return Buffer.concat([
    Buffer.from([nameBytes.length]),
    nameBytes,
    // 7 is the event stream's string type.
    Buffer.from([7]),
    size,
    valueBytes,
  ]);
}

/** One frame of the event stream, with the two checksums a real decoder verifies. */
function eventFrame(
  headers: Readonly<Record<string, string>>,
  payload: string
) {
  const headerBytes = Buffer.concat(
    Object.entries(headers).map(([name, value]) => eventHeader(name, value))
  );
  const payloadBytes = Buffer.from(payload);
  const prelude = Buffer.alloc(8);
  prelude.writeUInt32BE(12 + headerBytes.length + payloadBytes.length + 4, 0);
  prelude.writeUInt32BE(headerBytes.length, 4);
  const preludeCrc = Buffer.alloc(4);
  preludeCrc.writeUInt32BE(crc32(prelude));
  const body = Buffer.concat([prelude, preludeCrc, headerBytes, payloadBytes]);
  const messageCrc = Buffer.alloc(4);
  messageCrc.writeUInt32BE(crc32(body));
  return Buffer.concat([body, messageCrc]);
}

function bedrockChunk(event: JsonObject) {
  return eventFrame(
    {
      ":event-type": "chunk",
      ":content-type": "application/json",
      ":message-type": "event",
    },
    JSON.stringify({
      bytes: Buffer.from(JSON.stringify(event)).toString("base64"),
      p: "abcdefghijklmnopqrstuvwxyz",
    })
  );
}

function bedrockException(type: string, message: string) {
  return eventFrame(
    {
      ":exception-type": type,
      ":content-type": "application/json",
      ":message-type": "exception",
    },
    JSON.stringify({ message })
  );
}

// The servers -----------------------------------------------------------------

/** What the account's retention setting answers with. */
interface RetentionReply {
  readonly status?: number;
  readonly mode?: string;
}

export interface FakeClaude {
  readonly requests: FakeClaudeRequest[];
  /** Sends a request meant for the vendor to this server instead. */
  readonly fetch: typeof fetch;
  /** What the next model requests get, in order. The last entry repeats. */
  script(...replies: readonly FakeClaudeReply[]): void;
  /** Only the requests that carried a person's words. */
  modelRequests(): readonly FakeClaudeRequest[];
  /** What this account's retention setting reads. Bedrock only. */
  setRetention(reply: RetentionReply): void;
  close(): Promise<void>;
}

type Transport = "messages" | "bedrock";

const invokePath = /^\/model\/([^/]+)\/(invoke|invoke-with-response-stream)$/u;

function wantedModel(transport: Transport, path: string, body: JsonObject) {
  if (transport === "messages") {
    return z.string().catch("unknown").parse(body.model);
  }
  return decodeURIComponent(invokePath.exec(path)?.[1] ?? "unknown");
}

function wantsStream(transport: Transport, path: string, body: JsonObject) {
  return transport === "messages"
    ? body.stream === true
    : path.endsWith("invoke-with-response-stream");
}

function startStream(transport: Transport, response: ServerResponse) {
  response.writeHead(200, {
    "content-type":
      transport === "messages"
        ? "text/event-stream"
        : "application/vnd.amazon.eventstream",
  });
}

function writeEvent(
  transport: Transport,
  response: ServerResponse,
  event: JsonObject
) {
  response.write(transport === "messages" ? sse(event) : bedrockChunk(event));
}

function writeEvents(
  transport: Transport,
  response: ServerResponse,
  events: readonly JsonObject[]
) {
  startStream(transport, response);
  for (const event of events) writeEvent(transport, response, event);
  response.end();
}

async function startFake(transport: Transport): Promise<FakeClaude> {
  const requests: FakeClaudeRequest[] = [];
  let replies: readonly FakeClaudeReply[] = [{ kind: "text", text: "ok" }];
  let served = 0;
  let retention: RetentionReply = { mode: "none" };
  const open = new Set<ServerResponse>();

  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = request.url ?? "";
      const body = jsonObjectSchema.parse(raw ? JSON.parse(raw) : {});
      requests.push({
        method: request.method ?? "",
        host: z
          .string()
          .catch("")
          .parse(request.headers["x-fake-original-host"]),
        path,
        body,
        headers: request.headers,
      });
      if (transport === "bedrock" && path === "/data-retention") {
        response.writeHead(retention.status ?? 200, {
          "content-type": "application/json",
        });
        response.end(
          JSON.stringify(
            retention.mode
              ? { mode: retention.mode, updated_at: "2026-11-04T00:00:00.000Z" }
              : { message: "denied" }
          )
        );
        return;
      }
      const reply =
        replies[Math.min(served, replies.length - 1)] ?? replies.at(-1);
      served += 1;
      const model = wantedModel(transport, path, body);
      const stream = wantsStream(transport, path, body);
      switch (reply?.kind) {
        case "text":
          if (stream) {
            writeEvents(transport, response, textStream(model, reply));
          } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify(
                messageJson(
                  model,
                  [
                    ...(reply.thinking
                      ? [
                          {
                            type: "thinking",
                            thinking: "",
                            signature: "fake-signature",
                          },
                        ]
                      : []),
                    { type: "text", text: reply.text },
                  ],
                  "end_turn",
                  reply.inferenceGeo
                )
              )
            );
          }
          return;
        case "tool":
          if (stream) {
            writeEvents(
              transport,
              response,
              toolStream(model, reply.name, reply.args)
            );
          } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify(
                messageJson(
                  model,
                  [
                    {
                      type: "tool_use",
                      id: "toolu_fake",
                      name: reply.name,
                      input: jsonObjectSchema.parse(JSON.parse(reply.args)),
                    },
                  ],
                  "tool_use"
                )
              )
            );
          }
          return;
        case "http":
          response.writeHead(reply.status, {
            "content-type": "application/json",
            ...reply.headers,
          });
          response.end(
            JSON.stringify(
              reply.body ??
                (transport === "messages"
                  ? {
                      type: "error",
                      error: { type: "api_error", message: "fake" },
                    }
                  : { message: "fake" })
            )
          );
          return;
        case "broken_stream":
          startStream(transport, response);
          for (const event of textStream(model, {
            kind: "text",
            text: reply.text,
            chunks: 2,
          }).slice(0, 3)) {
            writeEvent(transport, response, event);
          }
          setTimeout(() => response.destroy(), 20);
          return;
        case "refusal":
          if (stream) {
            writeEvents(transport, response, [
              messageStart(model),
              ...(reply.text === undefined ? [] : textEvents(0, reply.text, 2)),
              ...closing("refusal"),
            ]);
          } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify(
                messageJson(
                  model,
                  reply.text === undefined
                    ? []
                    : [{ type: "text", text: reply.text }],
                  "refusal"
                )
              )
            );
          }
          return;
        case "cut_off":
          writeEvents(transport, response, [
            messageStart(model),
            ...textEvents(0, reply.text, 2),
            ...closing("max_tokens"),
          ]);
          return;
        case "overloaded_in_stream":
          startStream(transport, response);
          writeEvent(transport, response, messageStart(model));
          if (transport === "messages") {
            response.write(
              sse({
                type: "error",
                error: { type: "overloaded_error", message: "Overloaded" },
              })
            );
          } else {
            response.write(
              bedrockException("throttlingException", "Too many tokens")
            );
          }
          response.end();
          return;
        case "hang":
        default:
          open.add(response);
          return;
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  const origin = `http://127.0.0.1:${String(port)}`;

  return {
    requests,
    fetch: (input, init) => {
      const original = new URL(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);
      headers.set("x-fake-original-host", original.hostname);
      return fetch(`${origin}${original.pathname}${original.search}`, {
        ...init,
        headers,
      });
    },
    script(...next) {
      replies = next;
      served = 0;
    },
    modelRequests: () =>
      requests.filter((request) => request.path !== "/data-retention"),
    setRetention(reply) {
      retention = reply;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const response of open) response.destroy();
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** The Messages API, as first-party Claude speaks it. */
export function startFakeAnthropic() {
  return startFake("messages");
}

/** Claude on Bedrock's runtime endpoint, plus the control plane's retention setting. */
export function startFakeBedrock() {
  return startFake("bedrock");
}

/** The Messages stream, as bytes, for a contract test with a canned reply. */
export function messagesStreamBytes(model: string, text: string) {
  return textStream(model, { kind: "text", text }).map(sse).join("");
}

/** The same stream in Bedrock's frames, for a contract test with a canned reply. */
export function bedrockStreamBytes(model: string, text: string) {
  return Buffer.concat(
    textStream(model, { kind: "text", text }).map(bedrockChunk)
  );
}

export function messageBody(model: string, text: string) {
  return messageJson(model, [{ type: "text", text }], "end_turn");
}
