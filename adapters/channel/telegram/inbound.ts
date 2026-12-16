/**
 * Bot API updates turned into neutral events, and nothing else: no network and no state.
 * The schemas are loose on purpose, because Telegram adds fields all the time and one
 * new field must not lose someone's message. See https://core.telegram.org/bots/api#update
 */
import { z } from "zod";
import type {
  ChannelEvent,
  ConversationRef,
  InboundAttachment,
  InboundMessage,
  SharedItem,
} from "@core/ports/channel";

/** Named on `setWebhook` and `getUpdates` both. The default leaves out reactions. */
export const telegramAllowedUpdates = [
  "message",
  "edited_message",
  "message_reaction",
  "callback_query",
  "my_chat_member",
  "business_connection",
  "business_message",
  "edited_business_message",
  "deleted_business_messages",
  // The stop under "Thinking…" (Bot API 9.3 and 10.3, decision BD6).
  "stopped_message_generation",
  // How the bot's own polls stand: counts only, for every change and at the close (GR8).
  "poll",
] as const;

/** What `askChoice` puts in a button. The Bot API allows 64 bytes in all. */
const choicePrefix = "c:";
export const maxChoiceIdBytes = 64 - choicePrefix.length;

export function choiceData(optionId: string) {
  return `${choicePrefix}${optionId}`;
}

const userSchema = z.looseObject({
  id: z.number(),
  is_bot: z.boolean().optional(),
  // A bot's own username, which another bot reaches it by (bot-to-bot, Bot API 10.0).
  username: z.string().optional(),
  first_name: z.string().optional(),
  // The language their app is set to, as an IETF tag (ID9). Optional, and only a hint.
  language_code: z
    .string()
    .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u)
    .optional()
    .catch(undefined),
});

const chatSchema = z.looseObject({
  id: z.number(),
  type: z.string(),
  // A group's name, which the owner can name it by from their own chat (GR12).
  title: z.string().optional(),
});

const entitySchema = z.looseObject({
  type: z.string(),
  offset: z.number().int(),
  length: z.number().int(),
  user: z.looseObject({ id: z.number() }).optional(),
});

/**
 * Who the bot is, for knowing when a group is talking to it. The id is the part of the token
 * before the colon, so it needs no call. The username needs `getMe`, and without it only a
 * reply to the bot, or a mention that links its account, counts.
 */
export interface BotSelf {
  readonly id: number | undefined;
  readonly username: string | undefined;
}

const fileFields = {
  file_id: z.string().min(1),
  file_size: z.number().optional(),
  file_name: z.string().optional(),
  mime_type: z.string().optional(),
} as const;

const photoSizeSchema = z.looseObject({
  file_id: z.string().min(1),
  file_size: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});

