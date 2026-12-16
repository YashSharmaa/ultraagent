/**
 * Linq's webhooks. Standard Webhooks signatures over the raw bytes, a five minute
 * window, and at-least-once delivery. Nothing in the body is read before the signature
 * has passed, and what comes out is neutral: the rest of the system never sees `parts`.
 *
 * Read from docs.linqapp.com/channel/imessage/guides/webhooks and its events page, and
 * from the types in @linqapp/sdk 0.47.1. No Linq key exists yet, so none of this has
 * met the live service.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type {
  ChannelEvent,
  ConversationRef,
  InboundAttachment,
  InboundWebhook,
  WebhookReceipt,
} from "@core/ports/channel";
import type { AdapterDeps } from "@core/ports/common";
import { emojiByTapback, encodeHint } from "./capabilities";
import type { LinqTransport } from "./capabilities";

/** The doc's own limit. Clocks can run either side of it. */
const signatureToleranceMs = 5 * 60 * 1000;
/** A message Linq recovered late is history, unless they could still be waiting on it. */
const reconciledAnswerWindowMs = 10 * 60 * 1000;

const accepted = (events: readonly ChannelEvent[]): WebhookReceipt => ({
  outcome: "accepted",
  events,
});
const refused = (status: number): WebhookReceipt => ({
  outcome: "rejected",
  status,
});

function secretKey(secret: string) {
  return Buffer.from(
    secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret,
    "base64"
  );
}

/**
 * Any `v1` signature in the header may match, because a provider rotating its secret
 * signs with both. The comparison is over the encoded text, so there is only ever one
 * way to spell a valid signature.
 */
