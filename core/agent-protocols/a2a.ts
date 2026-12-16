/**
 * Our A2A server, the pure half (agent protocols, P4; decisions AGP5, AGB-p4-p5-1, AGB-p4-p5-2):
 * another agent reaches one of our people only at the address they turned on,
 * `<origin>/a2a/v1/u/<handle>`, which is the HTTP+JSON binding's base (A2A 1.0 section 11, and 0.3's
 * the same paths under it): `POST .../message:send`, `GET .../tasks/<id>` and
 * `POST .../tasks/<id>:cancel`. What it sends becomes one message in their own chat and does
 * nothing by itself, so a task stays `submitted` until they answer it in their chat
 * (`completed`, with the words they said yes to) or decline it (`rejected`), and the caller may
 * cancel its own. Only text is taken, and on a `send-offer` one data part naming its amount and
 * payee as slots (agents round 2, s2). A2A 1.0 is spoken where the caller sends `A2A-Version: 1.0`,
 * and 0.3 otherwise, as 1.0 says a server does for a caller that names none.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "../control-plane/types";
import { protocolPaths } from "./discovery";

/** The person's own address, the base every binding path goes under. */
const personPathPrefix = `${protocolPaths.a2a}/u`;

export const personAddressOf = (origin: string, handle: string) =>
  `${origin}${personPathPrefix}/${handle}`;

/** A handle is 16 random bytes in base64url: nobody can list them or guess one. */
export const handlePattern = /^[A-Za-z0-9_-]{22}$/u;

/** A task id of ours: a v4 UUID. */
export const taskIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** What our card offers (`core/agent-protocols/discovery.ts`), each a kind of request to a person. */
export const offeredSkills = [
  "request-meeting",
  "send-offer",
  "ask-availability",
] as const;
type OfferedSkill = (typeof offeredSkills)[number];

export type A2aVersion = "1.0" | "0.3";

/** The version a caller speaks: 1.0 where it says so, 0.3 where it says nothing (A2A 1.0, 3.6). */
export function versionOfHeader(header: string | null): A2aVersion | undefined {
  if (header === null || header.trim() === "") return "0.3";
  const named = header.trim();
  if (named === "1.0" || named === "1") return "1.0";
  if (named.startsWith("0.3")) return "0.3";
  return undefined;
}

/** A task's state as our record keeps it; each version spells it its own way. */
type TaskState = "submitted" | "completed" | "rejected" | "canceled";

const stateNames: Readonly<Record<TaskState, string>> = {
  submitted: "TASK_STATE_SUBMITTED",
  completed: "TASK_STATE_COMPLETED",
  rejected: "TASK_STATE_REJECTED",
  canceled: "TASK_STATE_CANCELED",
};

/** What one call to a person's address is, by its path under the address. */
export type PersonCall =
  | { readonly kind: "send" }
  | { readonly kind: "get"; readonly taskId: string }
  | { readonly kind: "cancel"; readonly taskId: string };

/** The binding paths, read from the two segments after the handle. Anything else is nothing. */
export function personCallOf(
  method: string,
  first: string,
  second: string | undefined
): PersonCall | undefined {
  if (second === undefined) {
    return method === "POST" && first === "message:send"
      ? { kind: "send" }
      : undefined;
  }
  if (first !== "tasks") return undefined;
  if (method === "GET" && taskIdPattern.test(second)) {
    return { kind: "get", taskId: second };
  }
  const cancelled = /^(.+):cancel$/u.exec(second)?.[1];
  if (method === "POST" && cancelled !== undefined) {
    return taskIdPattern.test(cancelled)
      ? { kind: "cancel", taskId: cancelled }
      : undefined;
  }
  return undefined;
}

const textPart = z.union([
  z.looseObject({ text: z.string(), kind: z.literal("text").optional() }),
  z.looseObject({ kind: z.literal("text"), text: z.string() }),
]);

const messageSchema = z.looseObject({
  messageId: z.string().min(1).max(200),
  contextId: z.string().min(1).max(200).optional(),
  taskId: z.string().min(1).max(200).optional(),
  role: z.enum(["ROLE_USER", "user"]),
  parts: z.array(z.looseObject({})).min(1).max(20),
  metadata: z.looseObject({}).optional(),
});

const sendSchema = z.looseObject({
  message: messageSchema,
  metadata: z.looseObject({}).optional(),
});