const messageSchema = z.looseObject({
  message_id: z.number(),
  date: z.number(),
  chat: chatSchema,
  // A topic inside a private chat with the bot (Bot API 9.3 and 9.4, decision BD5).
  message_thread_id: z.number().int().optional(),
  is_topic_message: z.boolean().optional(),
  from: userSchema.optional(),
  sender_chat: chatSchema.optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  photo: z.array(photoSizeSchema).optional(),
  document: z.looseObject(fileFields).optional(),
  voice: z.looseObject(fileFields).optional(),
  audio: z.looseObject(fileFields).optional(),
  video: z.looseObject(fileFields).optional(),
  video_note: z.looseObject(fileFields).optional(),
  // A GIF someone sent, which Telegram also lists as a document (MCH1).
  animation: z.looseObject(fileFields).optional(),
  sticker: z
    .looseObject({ file_id: z.string(), emoji: z.string().optional() })
    .optional(),
  // A live share also says for how long, in seconds, and each move arrives as an edit (LM8).
  location: z
    .looseObject({
      latitude: z.number(),
      longitude: z.number(),
      live_period: z.number().int().positive().optional(),
    })
    .optional(),
  contact: z
    .looseObject({
      phone_number: z.string(),
      first_name: z.string().optional(),
      last_name: z.string().optional(),
      user_id: z.number().optional(),
    })
    .optional(),
  forward_origin: z.unknown().optional(),
  forward_date: z.number().optional(),
  via_bot: z.unknown().optional(),
  business_connection_id: z.string().optional(),
  // Where a mention of the bot is in the words: by username, or by a link to its account.
  entities: z.array(entitySchema).optional(),
  caption_entities: z.array(entitySchema).optional(),
  // A swipe-reply: the message it answers, and the part of it they picked, when they did.
  reply_to_message: z
    .looseObject({
      message_id: z.number().optional(),
      text: z.string().optional(),
      caption: z.string().optional(),
      from: userSchema.optional(),
      forward_origin: z.unknown().optional(),
      forward_date: z.number().optional(),
      via_bot: z.unknown().optional(),
    })
    .optional(),
  // A group became a supergroup, under a new id. The old one is gone.
  migrate_to_chat_id: z.number().optional(),
  // Someone came into the group, or left it: a service message every bot gets (GR13, GR14).
  new_chat_members: z.array(userSchema).optional(),
  left_chat_member: userSchema.optional(),
  quote: z.looseObject({ text: z.string().optional() }).optional(),
  reply_markup: z
    .looseObject({
      inline_keyboard: z
        .array(
          z.array(
            z.looseObject({
              text: z.string().optional(),
              callback_data: z.string().optional(),
            })
          )
        )
        .optional(),
    })
    .optional(),
});
type TelegramMessage = z.infer<typeof messageSchema>;

const reactionSchema = z.looseObject({
  type: z.string(),
  emoji: z.string().optional(),
});

const memberSchema = z.looseObject({ status: z.string() });

const updateSchema = z.looseObject({
  update_id: z.number().int(),
  message: messageSchema.optional(),
  edited_message: messageSchema.optional(),
  business_message: messageSchema.optional(),
  edited_business_message: messageSchema.optional(),
  deleted_business_messages: z
    .looseObject({
      business_connection_id: z.string(),
      chat: chatSchema,
      message_ids: z.array(z.number()),
    })
    .optional(),
  business_connection: z
    .looseObject({
      id: z.string(),
      user: userSchema,
      user_chat_id: z.number(),
      date: z.number(),
      is_enabled: z.boolean(),
      rights: z.looseObject({ can_reply: z.boolean().optional() }).optional(),
    })
    .optional(),
  message_reaction: z
    .looseObject({
      chat: chatSchema,
      message_id: z.number(),
      date: z.number(),
      user: userSchema.optional(),
      old_reaction: z.array(reactionSchema),
      new_reaction: z.array(reactionSchema),
    })
    .optional(),
  callback_query: z
    .looseObject({
      id: z.string(),
      from: userSchema,
      data: z.string().optional(),
      // An inaccessible message has only its chat, its id and a zero date.
      message: messageSchema.optional(),
    })
    .optional(),
  my_chat_member: z
    .looseObject({
      chat: chatSchema,
      from: userSchema,
      date: z.number(),
      old_chat_member: memberSchema,
      new_chat_member: memberSchema,
    })
    .optional(),
  // They pressed the stop under a draft the bot showed (BD6). It names the chat, not a person.
  stopped_message_generation: z
    .looseObject({
      chat: chatSchema,
      message_thread_id: z.number().int().optional(),
      draft_id: z.number().int(),
    })
    .optional(),
  // One of the bot's own polls as it stands: counts only, and it names no chat (GR8).
  poll: z
    .looseObject({
      id: z.string().min(1),
      options: z.array(z.looseObject({ voter_count: z.number().int() })),
      total_voter_count: z.number().int(),
      is_closed: z.boolean(),
    })
    .optional(),
});
type TelegramUpdate = z.infer<typeof updateSchema>;

/** The one thing a body must have before anything else about it is read. */
export const updateIdSchema = z.looseObject({ update_id: z.number().int() });

