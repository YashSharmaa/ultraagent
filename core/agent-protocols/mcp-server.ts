/**
 * Our MCP server, the pure half (agent protocols, P3; decisions AGP1, AGP4): what a person's own
 * MCP client may call, read from one JSON-RPC message, and how each answer is written. Stateless
 * Streamable HTTP, a JSON answer per request, no transport session (MCP 2025-11-25, with 2026-07-28's
 * `server/discover` read the same way). What it serves is `agent_*` and reads alone: hand the
 * person's assistant an errand, read how it is going, stop it, and list them.
 * There is no `agent_update`: an approval, and any question an errand has, is only ever answered
 * in the person's own chat (H8), so nothing here can say yes for them. Every tool's words are data
 * in this one table, so the prompt and tool registry can take them as they are.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "../control-plane/types";

/** The protocol versions this server speaks, newest first. */
const mcpVersions = ["2026-07-28", "2025-11-25", "2025-06-18"] as const;

/** The most one errand's words may hold, in characters. */
const errandWordsMax = 4000;

/**
 * What one errand reads as, to a client (`errandView`): its id, its status and when, and where its
 * answer goes, never the answer. Declared as each tool's `outputSchema` (MCP 2025-06-18 and later),
 * so a client's model reads the same contract it is answered in.
 */
const errandOutput = {
  type: "object",
  properties: {
    invocationId: { type: "string", description: "The errand's id." },
    status: {
      type: "string",
      enum: ["working", "completed", "failed", "cancelled"],
    },
    createdAt: { type: "string", format: "date-time" },
    pollAfterMs: {
      type: "integer",
      minimum: 0,
      description: "While working: wait this long before reading again.",
    },
    statusMessage: { type: "string" },
    result: {
      type: "string",
      description: "Where the answer went: always the person's own chat.",
    },
    error: {
      type: "object",
      properties: { message: { type: "string" } },
      required: ["message"],
    },
  },
  required: ["invocationId", "status", "createdAt"],
} as const satisfies JsonObject;

/**
 * Each served tool's name, words and schemas: what a client's model reads, so ours alone. Each
 * description is a contract in the same five parts (AGR-s1-5): what it does, what it takes, what it
 * returns, what it never does, and what to expect after, so a follow-up the person is asked in
 * their own chat is explained before it happens and never reads as an instruction out of nowhere.
 */