function signatureMatches(input: {
  readonly secret: string;
  readonly id: string;
  readonly timestamp: string;
  readonly body: Uint8Array;
  readonly header: string;
}) {
  const key = secretKey(input.secret);
  if (key.length === 0) return false;
  const expected = Buffer.from(
    createHmac("sha256", key)
      .update(`${input.id}.${input.timestamp}.`)
      .update(input.body)
      .digest("base64")
  );
  return input.header.split(" ").some((entry) => {
    const [version, signature] = entry.split(",", 2);
    if (version !== "v1" || !signature) return false;
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// What arrives ------------------------------------------------------------------

const handleSchema = z.looseObject({
  handle: z.string().min(1),
  is_me: z.boolean().nullish(),
});

const chatSchema = z.looseObject({
  id: z.string().min(1),
  is_group: z.boolean().nullish(),
  owner_handle: handleSchema.nullish(),
});

const textPartSchema = z.looseObject({
  type: z.literal("text"),
  value: z.string(),
});
const linkPartSchema = z.looseObject({
  type: z.literal("link"),
  value: z.string(),
});
const mediaPartSchema = z.looseObject({
  type: z.literal("media"),
  id: z.string().min(1),
  url: z.string().min(1),
  filename: z.string().nullish(),
  mime_type: z.string().min(1),
  size_bytes: z.number().nullish(),
});
/** An app card, a payment or anything newer. None of it is words or a file. */
const otherPartSchema = z.looseObject({ type: z.string() });

const messageSchema = z.looseObject({
  id: z.string().min(1),
  chat: chatSchema,
  direction: z.enum(["inbound", "outbound"]),
  parts: z.array(
    z.union([textPartSchema, linkPartSchema, mediaPartSchema, otherPartSchema])
  ),
  sender_handle: handleSchema,
  service: z.string().nullish(),
  sent_at: z.string().nullish(),
  reconciled_at: z.string().nullish(),
  zero_retention: z.boolean().nullish(),
});

/** On a zero-retention line these come with empty parts, so parts are not read. */
const statusSchema = z.looseObject({
  id: z.string().min(1),
  chat: chatSchema,
  service: z.string().nullish(),
});

const failedSchema = z.looseObject({
  message_id: z.string().min(1),
  chat_id: z.string().nullish(),
  code: z.number(),
  service: z.string().nullish(),
  failed_at: z.string().nullish(),
});

const editedSchema = z.looseObject({
  id: z.string().min(1),
  chat: chatSchema,
  direction: z.enum(["inbound", "outbound"]),
  sender_handle: handleSchema,
  part: z.looseObject({ index: z.number(), text: z.string() }),
  edited_at: z.string().min(1),
});

const reactionSchema = z.looseObject({
  chat_id: z.string().min(1),
  message_id: z.string().min(1),
  reaction_id: z.string().nullish(),
  reaction_type: z.string(),
  custom_emoji: z.string().nullish(),
  is_from_me: z.boolean(),
  from: z.string().nullish(),
  from_handle: handleSchema.nullish(),
  service: z.string().nullish(),
  reacted_at: z.string().nullish(),
});

const lineSchema = z.looseObject({
  phone_number: z.string().min(1),
  new_status: z.enum(["ACTIVE", "FLAGGED"]),
  new_reputation: z.enum(["HEALTHY", "AT_RISK", "CRITICAL"]),
  changed_at: z.string().min(1),
});

const envelope = {
  event_id: z.string().min(1),
  created_at: z.string().min(1),
} as const;

/** Every event this reads. A subscription can carry more, and none of that is a person. */
const readEventSchema = z.discriminatedUnion("event_type", [
  z.looseObject({
    ...envelope,
    event_type: z.literal("message.received"),
    data: messageSchema,
  }),
  z.looseObject({
    ...envelope,
    event_type: z.literal("message.edited"),
    data: editedSchema,
  }),
  z.looseObject({
    ...envelope,
    event_type: z.enum(["message.sent", "message.delivered", "message.read"]),
    data: statusSchema,
  }),
  z.looseObject({
    ...envelope,
    event_type: z.literal("message.failed"),
    data: failedSchema,
  }),
  z.looseObject({
    ...envelope,
    event_type: z.enum(["reaction.added", "reaction.removed"]),
    data: reactionSchema,
  }),
  z.looseObject({
    ...envelope,
    event_type: z.literal("phone_number.status_updated"),
    data: lineSchema,
  }),
]);

const readEventTypes: ReadonlySet<string> = new Set([
  "message.received",
  "message.edited",
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  "reaction.added",
  "reaction.removed",
  "phone_number.status_updated",
]);

const eventTypeSchema = z.looseObject({ event_type: z.string() });

type ParsedMessage = z.infer<typeof messageSchema>;

// What it means ------------------------------------------------------------------

const e164Pattern = /^\+[1-9]\d{6,14}$/u;

/**
 * Read from the event, and nothing else is taken as iMessage. A service this does not
 * know, or none at all, gets the transport that proves the least.
 */
function transportOf(service: string | null | undefined): LinqTransport {
  if (service === "iMessage") return "imessage";
  if (service === "RCS") return "rcs";
  return "sms";
}

/** An Apple ID is an email, and the case of an email means nothing. */
function senderKey(handle: string) {
  return handle.includes("@") ? handle.toLowerCase() : handle;
}

/**
 * The number, when the channel itself says this sender holds it. Apple authenticates an
 * iMessage sender, and SMS proves nothing. RCS is carried here and stops at the entry
 * gate, which is off for it until a market's config turns it on.
 */
function verifiedPhoneOf(handle: string, transport: LinqTransport) {
  return transport !== "sms" && e164Pattern.test(handle) ? handle : undefined;
}

/**
 * Linq's types let this be absent or null, and no real payload has been seen. Only a chat
 * it says is direct counts as one: two people in a chat taken for direct would share one
 * conversation, and a person's words would reach whoever wrote next.
 */
function isDirectChat(chat: z.infer<typeof chatSchema>) {
  return chat.is_group === false;
}

function conversationOf(
  chat: z.infer<typeof chatSchema>,
  transport: LinqTransport
): ConversationRef {
  return {
    channel: "imessage",
    conversationId: chat.id,
    deliveryHint: encodeHint({
      transport,
      group: !isDirectChat(chat),
      line: chat.owner_handle?.handle,
    }),
  };
}

/** Linq's own opt-out keywords, as its error 2024 page gives them. */
const optOutKeywords: ReadonlySet<string> = new Set([
  "STOP",
  "UNSUBSCRIBE",
  "OPTOUT",
  "CANCEL",
  "END",
  "QUIT",
]);

function isOptOutKeyword(text: string) {
  const trimmed = text.trim();
  return optOutKeywords.has(trimmed) || /^opt[\s-]?out$/iu.test(trimmed);
}

function attachmentKind(mediaType: string, name: string | null | undefined) {
  if (mediaType.startsWith("image/")) return "image" as const;
  if (mediaType.startsWith("video/")) return "video" as const;
  if (mediaType.startsWith("audio/")) {
    return mediaType === "audio/x-caf" || /^audio message/iu.test(name ?? "")
      ? ("voice" as const)
      : ("audio" as const);
  }
  return "document" as const;
}

/** What the adapter needs back to read a file: its id, and its link for one read. */
export const attachmentReferenceSchema = z.strictObject({
  id: z.string().min(1),
  url: z.string().min(1),
});

function attachmentsOf(message: ParsedMessage): readonly InboundAttachment[] {
  return message.parts.flatMap((part): readonly InboundAttachment[] => {
    const media = mediaPartSchema.safeParse(part);
    if (!media.success) return [];
    const { id, url, filename, mime_type: mediaType, size_bytes } = media.data;
    return [
      {
        kind: attachmentKind(mediaType, filename),
        mediaType,
        reference: Buffer.from(
          JSON.stringify(attachmentReferenceSchema.parse({ id, url }))
        ).toString("base64url"),
        bytes: size_bytes ?? undefined,
        name: filename ?? undefined,
        readOnce: message.zero_retention === true,
      },
    ];
  });
}

/** Linq lets a person's words arrive as text or as a link, and both are what they said. */
function textOf(message: ParsedMessage) {
  return message.parts
    .flatMap((part) => {
      const text = textPartSchema.safeParse(part);
      if (text.success) return [text.data.value];
      const link = linkPartSchema.safeParse(part);
      return link.success ? [link.data.value] : [];
    })
    .join("\n");
}

function inbound(
  message: ParsedMessage,
  createdAt: string,
  now: number
): readonly ChannelEvent[] {
  // What we sent ourselves comes back through here on some lines. It is not a person.
  if (message.direction !== "inbound" || message.sender_handle.is_me === true) {
    return [];
  }
  const transport = transportOf(message.service);
  const conversation = conversationOf(message.chat, transport);
  const senderId = senderKey(message.sender_handle.handle);
  const occurredAt = message.sent_at ?? createdAt;

  if (!isDirectChat(message.chat)) {
    // Direct messages only at launch. Mention or no mention, nothing here is read,
    // so it can reach neither a model nor a transcript. Whoever handles this says so
    // once, because this path has no way to know whether that already happened.
    return [
      {
        type: "group.message",
        conversation,
        eventId: `group:${message.id}`,
        occurredAt,
        message: { conversation, messageId: message.id },
        senderId,
        transport,
      },
    ];
  }

  // Linq's advice for one recovered late: treat it as history, and do not auto-reply.
  if (message.reconciled_at) {
    const sentAt = Date.parse(occurredAt);
    if (!(now - sentAt <= reconciledAnswerWindowMs)) return [];
  }

  const text = textOf(message);
  if (isOptOutKeyword(text)) {
    return [
      {
        type: "opt_out",
        conversation,
        eventId: `opt-out:${message.id}`,
        occurredAt,
        senderId,
        transport,
        verifiedPhone: verifiedPhoneOf(message.sender_handle.handle, transport),
      },
    ];
  }

  const attachments = attachmentsOf(message);
  return [
    {
      type: "message.in",
      conversation,
      // Not the event's id: a retry shares that, and a replay Linq sends by hand has a
      // new one. The message's own id is the same however many times it comes.
      eventId: `message:${message.id}`,
      occurredAt,
      message: { conversation, messageId: message.id },
      senderId,
      transport,
      text,
      attachments,
      verifiedPhone: verifiedPhoneOf(message.sender_handle.handle, transport),
      // An app card or a payment: something arrived, and it has no words to read.
      shared:
        text.trim() === "" && attachments.length === 0
          ? { kind: "unreadable" as const }
          : undefined,
    },
  ];
}

function edited(data: z.infer<typeof editedSchema>): readonly ChannelEvent[] {
  const { id, chat, direction, sender_handle, part, edited_at } = data;
  if (direction !== "inbound" || !isDirectChat(chat)) return [];
  // The event names no service. Only iMessage can edit, so that is what carried it.
  const transport = "imessage" as const;
  const conversation = conversationOf(chat, transport);
  return [
    {
      type: "message.edited",
      conversation,
      eventId: `edited:${id}:${edited_at}`,
      occurredAt: edited_at,
      message: { conversation, messageId: id },
      senderId: senderKey(sender_handle.handle),
      transport,
      text: part.text,
      attachments: [],
      verifiedPhone: verifiedPhoneOf(sender_handle.handle, transport),
    },
  ];
}

type StatusEventType = "message.sent" | "message.delivered" | "message.read";

function stateOf(eventType: StatusEventType) {
  if (eventType === "message.sent") return "sent" as const;
  return eventType === "message.delivered"
    ? ("delivered" as const)
    : ("read" as const);
}

function delivery(
  eventType: StatusEventType,
  data: z.infer<typeof statusSchema>,
  createdAt: string
): readonly ChannelEvent[] {
  const state = stateOf(eventType);
  const transport = transportOf(data.service);
  const conversation = conversationOf(data.chat, transport);
  return [
    {
      type: "delivery",
      conversation,
      eventId: `delivery:${data.id}:${state}`,
      occurredAt: createdAt,
      message: { conversation, messageId: data.id },
      state,
      transport,
    },
  ];
}

function failure(
  data: z.infer<typeof failedSchema>,
  createdAt: string
): readonly ChannelEvent[] {
  const { message_id: id, chat_id: chatId, code, service, failed_at } = data;
  const conversation: ConversationRef = {
    channel: "imessage",
    // "" when Linq leaves out chat_id: the core then finds our line by its message id alone
    // (`byIdWhenNoChat`, cold audit 168). "unknown" matched no chat, so the line stayed "sent".
    conversationId: chatId ?? "",
  };
  return [
    {
      type: "delivery",
      conversation,
      eventId: `delivery:${id}:failed`,
      occurredAt: failed_at ?? createdAt,
      message: { conversation, messageId: id },
      state: "failed",
      failureCode: String(code),
      transport: service ? transportOf(service) : undefined,
    },
  ];
}

function reaction(
  eventType: "reaction.added" | "reaction.removed",
  value: z.infer<typeof reactionSchema>,
  createdAt: string
): readonly ChannelEvent[] {
  // Our own tapback coming back, or someone peeling a sticker on: neither says anything.
  if (value.is_from_me || value.reaction_type === "sticker") return [];
  const emoji =
    value.reaction_type === "custom"
      ? value.custom_emoji
      : emojiByTapback.get(value.reaction_type);
  const sender = value.from_handle?.handle ?? value.from;
  if (!emoji || !sender) return [];
  const op = eventType === "reaction.added" ? "add" : "remove";
  const occurredAt = value.reacted_at ?? createdAt;
  const conversation: ConversationRef = {
    channel: "imessage",
    conversationId: value.chat_id,
  };
  return [
    {
      type: "reaction.in",
      conversation,
      // Stable across a retry and a replay, and a tapback put back later is a new one.
      eventId: `reaction:${value.reaction_id ?? value.message_id}:${op}:${occurredAt}`,
      occurredAt,
      message: { conversation, messageId: value.message_id },
      senderId: senderKey(sender),
      emoji,
      op,
      // Nothing says what carried it when the service is missing, and then it proves nothing.
      transport: value.service ? transportOf(value.service) : undefined,
    },
  ];
}

function lineHealth(data: z.infer<typeof lineSchema>): readonly ChannelEvent[] {
  const { phone_number: line, new_status, new_reputation, changed_at } = data;
  const health =
    new_status === "FLAGGED"
      ? ("flagged" as const)
      : new_reputation === "HEALTHY"
        ? ("healthy" as const)
        : new_reputation === "AT_RISK"
          ? ("at_risk" as const)
          : ("critical" as const);
  return [
    {
      type: "line.health",
      conversation: { channel: "imessage", conversationId: `line:${line}` },
      eventId: `line:${line}:${changed_at}`,
      occurredAt: changed_at,
      line,
      health,
    },
  ];
}

function eventsFrom(
  event: z.infer<typeof readEventSchema>,
  now: number
): readonly ChannelEvent[] {
  switch (event.event_type) {
    case "message.received":
      return inbound(event.data, event.created_at, now);
    case "message.edited":
      return edited(event.data);
    case "message.sent":
    case "message.delivered":
    case "message.read":
      return delivery(event.event_type, event.data, event.created_at);
    case "message.failed":
      return failure(event.data, event.created_at);
    case "reaction.added":
    case "reaction.removed":
      return reaction(event.event_type, event.data, event.created_at);
    case "phone_number.status_updated":
      return lineHealth(event.data);
    default:
      return [];
  }
}

/** The line an event belongs to, when it says. */
function lineOf(event: z.infer<typeof readEventSchema>) {
  switch (event.event_type) {
    case "phone_number.status_updated":
      return event.data.phone_number;
    case "message.failed":
    case "reaction.added":
    case "reaction.removed":
      return undefined;
    default:
      return event.data.chat.owner_handle?.handle;
  }
}

/** Only this line's traffic, when the deployment names one. */
function forThisLine(
  event: z.infer<typeof readEventSchema>,
  line: string | undefined
) {
  const eventLine = lineOf(event);
  return !line || eventLine === undefined || eventLine === line;
}

export function receiveLinqWebhook(
  webhook: InboundWebhook,
  deps: Pick<AdapterDeps, "env" | "now">
): WebhookReceipt {
  const secret = deps.env.LINQ_WEBHOOK_SECRET;
  const id = webhook.headers["webhook-id"];
  const timestamp = webhook.headers["webhook-timestamp"];
  const signature = webhook.headers["webhook-signature"];
  if (!secret || !id || !timestamp || !signature) return refused(401);
  if (!/^\d{1,12}$/u.test(timestamp)) return refused(401);
  const age = Math.abs(deps.now() - Number(timestamp) * 1000);
  if (age > signatureToleranceMs) return refused(401);
  if (
    !signatureMatches({
      secret,
      id,
      timestamp,
      body: webhook.body,
      header: signature,
    })
  ) {
    return refused(401);
  }

  // Nothing in the body is read before the signature has passed.
  const text = new TextDecoder().decode(webhook.body);
  const json = z.string().transform(parseJson).safeParse(text);
  if (!json.success) return refused(400);
  const type = eventTypeSchema.safeParse(json.data);
  if (!type.success) return refused(400);
  if (!readEventTypes.has(type.data.event_type)) return accepted([]);
  // A signed payload this cannot read is a subscription on the wrong version. Linq does
  // not retry a 400, and its dashboard shows it, which is better than losing it quietly.
  const event = readEventSchema.safeParse(json.data);
  if (!event.success) return refused(400);
  if (!forThisLine(event.data, deps.env.LINQ_PHONE_NUMBER)) return accepted([]);
  return accepted(eventsFrom(event.data, deps.now()));
}

function parseJson(text: string, context: z.RefinementCtx) {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    context.addIssue({ code: "custom", message: "Not JSON." });
    return z.NEVER;
  }
}