export interface ParsedUpdate {
  readonly events: readonly ChannelEvent[];
  /** A button was tapped. The client shows a spinner until this is answered. */
  readonly tapId?: string | undefined;
}

function isoTime(seconds: number) {
  return new Date(seconds * 1000).toISOString();
}

function conversationOf(chatId: number, threadId?: number): ConversationRef {
  return threadId === undefined
    ? { channel: "telegram", conversationId: String(chatId) }
    : {
        channel: "telegram",
        conversationId: String(chatId),
        threadId: String(threadId),
      };
}

/** The topic a private chat's message is in, when it is in one (BD5). The main thread has none. */
function topicOf(message: TelegramMessage) {
  return message.chat.type === "private" &&
    message.is_topic_message === true &&
    message.message_thread_id !== undefined
    ? message.message_thread_id
    : undefined;
}

/** Telegram omits the plus on some clients and keeps spacing on others. */
function e164(phone: string) {
  const digits = phone.replaceAll(/[\s()-]/gu, "").replace(/^\+/u, "");
  return /^[1-9]\d{6,14}$/u.test(digits) ? `+${digits}` : undefined;
}

type PhotoSize = z.infer<typeof photoSizeSchema>;

function photoArea(size: PhotoSize) {
  return (size.width ?? 0) * (size.height ?? 0);
}

function largestPhoto(sizes: readonly PhotoSize[]) {
  return sizes.reduce<PhotoSize | undefined>(
    (best, size) =>
      !best ||
      photoArea(size) > photoArea(best) ||
      (photoArea(size) === photoArea(best) &&
        (size.file_size ?? 0) > (best.file_size ?? 0))
        ? size
        : best,
    undefined
  );
}

/** The smallest copy big enough to tell what a picture is. Telegram keeps several. */
function glanceSizeOf(sizes: readonly PhotoSize[]) {
  const enough = sizes
    .filter((size) => Math.max(size.width ?? 0, size.height ?? 0) >= 512)
    .toSorted((left, right) => photoArea(left) - photoArea(right));
  const [smallest] = enough;
  return smallest === undefined || smallest === largestPhoto(sizes)
    ? undefined
    : smallest.file_id;
}

function attachmentsOf(message: TelegramMessage) {
  const attachments: InboundAttachment[] = [];
  const add = (
    kind: InboundAttachment["kind"],
    fallbackMediaType: string,
    file:
      | {
          readonly file_id: string;
          readonly file_size?: number | undefined;
          readonly file_name?: string | undefined;
          readonly mime_type?: string | undefined;
        }
      | undefined,
    extra: Pick<InboundAttachment, "preview"> = {}
  ) => {
    if (!file) return;
    attachments.push({
      kind,
      mediaType: file.mime_type ?? fallbackMediaType,
      // A file id. It reads nothing without the token, which stays in this adapter.
      reference: file.file_id,
      bytes: file.file_size,
      name: file.file_name,
      ...extra,
    });
  };
  add("image", "image/jpeg", largestPhoto(message.photo ?? []), {
    preview: glanceSizeOf(message.photo ?? []),
  });
  // A GIF arrives as a silent MP4 that Telegram also calls a document: one video, read once.
  if (message.animation) add("video", "video/mp4", message.animation);
  else add("document", "application/octet-stream", message.document);
  add("video", "video/mp4", message.video);
  add("video", "video/mp4", message.video_note);
  add("voice", "audio/ogg", message.voice);
  add("audio", "audio/mpeg", message.audio);
  return attachments;
}

/** Real content this adapter has no reader for, as opposed to a service message. */
const unreadableContent = [
  "checklist",
  "dice",
  "game",
  "invoice",
  "paid_media",
  "poll",
  "story",
] as const;

/**
 * A contact card proves a number only when Telegram itself ties the card to the sender.
 * Anyone can send a card for any number, and a forwarded card is someone else's.
 */