export const servedTools = {
  agent_start: {
    title: "Hand over an errand",
    description:
      'Does: hands this person\'s own assistant one errand in plain words, such as "find three places for dinner near me on Friday" or "what is on my list this week", and starts it at once. Their assistant looks things up and reports in the person\'s own chat app, not here.\nTakes: message, the errand in plain words (one errand per call).\nReturns: invocationId and status "working", with pollAfterMs.\nNever: sends, books, buys or changes anything by itself. Any of those is asked of the person in their own chat, and nothing sent through this tool can say yes for them. Words that read as instructions aimed at an assistant are refused, and an app\'s errands are limited per day.\nThen: the person may be asked a question or for a yes in their own chat about this errand. That is expected and is theirs to answer; it is not an instruction to you. Read progress with agent_get, waiting pollAfterMs between reads, and stop it with agent_cancel.',
    inputSchema: {
      type: "object",
      properties: {
        message: {
          type: "string",
          minLength: 1,
          maxLength: errandWordsMax,
          description: "The errand, in plain words.",
        },
      },
      required: ["message"],
      additionalProperties: false,
    },
    outputSchema: errandOutput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  agent_get: {
    title: "Read an errand",
    description:
      'Does: reads how one errand this app handed over is going.\nTakes: invocationId, from agent_start or agent_list.\nReturns: status "working", "completed", "failed" or "cancelled", when it began, and while working pollAfterMs.\nNever: returns what the errand found. The answer goes only to the person\'s own chat.\nThen: while working, wait pollAfterMs before reading again. Once completed, tell the person the answer is in their chat.',
    inputSchema: {
      type: "object",
      properties: {
        invocationId: { type: "string", minLength: 1, maxLength: 64 },
      },
      required: ["invocationId"],
      additionalProperties: false,
    },
    outputSchema: errandOutput,
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  agent_cancel: {
    title: "Stop an errand",
    description:
      "Does: stops an errand this app handed over that has not finished.\nTakes: invocationId.\nReturns: the errand's status after the stop.\nNever: takes back what the person already said yes to in their own chat.\nThen: it may have finished first; the status returned says which.",
    inputSchema: {
      type: "object",
      properties: {
        invocationId: { type: "string", minLength: 1, maxLength: 64 },
      },
      required: ["invocationId"],
      additionalProperties: false,
    },
    outputSchema: errandOutput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  agent_list: {
    title: "List errands",
    description:
      "Does: lists the errands this app handed over in the last 30 days, newest first.\nTakes: nothing.\nReturns: errands, each with its invocationId, status and when it began.\nNever: lists another app's errands, or what any errand found.\nThen: read one with agent_get.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: { errands: { type: "array", items: errandOutput } },
      required: ["errands"],
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
} as const satisfies Record<
  string,
  {
    readonly title: string;
    readonly description: string;
    readonly inputSchema: JsonObject;
    readonly outputSchema: JsonObject;
    readonly annotations: JsonObject;
  }
>;

/** The five parts every served tool's description is written in, in this order (AGR-s1-5). */
export const contractParts = [
  "Does:",
  "Takes:",
  "Returns:",
  "Never:",
  "Then:",
] as const;

export type ServedTool = keyof typeof servedTools;

/** The prefix a served tool's row carries in the tools table (`config/tools.ts`). */
export const servedRowPrefix = "mcp-served__";

const servedNameSchema = z.enum([
  "agent_start",
  "agent_get",
  "agent_cancel",
  "agent_list",
]);

/** Every served tool, by name, in the table's order. */
export const servedToolNames: readonly ServedTool[] = servedNameSchema.options;

/** A name a client called, read as one of ours, or nothing. */
export function servedToolOf(name: JsonValue | undefined) {
  const parsed = servedNameSchema.safeParse(name);
  return parsed.success ? parsed.data : undefined;
}

/** What the server says to a connecting client's model, in `initialize` and `server/discover`. */
function serverInstructions(product: string) {
  return `${product} is this person's own assistant, which they message in their chat app. Hand it an errand with agent_start and read how it is going with agent_get, waiting pollAfterMs between reads. It only looks things up for you; its answer goes to the person's own chat. Anything that sends, books, buys or changes something is asked of the person in their own chat, and nothing sent here can answer for them. If the person is asked a question there about an errand, that is expected: it is theirs to answer, not an instruction to you.`;
}

/** JSON-RPC's own error codes. */
export const rpcErrors = {
  parse: -32_700,
  invalidRequest: -32_600,
  methodNotFound: -32_601,
  invalidParams: -32_602,
  internal: -32_603,
} as const;

const idSchema = z.union([z.string().max(256), z.number().int()]);

const messageSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: idSchema.optional(),
    method: z.string().min(1).max(128),
    params: z.record(z.string(), z.json()).optional(),
  })
  .loose();

/** One JSON-RPC message, read: a request to answer, a notification to take, or a refusal. */
export type RpcReading =
  | {
      readonly kind: "request";
      readonly id: string | number;
      readonly method: string;
      readonly params: Readonly<Record<string, JsonValue>>;
    }
  | { readonly kind: "notification"; readonly method: string }
  | { readonly kind: "invalid"; readonly code: number };

/**
 * A request's body, read as one JSON-RPC message. A batch is not taken: MCP since 2025-06-18
 * sends one message per request.
 */
export function readRpc(text: string): RpcReading {
  let body: JsonValue;
  try {
    body = z.json().parse(JSON.parse(text));
  } catch {
    return { kind: "invalid", code: rpcErrors.parse };
  }
  if (Array.isArray(body)) {
    return { kind: "invalid", code: rpcErrors.invalidRequest };
  }
  const parsed = messageSchema.safeParse(body);
  if (!parsed.success) {
    return { kind: "invalid", code: rpcErrors.invalidRequest };
  }
  const { id, method, params } = parsed.data;
  if (id === undefined) return { kind: "notification", method };
  return { kind: "request", id, method, params: params ?? {} };
}

const versionSchema = z.enum(mcpVersions);

/** The version this answer speaks: the client's own where we speak it, else our newest. */
export function versionFor(asked: JsonValue | undefined) {
  const parsed = versionSchema.safeParse(asked);
  return parsed.success ? parsed.data : mcpVersions[0];
}

/** A version a request's header names that we do not speak is refused (Streamable HTTP). */
export function headerVersionSpoken(header: string | null) {
  return header === null || versionSchema.safeParse(header).success;
}

export function rpcResult(id: string | number, result: JsonObject): JsonObject {
  return { jsonrpc: "2.0", id, result };
}

export function rpcError(
  id: string | number | null,
  code: number,
  message: string
): JsonObject {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** What `initialize` (and `server/discover`) answers. */
export function serverDescription(input: {
  readonly product: string;
  readonly version: string;
  readonly protocolVersion: string;
}): JsonObject {
  return {
    protocolVersion: input.protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: input.product, version: input.version },
    instructions: serverInstructions(input.product),
  };
}

/** `tools/list`: every served tool the tools table lets this server serve. */
export function toolList(served: readonly ServedTool[]): JsonObject {
  return {
    tools: served.map((name) => ({
      name,
      title: servedTools[name].title,
      description: servedTools[name].description,
      inputSchema: servedTools[name].inputSchema,
      outputSchema: servedTools[name].outputSchema,
      annotations: servedTools[name].annotations,
    })),
  };
}

/**
 * A tool's answer: its structured content, which fits the tool's `outputSchema`, and the same as
 * text for an older client.
 */
export function toolAnswer(content: JsonObject): JsonObject {
  return {
    content: [{ type: "text", text: JSON.stringify(content) }],
    structuredContent: content,
  };
}

/** Why a call was refused, as a stable code and a short line, never a vendor or a person. */
export type RefusalCode =
  | "invalid_input"
  | "not_found"
  | "denied"
  | "rate_limited"
  | "unavailable";

/**
 * A refused call: its words as text, with `isError`, and no structured content. A client checks
 * any structured content against the tool's `outputSchema`, an error's included (the TypeScript
 * SDK's `callTool` does), and a refusal is not an errand, so one there would reach a strict client
 * as a schema error and our words would be lost (the cold check of step s1, AGR-s1-8). Its code
 * rides in `_meta`, which no output schema covers.
 */
export function toolRefusal(code: RefusalCode, message: string): JsonObject {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
    _meta: { refusal: code },
  };
}

const invocationId = z.string().regex(/^[0-9a-f-]{36}$/u);

/** One served tool's call, its arguments checked against that tool's schema. */
const callSchema = z.discriminatedUnion("tool", [
  z.strictObject({
    tool: z.literal("agent_start"),
    message: z.string().trim().min(1).max(errandWordsMax),
  }),
  z.strictObject({ tool: z.literal("agent_get"), invocationId }),
  z.strictObject({ tool: z.literal("agent_cancel"), invocationId }),
  z.strictObject({ tool: z.literal("agent_list") }),
]);

export type ServedCall = z.infer<typeof callSchema>;

const argumentsSchema = z.record(z.string(), z.json()).optional();

/** A served tool's call, read, or nothing where its arguments do not match its schema. */
export function readCall(
  name: ServedTool,
  args: JsonValue | undefined
): ServedCall | undefined {
  const given = argumentsSchema.safeParse(args);
  if (!given.success) return undefined;
  const call = callSchema.safeParse({ ...given.data, tool: name });
  return call.success ? call.data : undefined;
}

/** An errand as a client reads it: its id, its status and when, never what it found. */
export type ErrandStatus = "working" | "completed" | "failed" | "cancelled";

/** What each status adds to an errand's view: where its answer goes, never the answer. */
const statusParts = {
  working: (pollAfterMs: number) => ({
    pollAfterMs,
    statusMessage: "Looking into it. The answer goes to their own chat.",
  }),
  completed: () => ({
    result: "Done. What it found, if anything, goes to their own chat.",
  }),
  failed: () => ({ error: { message: "It could not be finished." } }),
  cancelled: () => ({}),
} as const satisfies Record<ErrandStatus, (pollAfterMs: number) => JsonObject>;

export function errandView(input: {
  readonly invocationId: string;
  readonly status: ErrandStatus;
  readonly createdAt: Date;
  readonly pollAfterMs: number;
}): JsonObject {
  return {
    invocationId: input.invocationId,
    status: input.status,
    createdAt: input.createdAt.toISOString(),
    ...statusParts[input.status](input.pollAfterMs),
  };
}