/**
 * An offer's money, as named slots (agents round 2, s2; AGR-s2-4): a
 * `send-offer` may carry one data part, `{ "offer": { ... } }`, naming the amount in minor units,
 * its ISO 4217 currency, who is to be paid and what for. Each is the calling agent's own claim,
 * kept apart from its words so a payment can bind to exactly these and show them as not the
 * person's own; nothing is paid on them without the person's yes (R2X8).
 */
export const offerSchema = z.strictObject({
  amount_minor: z.number().int().positive().max(1_000_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  payee: z.string().trim().min(1).max(120),
  purpose: z.string().trim().min(3).max(200),
});
export type InboundOffer = z.infer<typeof offerSchema>;

const dataPart = z.union([
  z.looseObject({ kind: z.literal("data"), data: z.looseObject({}) }),
  z.looseObject({ data: z.looseObject({}), kind: z.undefined().optional() }),
]);
const offerHolder = z.strictObject({ offer: z.unknown() });

/** What a caller sent one of our people: its words and the kind of request it says it is. */
export interface InboundRequest {
  readonly messageId: string;
  readonly contextId: string | undefined;
  readonly text: string;
  readonly skill: OfferedSkill | undefined;
  /** A `send-offer`'s money, as its named slots, where it sent one. */
  readonly offer?: InboundOffer | undefined;
}

/** Why a message was not taken, by A2A's own error names. */
export type InboundRefusal =
  | { readonly code: "invalid"; readonly message: string }
  | { readonly code: "content_type"; readonly message: string }
  | { readonly code: "too_long"; readonly message: string };

const skillHolder = z.looseObject({
  skillId: z.string().optional(),
  skill: z.string().optional(),
});

function skillOf(...metadata: readonly unknown[]): OfferedSkill | undefined {
  for (const one of metadata) {
    const read = skillHolder.safeParse(one);
    if (!read.success) continue;
    const named = read.data.skillId ?? read.data.skill;
    const skill = offeredSkills.find((each) => each === named);
    if (skill !== undefined) return skill;
  }
  return undefined;
}

/**
 * A `message:send` body (A2A 1.0's `SendMessageRequest`, or 0.3's), read: one message from the
 * caller (role user), text parts only, at most `maxChars` in all. Its `skillId` (or `skill`) in the
 * message's or the request's metadata names which of our skills it means; one we do not offer is
 * none. A continuation of an earlier task is refused: each request is its own (AGP5).
 */
export function readSendMessage(
  body: JsonValue,
  maxChars: number
):
  | { readonly ok: true; readonly request: InboundRequest }
  | ({ readonly ok: false } & InboundRefusal) {
  const read = sendSchema.safeParse(body);
  if (!read.success) {
    return {
      ok: false,
      code: "invalid",
      message: "The request is not a message from an agent.",
    };
  }
  const { message, metadata } = read.data;
  if (message.taskId !== undefined) {
    return {
      ok: false,
      code: "invalid",
      message: "Each request is its own task; send a new message instead.",
    };
  }
  const skill = skillOf(message.metadata, metadata);
  const texts: string[] = [];
  const offers: InboundOffer[] = [];
  for (const part of message.parts) {
    const text = textPart.safeParse(part);
    if (text.success) {
      texts.push(text.data.text);
      continue;
    }
    // One data part is taken, and only as an offer's slots on a `send-offer` (AGR-s2-4).
    const data = dataPart.safeParse(part);
    if (!data.success || skill !== "send-offer") {
      return {
        ok: false,
        code: "content_type",
        message:
          "Only text is taken here, and an offer's amount and payee on send-offer.",
      };
    }
    const holder = offerHolder.safeParse(data.data.data);
    const offer = offerSchema.safeParse(holder.data?.offer);
    if (!holder.success || !offer.success || offers.length > 0) {
      return {
        ok: false,
        code: "invalid",
        message:
          "An offer is one data part, { offer: { amount_minor, currency, payee, purpose } }.",
      };
    }
    offers.push(offer.data);
  }
  const text = texts.join("\n").trim();
  if (text === "") {
    return { ok: false, code: "invalid", message: "The message has no words." };
  }
  if (text.length > maxChars) {
    return {
      ok: false,
      code: "too_long",
      message: `A request may be at most ${String(maxChars)} characters.`,
    };
  }
  return {
    ok: true,
    request: {
      messageId: message.messageId,
      contextId: message.contextId,
      text,
      skill,
      offer: offers[0],
    },
  };
}

/** One of our tasks, as our record holds it. */
export interface TaskRecord {
  readonly taskId: string;
  readonly contextId: string;
  readonly state: TaskState;
  readonly updatedAt: Date;
  /** The words the person said yes to, once they answered. */
  readonly reply?: string | undefined;
}

/** What the caller is told of a task's state, in our words. */
const statusWords: Readonly<Record<TaskState, string>> = {
  submitted:
    "Delivered to the person's own chat. Nothing is done without their yes; their answer, if they give one, appears here.",
  completed: "The person answered.",
  rejected: "The person declined this request.",
  canceled: "This request was cancelled.",
};

function agentMessage(
  version: A2aVersion,
  messageId: string,
  text: string,
  context: { readonly taskId: string; readonly contextId: string }
): JsonObject {
  return version === "1.0"
    ? {
        messageId,
        role: "ROLE_AGENT",
        parts: [{ text }],
        taskId: context.taskId,
        contextId: context.contextId,
      }
    : {
        kind: "message",
        messageId,
        role: "agent",
        parts: [{ kind: "text", text }],
        taskId: context.taskId,
        contextId: context.contextId,
      };
}

/** A task as the caller reads it, in the version it speaks. */
export function taskView(task: TaskRecord, version: A2aVersion): JsonObject {
  const context = { taskId: task.taskId, contextId: task.contextId };
  const status: JsonObject = {
    state: version === "1.0" ? stateNames[task.state] : task.state,
    message: agentMessage(
      version,
      `${task.taskId}-status`,
      statusWords[task.state],
      context
    ),
    timestamp: task.updatedAt.toISOString(),
  };
  const artifacts =
    task.state === "completed" && task.reply !== undefined
      ? [
          version === "1.0"
            ? {
                artifactId: `${task.taskId}-answer`,
                name: "answer",
                parts: [{ text: task.reply }],
              }
            : {
                artifactId: `${task.taskId}-answer`,
                name: "answer",
                parts: [{ kind: "text", text: task.reply }],
              },
        ]
      : undefined;
  const base = { id: task.taskId, contextId: task.contextId, status };
  const view = version === "1.0" ? base : { kind: "task", ...base };
  return artifacts === undefined ? view : { ...view, artifacts };
}

/** `message:send`'s answer: 1.0 wraps the task (`{ task }`), 0.3 sends it as it is. */
export function sendAnswer(task: TaskRecord, version: A2aVersion): JsonObject {
  const view = taskView(task, version);
  return version === "1.0" ? { task: view } : view;
}

/** A2A's errors on the HTTP+JSON binding: the HTTP status, and an error body naming it. */
export const a2aErrors = {
  invalid: { status: 400, reason: "INVALID_ARGUMENT", code: -32_602 },
  content_type: { status: 415, reason: "INVALID_ARGUMENT", code: -32_005 },
  too_long: { status: 413, reason: "INVALID_ARGUMENT", code: -32_602 },
  unauthenticated: { status: 401, reason: "UNAUTHENTICATED", code: -32_600 },
  not_found: { status: 404, reason: "NOT_FOUND", code: -32_001 },
  not_cancelable: { status: 409, reason: "FAILED_PRECONDITION", code: -32_002 },
  version: { status: 400, reason: "VERSION_NOT_SUPPORTED", code: -32_009 },
  rate: { status: 429, reason: "RESOURCE_EXHAUSTED", code: -32_603 },
  unavailable: { status: 503, reason: "UNAVAILABLE", code: -32_603 },
} as const;

export type A2aError = keyof typeof a2aErrors;

/** The error's body: our words only, never anything the caller sent. */
export function errorBody(error: A2aError, message: string): JsonObject {
  const { status, reason, code } = a2aErrors[error];
  return { error: { code: status, status: reason, message, a2aCode: code } };
}

/**
 * The bearer challenge on a refused call (RFC 6750): a JWT the calling agent signs itself, its key
 * in its own origin's key set (AGB-p4-p5-2). The realm is the person's address.
 */
export function peerChallenge(realm: string, invalid: boolean) {
  return `Bearer realm="${realm}"${invalid ? ', error="invalid_token"' : ""}`;
}