function contactFrom(message: TelegramMessage, edited: boolean) {
  const { contact, from } = message;
  if (!contact) return undefined;
  const phone = e164(contact.phone_number);
  const isSender =
    !edited &&
    message.chat.type === "private" &&
    from !== undefined &&
    from.is_bot !== true &&
    contact.user_id === from.id &&
    phone !== undefined &&
    message.sender_chat === undefined &&
    message.via_bot === undefined &&
    message.forward_origin === undefined &&
    message.forward_date === undefined;
  const shared: SharedItem = {
    kind: "contact",
    name: [contact.first_name, contact.last_name].filter(Boolean).join(" "),
    phone,
    isSender,
  };
  return { shared, verifiedPhone: isSender ? phone : undefined };
}

function sharedItemOf(message: TelegramMessage): SharedItem | undefined {
  if (message.location) {
    return {
      kind: "location",
      latitude: message.location.latitude,
      longitude: message.location.longitude,
      livePeriodSeconds: message.location.live_period,
    };
  }
  if (message.sticker) {
    return { kind: "sticker", emoji: message.sticker.emoji };
  }
  return unreadableContent.some((key) => message[key] !== undefined)
    ? { kind: "unreadable" }
    : undefined;
}

/** Someone else wrote this, and the sender passed it on. An inline bot wrote what it sends. */
function wasForwarded(message: TelegramMessage) {
  return (
    message.forward_origin !== undefined ||
    message.forward_date !== undefined ||
    message.via_bot !== undefined
  );
}

function privateMessageEvent(
  updateId: number,
  message: TelegramMessage,
  edited: boolean
): InboundMessage | undefined {
  const { from } = message;
  // Nothing a bot writes is an instruction, and a loop between two bots has no end.
  if (!from || from.is_bot === true) return undefined;
  // Telegram sends these as `business_message`. Words between someone and a person who
  // connected us are not that person's, however they got here.
  if (message.business_connection_id !== undefined) return undefined;
  const text = message.text ?? message.caption ?? "";
  const attachments = attachmentsOf(message);
  const contact = contactFrom(message, edited);
  const shared = contact?.shared ?? sharedItemOf(message);
  // A pin, a boost or a shared chat: a service message, with nothing to answer.
  if (text === "" && attachments.length === 0 && !shared) return undefined;
  const conversation = conversationOf(message.chat.id, topicOf(message));
  return {
    type: edited ? "message.edited" : "message.in",
    conversation,
    // Stable across Telegram's retries, unlike anything that can be recomputed.
    eventId: String(updateId),
    occurredAt: isoTime(message.date),
    message: { conversation, messageId: String(message.message_id) },
    senderId: String(from.id),
    transport: "telegram",
    text,
    attachments,
    verifiedPhone: contact?.verifiedPhone,
    shared,
    forwarded: wasForwarded(message) ? true : undefined,
    repliesTo: repliedTo(message),
    repliesToMessageId: repliedToId(message),
    senderName: from.first_name,
    languageCode: from.language_code,
  };
}

/** Which message a swipe-reply answers, by its id, when it was not someone else's passed on. */
function repliedToId(message: TelegramMessage) {
  const reply = message.reply_to_message;
  if (
    reply?.message_id === undefined ||
    reply.forward_origin !== undefined ||
    reply.forward_date !== undefined ||
    reply.via_bot !== undefined
  ) {
    return undefined;
  }
  return String(reply.message_id);
}

/** What a swipe-reply answers. Someone else's words, passed on earlier, do not come along as theirs. */
function repliedTo(message: TelegramMessage) {
  const reply = message.reply_to_message;
  if (
    reply === undefined ||
    reply.forward_origin !== undefined ||
    reply.forward_date !== undefined ||
    reply.via_bot !== undefined
  ) {
    return undefined;
  }
  return message.quote?.text ?? reply.text ?? reply.caption;
}

