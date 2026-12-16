/**
 * A real HTTP server that answers like OpenAI, so the real SDK parses real bytes.
 * The event shapes come from streams captured off the live API on 2026-11-04.
 */
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

interface FakeRequest {
  readonly path: string;
  readonly body: JsonObject;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export type FakeReply =
  | { readonly kind: "text"; readonly text: string; readonly chunks?: number }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly args: string;
      /** A call id of the test's choosing, to act out a vendor that sends one id twice. */
      readonly callId?: string;
    }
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
  /** Streams some text and then says nothing more, until the client gives up. */
  | { readonly kind: "hang_after_text"; readonly text: string }
  /** The vendor declines to answer, as a refusal part with no text at all. */
  | { readonly kind: "refusal"; readonly refusal: string }
  /** Text that the vendor stops early, because it ran out of output tokens. */
  | { readonly kind: "cut_off"; readonly text: string }
  | {
      readonly kind: "json";
      readonly body: JsonValue;
      readonly delayMs?: number;
    }
  /** Worked out from what was asked, for a call whose answer depends on what it reads. */
  | {
      readonly kind: "from_request";
      readonly reply: (request: FakeRequest) => FakeReply;
    }
  /** For calls whose order cannot be known: one reply for Decisions, and one for anything else. */
  | {
      readonly kind: "by_endpoint";
      readonly decisions: FakeReply;
      readonly otherwise: FakeReply;
    };

function sseEvent(type: string, data: JsonObject) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

/**
 * What a call says it used, where a test prices it as a vendor's call is priced (decision LQC6): the
 * input, how much of it the cache read and wrote, and the output. Left out, the few tokens every
 * fake answer reports.
 */
export interface FakeUsage {
  readonly input: number;
  readonly cached: number;
  readonly cacheWrite: number;
  readonly output: number;
}

const fewTokens: FakeUsage = { input: 12, cached: 4, cacheWrite: 0, output: 3 };

function responseShell(
  id: string,
  model: string,
  status: string,
  output: JsonValue[],
  used: FakeUsage = fewTokens
) {
  return {
    id,
    object: "response",
    created_at: 1_793_796_392,
    status,
    error: null,
    incomplete_details: null,
    model,
    output,
    service_tier: "default",
    usage:
      status === "completed"
        ? {
            input_tokens: used.input,
            input_tokens_details: {
              cached_tokens: used.cached,
              cache_write_tokens: used.cacheWrite,
            },
            output_tokens: used.output,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: used.input + used.output,
          }
        : null,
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

/**
 * What a vendor says at once on a call it has taken, before any words: the response created and
 * under way. A harness that holds a call says it, so the call is slow and not hung, which a hedge
 * would copy at its line (HEDGE, decision SS3; B2X10). The events that follow begin again with
 * their own `response.created`, which such a harness leaves out.
 */
export function underWayEvents(model: string) {
  const [created = ""] = textStreamEvents(model, "");
  return [
    created,
    created.replaceAll("response.created", "response.in_progress"),
  ] as const;
}

export function textStreamEvents(model: string, text: string, chunks = 3) {
  const id = "resp_fake";
  const itemId = "msg_fake";
  let sequence = 0;
  const next = () => {
    sequence += 1;
    return sequence;
  };
  return [
    sseEvent("response.created", {
      response: responseShell(id, model, "in_progress", []),
      sequence_number: next(),
    }),
    sseEvent("response.output_item.added", {
      item: {
        id: itemId,
        type: "message",
        status: "in_progress",
        content: [],
        phase: "final_answer",
        role: "assistant",
      },
      output_index: 0,
      sequence_number: next(),
    }),
    sseEvent("response.content_part.added", {
      content_index: 0,
      item_id: itemId,
      output_index: 0,
      part: { type: "output_text", annotations: [], logprobs: [], text: "" },
      sequence_number: next(),
    }),
    ...splitText(text, chunks).map((delta) =>
      sseEvent("response.output_text.delta", {
        content_index: 0,
        delta,
        item_id: itemId,
        logprobs: [],
        output_index: 0,
        sequence_number: next(),
      })
    ),
    sseEvent("response.output_text.done", {
      content_index: 0,
      item_id: itemId,
      logprobs: [],
      output_index: 0,
      text,
      sequence_number: next(),
    }),
    sseEvent("response.output_item.done", {
      item: {
        id: itemId,
        type: "message",
        status: "completed",
        content: [{ type: "output_text", annotations: [], logprobs: [], text }],
        phase: "final_answer",
        role: "assistant",
      },
      output_index: 0,
      sequence_number: next(),
    }),
    sseEvent("response.completed", {
      response: responseShell(id, model, "completed", []),
      sequence_number: next(),
    }),
  ];
}

/**
 * Every call gets an id of its own, as a vendor's do, so nothing that keys on a call's id passes
 * here only because every call had the same one. Each still starts `call_fake`, which the scripts
 * that number their own calls replace.
 */
let callsMade = 0;

export function toolStreamEvents(
  model: string,
  name: string,
  args: string,
  chosenCallId?: string,
  used?: FakeUsage
) {
  const id = "resp_fake";
  const itemId = "fc_fake";
  callsMade += 1;
  const callId = chosenCallId ?? `call_fake_${String(callsMade)}`;
  return [
    sseEvent("response.created", {
      response: responseShell(id, model, "in_progress", []),
      sequence_number: 1,
    }),
    sseEvent("response.output_item.added", {
      item: {
        id: itemId,
        type: "function_call",
        status: "in_progress",
        arguments: "",
        call_id: callId,
        name,
      },
      output_index: 0,
      sequence_number: 2,
    }),
    sseEvent("response.function_call_arguments.delta", {
      delta: args,
      item_id: itemId,
      output_index: 0,
      sequence_number: 3,
    }),
    sseEvent("response.function_call_arguments.done", {
      arguments: args,
      item_id: itemId,
      output_index: 0,
      sequence_number: 4,
    }),
    sseEvent("response.output_item.done", {
      item: {
        id: itemId,
        type: "function_call",
        status: "completed",
        arguments: args,
        call_id: callId,
        name,
      },
      output_index: 0,
      sequence_number: 5,
    }),
    sseEvent("response.completed", {
      response: responseShell(id, model, "completed", [], used),
      sequence_number: 6,
    }),
  ];
}

/** A non-streaming Responses body, for calls that do not stream. */
export function responseJson(model: string, text: string) {
  return {
    ...responseShell("resp_fake", model, "completed", [
      {
        id: "msg_fake",
        type: "message",
        status: "completed",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", annotations: [], logprobs: [], text }],
      },
    ]),
  };
}

/** The same refusal as a body, for calls that do not stream. */
function refusalJson(model: string, refusal: string) {
  return {
    ...responseShell("resp_refused", model, "completed", [
      {
        id: "msg_refused",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "refusal", refusal }],
      },
    ]),
  };
}

