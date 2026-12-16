/**
 * Meta's webhook format, read into neutral events. Nothing here runs until the signature
 * has passed. One message this cannot read must not sink the rest of a batch, because a
 * failed batch comes back for 7 days with the good messages still waiting in it.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import type {
  ChannelEvent,
  ConversationRef,
  DeliveryCost,
  InboundAttachment,
  InboundMessage,
  MessageRef,
  SharedItem,
} from "@core/ports/channel";
import { blockedReasonFor } from "./errors";
import { writeHint } from "./conversation";
import {
  costCountryOf,
  countryOfBsuid,
  isPhoneDigits,
  laneOf,
  phoneSignalOf,
  usdPerMessage,
} from "./lanes";

export const signatureHeader = "x-hub-signature-256";

/** Meta retries for 7 days. A signed body older than that is someone replaying it. */
const replayAfterMs = 7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000;

/** Meta generates this, and it goes straight back out as a response body. */
const challengePattern = /^[\w.-]{1,512}$/u;

function signWebhookBody(secret: string, body: Uint8Array) {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function sameText(expected: string, given: string) {
  const left = Buffer.from(expected);
  const right = Buffer.from(given);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function signatureIsValid(
  secret: string | undefined,
  given: string | undefined,
  body: Uint8Array
) {
  if (!secret || !given) return false;
  return sameText(signWebhookBody(secret, body), given);
}

/** The challenge to hand back, when this is Meta checking the token we gave it. */
export function verificationChallenge(url: string, verifyToken: string) {
  const query = new URL(url).searchParams;
  const token = query.get("hub.verify_token");
  const challenge = query.get("hub.challenge");
  if (query.get("hub.mode") !== "subscribe" || !token || !challenge) {
    return undefined;
  }
  if (!sameText(verifyToken, token)) return undefined;
  return challengePattern.test(challenge) ? challenge : undefined;
}

const timestampSchema = z.string().regex(/^\d{1,12}$/u);

const contactSchema = z.looseObject({
  wa_id: z.string().optional(),
  user_id: z.string().optional(),
});

const mediaSchema = z.looseObject({
  id: z.string().min(1),
  mime_type: z.string().min(1),
  caption: z.string().optional(),
  filename: z.string().optional(),
  voice: z.boolean().optional(),
});

const messageSchema = z.looseObject({
  id: z.string().min(1),
  timestamp: timestampSchema,
  type: z.string(),
  from: z.string().optional(),
  from_user_id: z.string().optional(),
  group_id: z.string().optional(),
  context: z
    .looseObject({
      id: z.string().optional(),
      forwarded: z.boolean().optional(),
      frequently_forwarded: z.boolean().optional(),
    })
    .optional(),
  text: z.looseObject({ body: z.string() }).optional(),
  image: mediaSchema.optional(),
  video: mediaSchema.optional(),
  audio: mediaSchema.optional(),
  document: mediaSchema.optional(),
  reaction: z
    .looseObject({ message_id: z.string(), emoji: z.string().optional() })
    .optional(),
  interactive: z
    .looseObject({
      type: z.string(),
      button_reply: z
        .looseObject({ id: z.string(), title: z.string() })
        .optional(),
      list_reply: z
        .looseObject({ id: z.string(), title: z.string() })
        .optional(),
    })
    .optional(),
  button: z
    .looseObject({ text: z.string(), payload: z.string().optional() })
    .optional(),
  location: z
    .looseObject({
      latitude: z.number(),
      longitude: z.number(),
      name: z.string().optional(),
      address: z.string().optional(),
    })
    .optional(),
  contacts: z
    .array(
      z.looseObject({
        origin: z.string().optional(),
        name: z
          .looseObject({ formatted_name: z.string().optional() })
          .optional(),
        phones: z
          .array(z.looseObject({ phone: z.string().optional() }))
          .optional(),
      })
    )
    .optional(),
  system: z
    .looseObject({
      user_id: z.string().optional(),
      previous_user_id: z.string().optional(),
      wa_id: z.string().optional(),
    })
    .optional(),
});
type WireMessage = z.infer<typeof messageSchema>;

const statusSchema = z.looseObject({
  id: z.string().min(1),
  status: z.string(),
  timestamp: timestampSchema,
  recipient_id: z.string().optional(),
  recipient_user_id: z.string().optional(),
  recipient_type: z.string().optional(),
  pricing: z
    .looseObject({
      billable: z.boolean().optional(),
      type: z.string().optional(),
      category: z.string().optional(),
    })
    .optional(),
  errors: z
    .array(z.looseObject({ code: z.union([z.number(), z.string()]) }))
    .optional(),
});
type WireStatus = z.infer<typeof statusSchema>;

const messagesValueSchema = z.looseObject({
  metadata: z.looseObject({ phone_number_id: z.string() }),
  contacts: z.array(contactSchema).catch([]),
  messages: z.array(z.json()).catch([]),
  statuses: z.array(z.json()).catch([]),
});
type MessagesValue = z.infer<typeof messagesValueSchema>;

const idUpdateValueSchema = z.looseObject({
  metadata: z.looseObject({ phone_number_id: z.string() }),
  user_id_update: z
    .array(
      z.looseObject({
        user_id: z
          .looseObject({
            previous: z.string().optional(),
            current: z.string().optional(),
          })
          .optional(),
        wa_id: z.string().optional(),
        timestamp: timestampSchema.optional(),
      })
    )
    .catch([]),
});

export const envelopeSchema = z.looseObject({
  object: z.string(),
  entry: z.array(
    z.looseObject({
      changes: z
        .array(z.looseObject({ field: z.string(), value: z.json() }))
        .catch([]),
    })
  ),
});
type Envelope = z.infer<typeof envelopeSchema>;

interface ReadContext {
  /** This deployment's number. An app can be subscribed to others. */
  readonly phoneNumberId: string | undefined;
  readonly now: number;
}

const whatsappConversation = (
  id: string,
  deliveryHint?: string
): ConversationRef => ({
  channel: "whatsapp",
  conversationId: id,
  deliveryHint,
});

const atOf = (timestamp: string) => Number(timestamp) * 1000;
const isoOf = (timestamp: string) => new Date(atOf(timestamp)).toISOString();

/** E.164, from a form Meta writes with the plus left off. */
function e164Of(digits: string | undefined) {
  return digits && isPhoneDigits(digits) ? `+${digits}` : undefined;
}

function attachmentOf(message: WireMessage): InboundAttachment | undefined {
  const media =
    message.image ?? message.video ?? message.audio ?? message.document;
  if (!media) return undefined;
  const kind = message.image
    ? "image"
    : message.video
      ? "video"
      : message.audio
        ? media.voice === true
          ? "voice"
          : "audio"
        : "document";
  return {
    kind,
    mediaType: media.mime_type,
    reference: media.id,
    name: media.filename,
  };
}

/** A number the person chose to share by tapping our button, which Meta vouches for. */
function ownSharedNumber(message: WireMessage) {
  const [contact] = message.contacts ?? [];
  if (contact?.origin !== "contact_request") return undefined;
  return contact.phones?.[0]?.phone?.replaceAll(/\D/gu, "");
}

function sharedItemOf(message: WireMessage): SharedItem | undefined {
  if (message.location) {
    const place = [message.location.name, message.location.address]
      .filter(Boolean)
      .join(", ");
    return {
      kind: "location",
      latitude: message.location.latitude,
      longitude: message.location.longitude,
      place: place === "" ? undefined : place,
    };
  }
  const [contact] = message.contacts ?? [];
  if (message.type === "contacts" && contact) {
    return {
      kind: "contact",
      name: contact.name?.formatted_name ?? "",
      phone: contact.phones?.[0]?.phone,
      isSender: contact.origin === "contact_request",
    };
  }
  return message.type === "sticker" ? { kind: "sticker" } : undefined;
}

const carriesWords: ReadonlySet<string> = new Set([
  "text",
  "image",
  "video",
  "audio",
  "document",
  "location",
  "contacts",
  "sticker",
]);

/** Not something a person said to us, so nothing should answer it. */
const nothingToAnswer: ReadonlySet<string> = new Set([
  "request_welcome",
  "revoke",
  "edit",
]);

function wordsOf(message: WireMessage) {
  const media =
    message.image ?? message.video ?? message.document ?? message.audio;
  // A shared place's name and address are the map's, never typed: they ride on the shared item.
  return message.text?.body ?? media?.caption ?? "";
}

function choiceOf(message: WireMessage) {
  const tapped =
    message.interactive?.button_reply ?? message.interactive?.list_reply;
  if (tapped) return { optionId: tapped.id, label: tapped.title };
  // A quick reply on a template, which has no id of its own to give back.
  return message.button
    ? {
        optionId: message.button.payload ?? message.button.text,
        label: message.button.text,
      }
    : undefined;
}

function messageEvent(
  message: WireMessage,
  value: MessagesValue
): ChannelEvent | undefined {
  const occurredAt = isoOf(message.timestamp);
  if (message.type === "system") return identityChange(message, occurredAt);

  const senderId =
    message.from_user_id ??
    value.contacts.find((contact) => contact.wa_id === message.from)?.user_id ??
    message.from;
  if (!senderId) return undefined;

  const ownNumber = ownSharedNumber(message);
  const phoneDigits =
    e164Of(ownNumber)?.slice(1) ?? e164Of(message.from)?.slice(1);
  const phoneSignal = phoneDigits ? phoneSignalOf(phoneDigits) : undefined;
  const conversation = whatsappConversation(
    senderId,
    writeHint({
      lastInboundId: message.id,
      lastInboundAt: atOf(message.timestamp),
      phoneSignal,
    })
  );
  const base = {
    conversation,
    eventId: message.id,
    occurredAt,
    senderId,
    transport: "whatsapp",
  } as const;
  const ownRef: MessageRef = { conversation, messageId: message.id };

  if (message.group_id) {
    return {
      ...base,
      type: "group.message",
      conversation: whatsappConversation(message.group_id),
      message: {
        conversation: whatsappConversation(message.group_id),
        messageId: message.id,
      },
    };
  }
  if (message.reaction) {
    const { emoji } = message.reaction;
    return {
      ...base,
      type: "reaction.in",
      message: { conversation, messageId: message.reaction.message_id },
      // Meta leaves the emoji out when someone takes a reaction back.
      emoji: emoji ?? "",
      op: emoji ? "add" : "remove",
    };
  }
  const choice = choiceOf(message);
  if (choice) {
    return {
      ...base,
      type: "choice.in",
      message: message.context?.id
        ? { conversation, messageId: message.context.id }
        : ownRef,
      ...choice,
      marketLane: laneOf({ id: senderId, phoneSignal }),
    };
  }
  if (nothingToAnswer.has(message.type)) return undefined;

  const attachment = attachmentOf(message);
  const inbound: InboundMessage = {
    ...base,
    type: "message.in",
    message: ownRef,
    text: wordsOf(message),
    attachments: attachment ? [attachment] : [],
    verifiedPhone: phoneDigits ? `+${phoneDigits}` : undefined,
    countrySignal: countryOfBsuid(senderId),
    marketLane: laneOf({ id: senderId, phoneSignal }),
    forwarded:
      message.context?.forwarded === true ||
      message.context?.frequently_forwarded === true
        ? true
        : undefined,
    // Real content we have no way to read still deserves an honest answer.
    shared:
      sharedItemOf(message) ??
      (carriesWords.has(message.type) ? undefined : { kind: "unreadable" }),
  };
  return inbound;
}

/**
 * Meta's page says this reaches us as a system message on the `messages` field, and that
 * `user_id_update` is not a field one can subscribe to. An older form of it is read too.
 */
function identityChange(
  message: WireMessage,
  occurredAt: string
): ChannelEvent | undefined {
  const { system } = message;
  const senderId = system?.user_id ?? system?.wa_id;
  if (!senderId) return undefined;
  return {
    type: "identity.changed",
    conversation: whatsappConversation(senderId),
    eventId: message.id,
    occurredAt,
    senderId,
    previousSenderId: system?.previous_user_id ?? message.from,
    verifiedPhone: e164Of(system?.wa_id),
    countrySignal: countryOfBsuid(senderId),
  };
}

const deliveryStates = {
  sent: "sent",
  delivered: "delivered",
  read: "read",
  played: "played",
  failed: "failed",
} as const;

function isDeliveryState(
  status: string
): status is keyof typeof deliveryStates {
  return Object.hasOwn(deliveryStates, status);
}

/**
 * Meta puts pricing on `sent` and then on one of `delivered` or `read`, and it charges on
 * delivery, so the second of those is the one that means money was spent.
 */
function costOf(
  status: WireStatus,
  recipientId: string
): DeliveryCost | undefined {
  const { pricing } = status;
  if (!pricing?.category || status.status === "sent") return undefined;
  const recipient = {
    id: recipientId,
    phoneSignal:
      status.recipient_id && isPhoneDigits(status.recipient_id)
        ? phoneSignalOf(status.recipient_id)
        : undefined,
  };
  const billable = pricing.type
    ? pricing.type === "regular"
    : pricing.billable === true;
  // Our table can only name a price Meta has published for this lane. If Meta says it
  // charged where the table says it does not, the table is out of date, so it is unknown.
  const listed = usdPerMessage(recipient);
  return {
    billable,
    category: pricing.category,
    country: costCountryOf(recipient),
    usd: !billable
      ? 0
      : pricing.category === "general_purpose_ai" && listed
        ? listed
        : undefined,
  };
}

function statusEvent(status: WireStatus): ChannelEvent | undefined {
  const recipientId = status.recipient_user_id ?? status.recipient_id;
  if (
    !recipientId ||
    status.recipient_type === "group" ||
    !isDeliveryState(status.status)
  ) {
    return undefined;
  }
  const conversation = whatsappConversation(recipientId);
  const failure = status.errors?.[0]?.code;
  return {
    type: "delivery",
    conversation,
    eventId: `${status.id}:${status.status}`,
    occurredAt: isoOf(status.timestamp),
    message: { conversation, messageId: status.id },
    state: deliveryStates[status.status],
    failureCode: failure === undefined ? undefined : String(failure),
    blocked:
      failure === undefined ? undefined : blockedReasonFor(Number(failure)),
    transport: "whatsapp",
    cost: costOf(status, recipientId),
  };
}

function eventsOfMessages(value: MessagesValue, context: ReadContext) {
  // A date far ahead is no more Meta's than one far behind, and no retry looks like it.
  const fresh = (timestamp: string) =>
    Math.abs(context.now - atOf(timestamp)) <= replayAfterMs;
  const read = <T extends { readonly timestamp: string }>(
    items: readonly JsonValue[],
    schema: z.ZodType<T>,
    toEvent: (item: T) => ChannelEvent | undefined
  ) =>
    items.flatMap((item) => {
      const parsed = schema.safeParse(item);
      if (!parsed.success || !fresh(parsed.data.timestamp)) return [];
      const event = toEvent(parsed.data);
      return event ? [event] : [];
    });
  return [
    ...read(value.messages, messageSchema, (message) =>
      messageEvent(message, value)
    ),
    ...read(value.statuses, statusSchema, statusEvent),
  ];
}

function eventsOfIdUpdate(value: JsonValue, context: ReadContext) {
  const parsed = idUpdateValueSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.metadata.phone_number_id !== context.phoneNumberId
  ) {
    return [];
  }
  return parsed.data.user_id_update.flatMap((update): ChannelEvent[] => {
    const senderId = update.user_id?.current;
    if (!senderId) return [];
    return [
      {
        type: "identity.changed",
        conversation: whatsappConversation(senderId),
        eventId: `user_id_update:${update.user_id?.previous ?? ""}:${senderId}`,
        occurredAt: new Date(
          update.timestamp ? atOf(update.timestamp) : context.now
        ).toISOString(),
        senderId,
        previousSenderId: update.user_id?.previous,
        verifiedPhone: e164Of(update.wa_id),
        countrySignal: countryOfBsuid(senderId),
      },
    ];
  });
}

/** Every event in a webhook, once each. An app sees other numbers' traffic: not ours. */
export function eventsOfEnvelope(envelope: Envelope, context: ReadContext) {
  if (envelope.object !== "whatsapp_business_account") return [];
  const events = envelope.entry.flatMap((entry) =>
    entry.changes.flatMap(({ field, value }): readonly ChannelEvent[] => {
      if (field === "user_id_update") return eventsOfIdUpdate(value, context);
      if (field !== "messages") return [];
      const parsed = messagesValueSchema.safeParse(value);
      return parsed.success &&
        parsed.data.metadata.phone_number_id === context.phoneNumberId
        ? eventsOfMessages(parsed.data, context)
        : [];
    })
  );
  const seen = new Set<string>();
  return events.filter((event) => {
    if (seen.has(event.eventId)) return false;
    seen.add(event.eventId);
    return true;
  });
}