/** The words a mention of the bot takes up, when the message mentions it. */
function mentionOf(message: TelegramMessage, self: BotSelf) {
  const text = message.text ?? message.caption ?? "";
  const entities = message.entities ?? message.caption_entities ?? [];
  const username = self.username?.toLowerCase();
  for (const entity of entities) {
    // Offsets are in UTF-16 code units, as JavaScript strings are.
    const words = text.slice(entity.offset, entity.offset + entity.length);
    if (
      entity.type === "mention" &&
      username !== undefined &&
      words.toLowerCase() === `@${username}`
    ) {
      return words;
    }
    if (
      entity.type === "text_mention" &&
      self.id !== undefined &&
      entity.user?.id === self.id
    ) {
      return words;
    }
    // A command meant for this bot in particular, as in /leave@ourbot.
    if (
      entity.type === "bot_command" &&
      username !== undefined &&
      words.toLowerCase().endsWith(`@${username}`)
    ) {
      return words.slice(words.lastIndexOf("@"));
    }
  }
  return undefined;
}

/** What they replied to, and whether it was the bot's own message. A forward is nobody's here. */
function quotedIn(message: TelegramMessage, self: BotSelf) {
  const reply = message.reply_to_message;
  if (reply === undefined) return undefined;
  const text = message.quote?.text ?? reply.text ?? reply.caption;
  const ours =
    self.id !== undefined &&
    reply.from?.id === self.id &&
    reply.forward_origin === undefined &&
    reply.forward_date === undefined &&
    reply.via_bot === undefined;
  if (text === undefined || text === "") return { ours, quoted: undefined };
  return {
    ours,
    quoted: {
      text,
      author: ours ? ("agent" as const) : ("other" as const),
      name: ours ? undefined : reply.from?.first_name,
    },
  };
}

/** People by their keys, never a bot. */
function peopleIn(users: readonly z.infer<typeof userSchema>[]) {
  return users
    .filter((user) => user.is_bot !== true)
    .map((user) => String(user.id));
}

function groupMessageEvents(
  updateId: number,
  message: TelegramMessage,
  edited: boolean,
  self: BotSelf
): readonly ChannelEvent[] {
  const conversation = conversationOf(message.chat.id);
  // A group that became a supergroup: everything held under the old id goes with it.
  if (message.migrate_to_chat_id !== undefined) {
    return [
      {
        type: "group.left",
        conversation,
        eventId: String(updateId),
        occurredAt: isoTime(message.date),
      },
    ];
  }
  // Someone came in or left: their keys only, never a bot's, and never the bot's own membership,
  // which `my_chat_member` carries (GR13, GR14).
  if (message.new_chat_members !== undefined || message.left_chat_member) {
    if (edited) return [];
    const joined = peopleIn(message.new_chat_members ?? []);
    const left = peopleIn(
      message.left_chat_member ? [message.left_chat_member] : []
    );
    if (joined.length === 0 && left.length === 0) return [];
    return [
      {
        type: "group.members",
        conversation,
        eventId: String(updateId),
        occurredAt: isoTime(message.date),
        joined,
        left,
      },
    ];
  }
  // An edit would answer twice, and a bot's words are never a request.
  if (edited || message.from?.is_bot === true) return [];
  // Someone posting as a channel or as the group itself has no person behind it to answer.
  const fromPerson =
    message.from !== undefined && message.sender_chat === undefined;
  const text = message.text ?? message.caption;
  const mention = mentionOf(message, self);
  const reply = quotedIn(message, self);
  const addressed =
    mention !== undefined ? "mention" : reply?.ours ? "reply" : undefined;
  return [
    {
      type: "group.message",
      conversation,
      eventId: String(updateId),
      occurredAt: isoTime(message.date),
      message: { conversation, messageId: String(message.message_id) },
      senderId: String(message.from?.id ?? message.sender_chat?.id ?? 0),
      transport: "telegram",
      text: wasForwarded(message) ? undefined : text,
      senderName: message.from?.first_name,
      addressed: fromPerson && !wasForwarded(message) ? addressed : undefined,
      mentionText: mention,
      quoted: reply?.quoted,
      // Whose they are is the core's to decide: only the person's own, to the agent, are read.
      attachments: wasForwarded(message) ? undefined : attachmentsOf(message),
      title: message.chat.title,
    },
  ];
}