function writeStream(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

export interface FakeOpenai {
  readonly requests: FakeRequest[];
  /** Sends a request meant for the vendor to this server instead. */
  readonly fetch: typeof fetch;
  /** What the next requests get, in order. The last entry repeats. */
  script(...replies: readonly FakeReply[]): void;
  close(): Promise<void>;
}

function refusalEvents(model: string, refusal: string) {
  const itemId = "msg_refused";
  return [
    sseEvent("response.created", {
      response: responseShell("resp_refused", model, "in_progress", []),
      sequence_number: 1,
    }),
    sseEvent("response.output_item.added", {
      item: {
        id: itemId,
        type: "message",
        status: "in_progress",
        content: [],
        role: "assistant",
      },
      output_index: 0,
      sequence_number: 2,
    }),
    sseEvent("response.refusal.delta", {
      content_index: 0,
      delta: refusal,
      item_id: itemId,
      output_index: 0,
      sequence_number: 3,
    }),
    sseEvent("response.refusal.done", {
      content_index: 0,
      refusal,
      item_id: itemId,
      output_index: 0,
      sequence_number: 4,
    }),
    sseEvent("response.completed", {
      response: responseShell("resp_refused", model, "completed", []),
      sequence_number: 5,
    }),
  ];
}

/** The same stream, ending as the vendor ends a reply it stopped for length. */
function cutOffEvents(model: string, text: string) {
  const events = textStreamEvents(model, text);
  return [
    ...events.slice(0, -1),
    sseEvent("response.incomplete", {
      response: {
        ...responseShell("resp_cut", model, "incomplete", []),
        incomplete_details: { reason: "max_output_tokens" },
        usage: {
          input_tokens: 1,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 2,
        },
      },
      sequence_number: 99,
    }),
  ];
}

export async function startFakeOpenai(): Promise<FakeOpenai> {
  const requests: FakeRequest[] = [];
  let replies: readonly FakeReply[] = [{ kind: "text", text: "ok" }];
  let served = 0;
  const open = new Set<ServerResponse>();

  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = jsonObjectSchema.parse(raw ? JSON.parse(raw) : {});
      requests.push({
        path: request.url ?? "",
        body,
        headers: request.headers,
      });
      const scripted =
        replies[Math.min(served, replies.length - 1)] ?? replies.at(-1);
      served += 1;
      const chosen =
        scripted?.kind === "by_endpoint"
          ? request.url?.endsWith("/decisions")
            ? scripted.decisions
            : scripted.otherwise
          : scripted;
      const reply =
        chosen?.kind === "from_request"
          ? chosen.reply({
              path: request.url ?? "",
              body,
              headers: request.headers,
            })
          : chosen;
      const model = z.string().catch("unknown").parse(body.model);
      switch (reply?.kind) {
        case "text":
          if (body.stream === true) {
            writeStream(
              response,
              textStreamEvents(model, reply.text, reply.chunks)
            );
          } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(responseJson(model, reply.text)));
          }
          return;
        case "tool":
          writeStream(
            response,
            toolStreamEvents(model, reply.name, reply.args, reply.callId)
          );
          return;
        case "http":
          response.writeHead(reply.status, {
            "content-type": "application/json",
            ...reply.headers,
          });
          response.end(
            JSON.stringify(
              reply.body ?? { error: { message: "fake", type: "fake" } }
            )
          );
          return;
        case "json":
          setTimeout(() => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(reply.body));
          }, reply.delayMs ?? 0);
          return;
        case "broken_stream": {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const events = textStreamEvents(model, reply.text);
          for (const event of events.slice(0, 4)) response.write(event);
          setTimeout(() => response.destroy(), 20);
          return;
        }
        case "hang_after_text": {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const events = textStreamEvents(model, reply.text);
          for (const event of events.slice(0, 4)) response.write(event);
          open.add(response);
          return;
        }
        case "refusal":
          if (body.stream === true) {
            writeStream(response, refusalEvents(model, reply.refusal));
          } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(refusalJson(model, reply.refusal)));
          }
          return;
        case "cut_off":
          writeStream(response, cutOffEvents(model, reply.text));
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
      return fetch(`${origin}${original.pathname}${original.search}`, init);
    },
    script(...next) {
      replies = next;
      served = 0;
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