/**
 * Another bot writing to ours, which Telegram delivers once both bots turned on bot-to-bot
 * communication (Bot API 10.0, 2026-05-08). Only a new text message, in the private chat that is
 * that bot's own, under its username, written by it (not forwarded, not through another bot, not a
 * business message), and never an edit: anything else from a bot is nothing, as before, since a
 * loop between two bots has no end.
 */
function botPeerEvent(
  updateId: number,
  message: TelegramMessage,
  edited: boolean
): ChannelEvent | undefined {
  const { from } = message;
  if (
    edited ||
    from?.is_bot !== true ||
    from.username === undefined ||
    message.chat.id !== from.id ||
    message.sender_chat !== undefined ||
    message.business_connection_id !== undefined ||
    wasForwarded(message) ||
    message.text === undefined ||
    message.text.trim() === ""
  ) {
    return undefined;
  }
  const conversation = conversationOf(message.chat.id);
  return {
    type: "peer.bot",
    conversation,
    eventId: String(updateId),
    occurredAt: isoTime(message.date),
    message: { conversation, messageId: String(message.message_id) },
    botId: String(from.id),
    botUsername: from.username,
    text: message.text,
  };
}

function messageEvents(
  updateId: number,
  message: TelegramMessage,
  edited: boolean,
  self: BotSelf
): readonly ChannelEvent[] {
  if (message.chat.type === "private" && message.from?.is_bot === true) {
    const event = botPeerEvent(updateId, message, edited);
    return event ? [event] : [];
  }
  if (message.chat.type === "private") {
    const event = privateMessageEvent(updateId, message, edited);
    return event ? [event] : [];
  }
  if (message.chat.type !== "group" && message.chat.type !== "supergroup") {
    return [];
  }
  return groupMessageEvents(updateId, message, edited, self);
}

function businessMessageEvents(
  updateId: number,
  message: TelegramMessage,
  edited: boolean
): readonly ChannelEvent[] {
  const connectionId = message.business_connection_id;
  if (!connectionId || !message.from) return [];
  const conversation = conversationOf(message.chat.id);
  return [
    {
      type: "onbehalf.message",
      conversation,
      eventId: String(updateId),
      occurredAt: isoTime(message.date),
      connectionId,
      message: { conversation, messageId: String(message.message_id) },
      senderId: String(message.from.id),
      senderName: message.from.first_name,
      privateChat: message.chat.type === "private",
      transport: "telegram_business",
      text: message.text ?? message.caption ?? "",
      edited,
    },
  ];
}

function reactionKey(reaction: z.infer<typeof reactionSchema>) {
  if (reaction.type === "emoji") return reaction.emoji;
  // A paid star is not a reaction to anything said.
  return reaction.type === "custom_emoji" ? "custom" : undefined;
}

function reactionEvents(
  updateId: number,
  update: NonNullable<TelegramUpdate["message_reaction"]>
): readonly ChannelEvent[] {
  if (update.chat.type !== "private" || !update.user) return [];
  const senderId = String(update.user.id);
  const conversation = conversationOf(update.chat.id);
  const before = new Set(update.old_reaction.map(reactionKey));
  const after = new Set(update.new_reaction.map(reactionKey));
  const changes = [
    ...[...after]
      .filter((emoji) => !before.has(emoji))
      .map((emoji) => ({ emoji, op: "add" as const })),
    ...[...before]
      .filter((emoji) => !after.has(emoji))
      .map((emoji) => ({ emoji, op: "remove" as const })),
  ];
  return changes.flatMap(({ emoji, op }, index) =>
    emoji === undefined
      ? []
      : [
          {
            type: "reaction.in" as const,
            conversation,
            eventId: `${String(updateId)}:${String(index)}`,
            occurredAt: isoTime(update.date),
            message: { conversation, messageId: String(update.message_id) },
            senderId,
            emoji,
            op,
            transport: "telegram" as const,
          },
        ]
  );
}

function tappedLabel(message: TelegramMessage | undefined, data: string) {
  return message?.reply_markup?.inline_keyboard
    ?.flat()
    .find((button) => button.callback_data === data)?.text;
}

function choiceEvents(
  updateId: number,
  query: NonNullable<TelegramUpdate["callback_query"]>
): readonly ChannelEvent[] {
  const { data, message, from } = query;
  // Only a button we made. Anything else is not ours to read.
  if (!data?.startsWith(choicePrefix) || !message) return [];
  if (from.is_bot === true || message.business_connection_id !== undefined) {
    return [];
  }
  // In a group, a tap on our button is someone in the room voting or claiming (GR7). Its id goes
  // along, so a line only they see can answer it inside Telegram's window (GR10).
  if (message.chat.type === "group" || message.chat.type === "supergroup") {
    const conversation = conversationOf(message.chat.id);
    return [
      {
        type: "group.tap",
        conversation,
        eventId: String(updateId),
        occurredAt: isoTime(message.date),
        message: { conversation, messageId: String(message.message_id) },
        senderId: String(from.id),
        senderName: from.first_name,
        transport: "telegram",
        optionId: data.slice(choicePrefix.length),
        tapId: query.id,
      },
    ];
  }
  if (message.chat.type !== "private") return [];
  const conversation = conversationOf(message.chat.id, topicOf(message));
  return [
    {
      type: "choice.in",
      conversation,
      eventId: String(updateId),
      occurredAt: isoTime(message.date),
      message: { conversation, messageId: String(message.message_id) },
      senderId: String(from.id),
      transport: "telegram",
      optionId: data.slice(choicePrefix.length),
      label: tappedLabel(message, data),
      senderName: from.first_name,
      languageCode: from.language_code,
    },
  ];
}

const inChatStatuses: ReadonlySet<string> = new Set([
  "administrator",
  "creator",
  "member",
  "restricted",
]);

function membershipEvents(
  updateId: number,
  update: NonNullable<TelegramUpdate["my_chat_member"]>
): readonly ChannelEvent[] {
  const { chat, from, date, old_chat_member, new_chat_member } = update;
  const base = {
    conversation: conversationOf(chat.id),
    eventId: String(updateId),
    occurredAt: isoTime(date),
  };
  if (chat.type === "private") {
    return new_chat_member.status === "kicked"
      ? [
          {
            ...base,
            type: "opt_out",
            senderId: String(from.id),
            transport: "telegram",
          },
        ]
      : [];
  }
  if (chat.type !== "group" && chat.type !== "supergroup") return [];
  const nowIn = inChatStatuses.has(new_chat_member.status);
  const wasIn = inChatStatuses.has(old_chat_member.status);
  if (nowIn && !wasIn) {
    return [
      {
        ...base,
        type: "group.joined",
        // Whoever changed the bot's membership is who added it.
        addedBy: from.is_bot === true ? undefined : String(from.id),
        addedByName: from.is_bot === true ? undefined : from.first_name,
        transport: "telegram",
        title: chat.title,
      },
    ];
  }
  return !nowIn && wasIn
    ? [
        {
          ...base,
          type: "group.left",
          by: from.is_bot === true ? undefined : String(from.id),
        },
      ]
    : [];
}

function businessConnectionEvents(
  updateId: number,
  connection: NonNullable<TelegramUpdate["business_connection"]>
): readonly ChannelEvent[] {
  return [
    {
      type: "onbehalf.connection",
      conversation: conversationOf(connection.user_chat_id),
      eventId: String(updateId),
      occurredAt: isoTime(connection.date),
      connectionId: connection.id,
      ownerId: String(connection.user.id),
      enabled: connection.is_enabled,
      canReply: connection.rights?.can_reply === true,
    },
  ];
}

/**
 * Whether an update is a group message that names someone by username, which is the one time the
 * bot's own username matters. Anything else is read with no call to ask who the bot is.
 */
export function namesSomeoneInGroup(envelope: z.infer<typeof updateIdSchema>) {
  const parsed = z
    .looseObject({
      message: z.looseObject({
        chat: z.looseObject({ type: z.string() }),
        entities: z.array(z.looseObject({ type: z.string() })).optional(),
        caption_entities: z
          .array(z.looseObject({ type: z.string() }))
          .optional(),
      }),
    })
    .safeParse(envelope);
  if (!parsed.success) return false;
  const { chat, entities, caption_entities } = parsed.data.message;
  if (chat.type !== "group" && chat.type !== "supergroup") return false;
  return [...(entities ?? []), ...(caption_entities ?? [])].some(
    (entity) => entity.type === "mention" || entity.type === "bot_command"
  );
}

const nobody: BotSelf = Object.freeze({ id: undefined, username: undefined });

export function parseUpdate(
  envelope: z.infer<typeof updateIdSchema>,
  self: BotSelf = nobody
): ParsedUpdate {
  const parsed = updateSchema.safeParse(envelope);
  // Telegram says this is an update and we cannot read it. Refusing would only make it
  // retry for a day, and no retry would read any better.
  if (!parsed.success) return { events: [] };
  const update = parsed.data;
  const id = update.update_id;
  if (update.message) {
    return { events: messageEvents(id, update.message, false, self) };
  }
  if (update.edited_message) {
    return { events: messageEvents(id, update.edited_message, true, self) };
  }
  if (update.business_message) {
    return {
      events: businessMessageEvents(id, update.business_message, false),
    };
  }
  if (update.edited_business_message) {
    return {
      events: businessMessageEvents(id, update.edited_business_message, true),
    };
  }
  if (update.deleted_business_messages) {
    const deleted = update.deleted_business_messages;
    return {
      events: [
        {
          type: "onbehalf.deleted",
          conversation: conversationOf(deleted.chat.id),
          eventId: String(id),
          // The update carries no time of its own.
          occurredAt: new Date(0).toISOString(),
          connectionId: deleted.business_connection_id,
          messageIds: deleted.message_ids.map(String),
        },
      ],
    };
  }
  if (update.business_connection) {
    return { events: businessConnectionEvents(id, update.business_connection) };
  }
  if (update.message_reaction) {
    return { events: reactionEvents(id, update.message_reaction) };
  }
  if (update.callback_query) {
    return {
      events: choiceEvents(id, update.callback_query),
      tapId: update.callback_query.id,
    };
  }
  if (update.my_chat_member) {
    return { events: membershipEvents(id, update.my_chat_member) };
  }
  if (update.stopped_message_generation) {
    return { events: stopEvents(id, update.stopped_message_generation) };
  }
  if (update.poll) {
    const { poll } = update;
    return {
      events: [
        {
          type: "poll.update",
          // A poll's update names no chat: its own id finds it.
          conversation: conversationOf(0),
          eventId: String(id),
          // The update carries no time of its own.
          occurredAt: new Date(0).toISOString(),
          pollId: poll.id,
          counts: poll.options.map((option) => Math.max(0, option.voter_count)),
          voters: Math.max(0, poll.total_voter_count),
          closed: poll.is_closed,
        },
      ],
    };
  }
  return { events: [] };
}

/**
 * The stop under "Thinking…" (decision BD6). Only a private chat has drafts, and there the chat is
 * the person, so it speaks for them as a tap does: input to be checked, never proof.
 */
function stopEvents(
  updateId: number,
  stop: NonNullable<TelegramUpdate["stopped_message_generation"]>
): readonly ChannelEvent[] {
  if (stop.chat.type !== "private") return [];
  return [
    {
      type: "generation.stopped",
      conversation: conversationOf(stop.chat.id, stop.message_thread_id),
      eventId: String(updateId),
      // The update carries no time of its own.
      occurredAt: new Date(0).toISOString(),
      senderId: String(stop.chat.id),
      draftId: String(stop.draft_id),
      transport: "telegram",
    },
  ];
}
