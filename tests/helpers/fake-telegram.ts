/**
 * A real HTTP server that answers like the Bot API, so the real adapter parses real
 * bytes: JSON and multipart in, the `{ok, result}` envelope out, 429 with `retry_after`,
 * and the token in the path. The shapes come from https://core.telegram.org/bots/api.
 * Nothing here ever reaches Telegram, which is the only way to test sending messages.
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { z } from "zod";
import { consentOptionId } from "../../core/turn/onboarding.ts";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

interface FakeTelegramFile {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface FakeTelegramCall {
  readonly method: string;
  readonly params: JsonObject;
  readonly files: Readonly<Record<string, FakeTelegramFile>>;
  readonly at: number;
  /** It was answered with a scripted refusal, so nothing landed. */
  readonly refused?: true | undefined;
  /**
   * Whether the person's phone would make a sound for it. Telegram notifies nobody of an edit
   * (GAP-74), and a send or a pin can ask to be quiet with `disable_notification`.
   */
  readonly notified: boolean;
}

/** A message as it stands now in the chat, after every edit, for a test that reads the screen. */
interface FakeTelegramMessage {
  readonly chatId: string;
  readonly messageId: number;
  readonly method: string;
  readonly text?: string | undefined;
  readonly caption?: string | undefined;
  readonly replyMarkup?: JsonValue | undefined;
  /** How many times it changed in place. */
  readonly edits: number;
  readonly pinned: boolean;
  /** The topic it is in, in a private chat with topics (BD5). */
  readonly threadId?: string | undefined;
  /** The effect it was sent with (BD8). */
  readonly effectId?: string | undefined;
  /** Taken back by the bot (BD10). */
  readonly deleted?: boolean | undefined;
}

/** A topic the bot opened in a private chat (BD5). */
interface FakeTelegramTopic {
  readonly chatId: string;
  readonly threadId: number;
  readonly name: string;
}

/** A native poll the bot put to a chat (GR8), as it stands now: counts only, as Telegram keeps them. */
interface FakeTelegramPoll {
  readonly id: string;
  readonly chatId: string;
  readonly messageId: number;
  readonly question: string;
  readonly options: readonly string[];
  readonly anonymous: boolean;
  counts: number[];
  voters: number;
  closed: boolean;
}

/** A line only one person in a group sees (Bot API 10.2 and 10.3, GR10). */
interface FakeTelegramEphemeral {
  readonly chatId: string;
  readonly receiverId: string;
  readonly ephemeralId: number;
  readonly text: string;
  readonly replyMarkup?: JsonValue | undefined;
  /** It answered this tap, which a bot that is no admin needs within 15 seconds. */
  readonly tapId?: string | undefined;
}

/** The methods that put a new message on a phone. */
const sendMethods: ReadonlySet<string> = new Set([
  "sendPoll",
  "sendMessage",
  "sendPhoto",
  "sendDocument",
  "sendVideo",
  "sendVoice",
  "sendAudio",
  "sendAnimation",
  "sendSticker",
  "sendVideoNote",
  "sendMediaGroup",
  "sendLocation",
]);

/** What Telegram would make a sound for: a new message, or a pin that did not ask to be quiet. */
function notifies(method: string, params: JsonObject) {
  const quiet =
    params.disable_notification === true ||
    params.disable_notification === "true";
  if (sendMethods.has(method)) return !quiet;
  return method === "pinChatMessage" ? !quiet : false;
}

/** The methods a chat's flood limit counts. */
const countedMethods: ReadonlySet<string> = new Set([
  ...sendMethods,
  "editMessageText",
  "editMessageCaption",
  "editMessageMedia",
  "editMessageReplyMarkup",
  "pinChatMessage",
]);

/** What the account's profile holds, for `getMy*` and `setMy*`. */
interface FakeTelegramProfile {
  name: string;
  description: string;
  short_description: string;
  commands: JsonValue[];
  webhookUrl: string;
  webhookSecret: string;
  allowedUpdates: JsonValue[] | undefined;
}

export interface FakeTelegramReply {
  readonly status: number;
  readonly body?: JsonValue | Uint8Array;
  /** Held this long first, for a slow vendor. */
  readonly delayMs?: number;
}

/** Exactly as Telegram words it. */
export function floodReply(retryAfterSeconds: number): FakeTelegramReply {
  return {
    status: 429,
    body: {
      ok: false,
      error_code: 429,
      description: `Too Many Requests: retry after ${String(retryAfterSeconds)}`,
      parameters: { retry_after: retryAfterSeconds },
    },
  };
}

export function refusal(
  status: number,
  description: string
): FakeTelegramReply {
  return { status, body: { ok: false, error_code: status, description } };
}

export function accepted(result: JsonValue): FakeTelegramReply {
  return { status: 200, body: { ok: true, result } };
}

const textField = z.string();
/** A chat or message id as a call wrote it, a number in JSON and words in a form. */
const idField = z.union([z.string(), z.number()]).transform(String);

function idText(value: JsonValue | undefined) {
  return idField.catch("").parse(value);
}
const listField = z.array(jsonValueSchema);

export class FakeTelegram {
  readonly calls: FakeTelegramCall[] = [];
  /** Real updates waiting for `getUpdates`, as Telegram would hold them. */
  readonly pendingUpdates: JsonObject[] = [];
  /** What `getFile` can find, by file id. */
  readonly storedFiles = new Map<
    string,
    { readonly path: string; readonly bytes: Uint8Array }
  >();
  readonly profile: FakeTelegramProfile = {
    name: "Old name",
    description: "",
    short_description: "",
    commands: [],
    webhookUrl: "",
    webhookSecret: "",
    allowedUpdates: undefined,
  };
  readonly #token: string;
  readonly #server: Server;
  #origin = "";
  #nextMessageId = 100;
  readonly #scripted = new Map<string, FakeTelegramReply[]>();
  readonly #scriptedWhen = new Map<
    string,
    {
      readonly when: (params: JsonObject) => boolean;
      readonly reply: FakeTelegramReply;
    }[]
  >();
  readonly #refusedButtonUrls = new Set<string>();
  /** What `getMe` says about topics in private chats (BD5). Off until a test turns it on. */
  topicsEnabled = false;
  /** What `getMe` says about a Main Mini App, which BotFather sets (SXSY4-3). Off until turned on. */
  mainAppEnabled = false;
  /** Topics the bot opened, in order. */
  readonly topics: FakeTelegramTopic[] = [];
  #nextThreadId = 5000;
  /** Every message the bot has in each chat, as it stands now. */
  readonly #messages = new Map<string, FakeTelegramMessage>();
  /** When set, a chat's sends and edits closer together than this get a 429, as Telegram's do. */
  #chatGapMs: number | undefined;
  /** The polls the bot put, by their own id (GR8). */
  readonly polls = new Map<string, FakeTelegramPoll>();
  #nextPollId = 900;
  /** Lines only one person saw, in order (GR10). */
  readonly ephemerals: FakeTelegramEphemeral[] = [];
  #nextEphemeralId = 0;
  /** Whether the bot is an admin of a chat, which lets it say a private line with no tap first. */
  readonly adminIn = new Set<string>();
  /** Each private chat's own menu button, as `setChatMenuButton` last left it (9D). */
  readonly menuButtons = new Map<
    string,
    {
      readonly type: string;
      readonly text: string | undefined;
      readonly url: string | undefined;
    }
  >();
  readonly #lastInChat = new Map<string, number>();
  /** The fake's clock: the real one, or a harness self-test's, so every call is stamped on it. */
  readonly #now: () => number;

  constructor(token: string, now: () => number = Date.now) {
    this.#token = token;
    this.#now = now;
    this.#server = createServer((request, response) => {
      void this.#serve(request, response);
    });
  }

  async #serve(request: IncomingMessage, response: ServerResponse) {
    try {
      const reply = await this.#handle(request);
      if (reply.delayMs) {
        await new Promise((resolve) => {
          setTimeout(resolve, reply.delayMs);
        });
      }
      if (reply.body instanceof Uint8Array) {
        response.writeHead(reply.status, {
          "content-type": "application/octet-stream",
        });
        response.end(reply.body);
        return;
      }
      response.writeHead(reply.status, {
        "content-type": "application/json",
      });
      response.end(JSON.stringify(reply.body ?? {}));
    } catch {
      response.writeHead(500);
      response.end();
    }
  }

  /** Where it listens, for a process that has to be told. */
  get origin() {
    return this.#origin;
  }

  /** Listens on a port the system picks, or on the one a harness keeps to its own range. */
  async start(listenPort = 0) {
    await new Promise<void>((resolve) => {
      this.#server.listen(listenPort, "127.0.0.1", resolve);
    });
    const { port } = z
      .object({ port: z.number() })
      .parse(this.#server.address());
    this.#origin = `http://127.0.0.1:${String(port)}`;
  }

  async close() {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
  }

  reset() {
    this.calls.length = 0;
    this.pendingUpdates.length = 0;
    this.storedFiles.clear();
    this.#scripted.clear();
    this.#scriptedWhen.clear();
    this.#refusedButtonUrls.clear();
    this.#messages.clear();
    this.#lastInChat.clear();
    this.polls.clear();
    this.#nextPollId = 900;
    this.ephemerals.length = 0;
    this.#nextEphemeralId = 0;
    this.adminIn.clear();
    this.topicsEnabled = false;
    this.mainAppEnabled = false;
    this.topics.length = 0;
    this.#nextThreadId = 5000;
    this.#chatGapMs = undefined;
    this.#nextMessageId = 100;
    this.profile.name = "Old name";
    this.profile.description = "";
    this.profile.short_description = "";
    this.profile.commands = [];
    this.profile.webhookUrl = "";
    this.profile.webhookSecret = "";
    this.profile.allowedUpdates = undefined;
  }

  /** The next call to this method gets this answer. Several queue up in order. */
  script(method: string, ...replies: readonly FakeTelegramReply[]) {
    const queue = this.#scripted.get(method) ?? [];
    queue.push(...replies);
    this.#scripted.set(method, queue);
  }

  /** The first call to this method that matches gets this answer, once. */
  scriptWhen(
    method: string,
    when: (params: JsonObject) => boolean,
    reply: FakeTelegramReply
  ) {
    const queue = this.#scriptedWhen.get(method) ?? [];
    queue.push({ when, reply });
    this.#scriptedWhen.set(method, queue);
  }

  /** An address this Telegram will not put on a button, refused on every call that asks it to. */
  refuseButtonUrl(url: string) {
    this.#refusedButtonUrls.add(url);
  }

  /**
   * Telegram's flood limit for one chat: a send or an edit closer than this to the last one is
   * answered 429 with `retry_after`, as the real server does. Off until set.
   */
  limitChats(gapMs: number | undefined) {
    this.#chatGapMs = gapMs;
    this.#lastInChat.clear();
  }

  /** A message the bot sent before this test began, so an edit of it has something to change. */
  holdMessage(
    chatId: number | string,
    messageId: number,
    fields: { readonly text?: string; readonly caption?: string } = {}
  ) {
    this.#messages.set(`${String(chatId)}:${String(messageId)}`, {
      chatId: String(chatId),
      messageId,
      method: fields.caption === undefined ? "sendMessage" : "sendPhoto",
      text: fields.text,
      caption: fields.caption,
      edits: 0,
      pinned: false,
    });
  }

  /**
   * A chat that goes on from an earlier run of this fake (a replay stopped after one scenario and
   * started again): the bot's next message id carries on from the last one it sent, so an id never
   * names two messages, and each earlier message is held so an edit or a delete of it still lands.
   */
  resumeFrom(
    lastMessageId: number,
    held: readonly {
      readonly chatId: number | string;
      readonly messageId: number;
      readonly text?: string;
      readonly caption?: string;
    }[] = []
  ) {
    this.#nextMessageId = Math.max(this.#nextMessageId, lastMessageId);
    for (const { chatId, messageId, ...fields } of held) {
      this.holdMessage(chatId, messageId, fields);
    }
  }

  /** The bot's message as it stands now, after every edit. */
  messageNow(chatId: number | string, messageId: number | string) {
    return this.#messages.get(`${String(chatId)}:${String(messageId)}`);
  }

  /** Every message the bot has in a chat, oldest first, as each stands now. */
  messagesIn(chatId: number | string) {
    return [...this.#messages.values()]
      .filter((message) => message.chatId === String(chatId))
      .toSorted((left, right) => left.messageId - right.messageId);
  }

  /** What would have made the phone sound, in this chat. */
  notificationsIn(chatId: number | string) {
    return this.calls.filter(
      (call) =>
        call.notified &&
        call.refused !== true &&
        idText(call.params.chat_id) === String(chatId)
    );
  }

  #flooded(name: string, params: JsonObject): FakeTelegramReply | undefined {
    const gap = this.#chatGapMs;
    if (gap === undefined || !countedMethods.has(name)) return undefined;
    const chat = idText(params.chat_id);
    const now = this.#now();
    const last = this.#lastInChat.get(chat);
    if (last !== undefined && now - last < gap) {
      return floodReply(Math.max(1, Math.ceil((gap - (now - last)) / 1000)));
    }
    this.#lastInChat.set(chat, now);
    return undefined;
  }

  callsTo(method: string) {
    return this.calls.filter((call) => call.method === method);
  }

  /** As Telegram answers a call with a button whose address it will not take. */
  #buttonRefusal(params: JsonObject): FakeTelegramReply | undefined {
    // A multipart call writes its markup as JSON words, and a JSON call as itself.
    const written = z.string().safeParse(params.reply_markup);
    let parsed: unknown = params.reply_markup;
    if (written.success) {
      try {
        parsed = JSON.parse(written.data);
      } catch {
        return undefined;
      }
    }
    const keyboard = z
      .looseObject({
        inline_keyboard: z.array(
          z.array(z.looseObject({ url: z.string().optional() }))
        ),
      })
      .safeParse(parsed);
    const refused =
      keyboard.success &&
      keyboard.data.inline_keyboard
        .flat()
        .some(
          (button) =>
            button.url !== undefined && this.#refusedButtonUrls.has(button.url)
        );
    return refused
      ? refusal(400, "Bad Request: BUTTON_URL_INVALID")
      : undefined;
  }

  /** The adapter's way out, pointed here. It sees the real URL and real responses. */
  readonly fetch: typeof fetch = (input, init) => {
    const original = new URL(input instanceof Request ? input.url : input);
    if (original.host !== "api.telegram.org") {
      return Promise.reject(new TypeError(`Unexpected host ${original.host}`));
    }
    return fetch(`${this.#origin}${original.pathname}${original.search}`, init);
  };

  /**
   * The same answers with no socket: for a harness's self-test that opens no port. It takes the
   * body as JSON words or bytes, as a bot's client sends it, and answers as `fetch` would.
   */
  readonly direct = async (
    target: string,
    init: {
      readonly contentType?: string;
      readonly body?: string | Uint8Array;
    } = {}
  ) => {
    const original = new URL(target);
    if (original.host !== "api.telegram.org") {
      throw new TypeError(`Unexpected host ${original.host}`);
    }
    const reply = await this.#handleParts(
      `${original.pathname}${original.search}`,
      init.contentType ?? "application/json",
      () => Promise.resolve(Buffer.from(init.body ?? ""))
    );
    if (reply.body instanceof Uint8Array) {
      return new Response(new Uint8Array(reply.body), { status: reply.status });
    }
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  };

  async #handle(request: IncomingMessage): Promise<FakeTelegramReply> {
    return this.#handleParts(
      request.url ?? "/",
      request.headers["content-type"] ?? "",
      async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) {
          chunks.push(z.instanceof(Buffer).parse(chunk));
        }
        return Buffer.concat(chunks);
      }
    );
  }

  async #handleParts(
    target: string,
    contentType: string,
    read: () => Promise<Buffer>
  ): Promise<FakeTelegramReply> {
    const { pathname } = new URL(target, "http://localhost");
    const file = /^\/file\/bot([^/]+)\/(.+)$/u.exec(pathname);
    if (file) return this.#download(file[1] ?? "", file[2] ?? "");
    const method = /^\/bot([^/]+)\/([A-Za-z]+)$/u.exec(pathname);
    if (!method) return refusal(404, "Not Found");
    if (method[1] !== this.#token) return refusal(401, "Unauthorized");

    const parsed = await parseBody(contentType, await read());
    const name = method[2] ?? "";
    const conditional = this.#scriptedWhen.get(name) ?? [];
    const matched = conditional.findIndex(({ when }) => when(parsed.params));
    const scripted =
      matched >= 0
        ? conditional.splice(matched, 1)[0]?.reply
        : (this.#scripted.get(name)?.shift() ??
          this.#buttonRefusal(parsed.params) ??
          this.#flooded(name, parsed.params));
    this.calls.push({
      method: name,
      params: parsed.params,
      files: parsed.files,
      at: this.#now(),
      refused:
        scripted !== undefined && scripted.status >= 400 ? true : undefined,
      notified: notifies(name, parsed.params),
    });
    return scripted ?? this.#answer(name, parsed.params);
  }

  /**
   * The markup a call carried, read the same from JSON and from a multipart form. An empty inline
   * keyboard is no keyboard, as a phone shows it.
   */
  #markupOf(params: JsonObject): JsonValue | undefined {
    const written = z.string().safeParse(params.reply_markup);
    let markup: JsonValue | undefined = params.reply_markup;
    if (written.success) {
      try {
        markup = jsonValueSchema.parse(JSON.parse(written.data));
      } catch {
        return undefined;
      }
    }
    const empty = z
      .looseObject({ inline_keyboard: z.array(z.unknown()).max(0) })
      .safeParse(markup);
    return empty.success ? undefined : markup;
  }

  #remember(method: string, params: JsonObject, messageId: number) {
    const chatId = idText(params.chat_id);
    this.#messages.set(`${chatId}:${String(messageId)}`, {
      chatId,
      messageId,
      method,
      text: z.string().optional().catch(undefined).parse(params.text),
      caption: z.string().optional().catch(undefined).parse(params.caption),
      replyMarkup: this.#markupOf(params),
      edits: 0,
      pinned: false,
      threadId:
        params.message_thread_id === undefined
          ? undefined
          : idText(params.message_thread_id),
      effectId: z
        .string()
        .optional()
        .catch(undefined)
        .parse(params.message_effect_id),
    });
  }

  /** Every message the bot has in one topic, oldest first (BD5). */
  messagesInThread(chatId: number | string, threadId: number | string) {
    return this.messagesIn(chatId).filter(
      (message) => message.threadId === String(threadId)
    );
  }

  /** Deleting the bot's own messages, which Telegram refuses past 48 hours or for one it lacks. */
  #delete(params: JsonObject, many: boolean): FakeTelegramReply {
    const chatId = idText(params.chat_id);
    const idList = z.array(z.union([z.number(), z.string()]));
    const written = z.string().safeParse(params.message_ids);
    const ids = many
      ? idList
          .catch([])
          .parse(
            written.success ? JSON.parse(written.data) : params.message_ids
          )
          .map(String)
      : [idText(params.message_id)];
    if (many && (ids.length === 0 || ids.length > 100)) {
      return refusal(400, "Bad Request: message identifiers are invalid");
    }
    const found = ids.filter((id) => this.#messages.has(`${chatId}:${id}`));
    if (!many && found.length === 0) {
      return refusal(400, "Bad Request: message to delete not found");
    }
    for (const id of found) {
      const key = `${chatId}:${id}`;
      const earlier = this.#messages.get(key);
      if (earlier) this.#messages.set(key, { ...earlier, deleted: true });
    }
    return accepted(true);
  }

  /** A topic in a private chat, where the bot has topics on (BD5). */
  #topic(params: JsonObject): FakeTelegramReply {
    const chatId = idText(params.chat_id);
    if (!this.topicsEnabled || chatId.startsWith("-")) {
      return refusal(400, "Bad Request: the chat is not a forum");
    }
    const name = z.string().min(1).max(128).safeParse(params.name);
    if (!name.success) return refusal(400, "Bad Request: TOPIC_TITLE_EMPTY");
    this.#nextThreadId += 1;
    const topic = { chatId, threadId: this.#nextThreadId, name: name.data };
    this.topics.push(topic);
    return accepted({
      message_thread_id: topic.threadId,
      name: topic.name,
      icon_color: 7_322_096,
    });
  }

  #renameTopic(params: JsonObject): FakeTelegramReply {
    const chatId = idText(params.chat_id);
    const threadId = Number(idText(params.message_thread_id));
    const index = this.topics.findIndex(
      (topic) => topic.chatId === chatId && topic.threadId === threadId
    );
    const topic = this.topics[index];
    if (!topic) return refusal(400, "Bad Request: TOPIC_ID_INVALID");
    const name = z
      .string()
      .min(1)
      .optional()
      .catch(undefined)
      .parse(params.name);
    this.topics[index] = { ...topic, name: name ?? topic.name };
    return accepted(true);
  }

  /** An edit of a message the bot sent, which Telegram refuses for one it does not have. */
  #edit(method: string, params: JsonObject): FakeTelegramReply {
    const chatId = idText(params.chat_id);
    const key = `${chatId}:${idText(params.message_id)}`;
    const earlier = this.#messages.get(key);
    if (!earlier) return refusal(400, "Bad Request: message to edit not found");
    let caption = earlier.caption;
    if (method === "editMessageMedia") {
      const media = z
        .looseObject({ caption: z.string().optional() })
        .safeParse(JSON.parse(z.string().catch("{}").parse(params.media)));
      caption = media.success ? media.data.caption : undefined;
    }
    const text =
      method === "editMessageText"
        ? z.string().optional().catch(undefined).parse(params.text)
        : earlier.text;
    const markup = this.#markupOf(params);
    if (
      method === "editMessageText" &&
      text === earlier.text &&
      JSON.stringify(markup ?? null) ===
        JSON.stringify(earlier.replyMarkup ?? null)
    ) {
      return refusal(
        400,
        "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message"
      );
    }
    this.#messages.set(key, {
      ...earlier,
      text,
      caption,
      // Telegram takes an edit's keyboard as the whole of it: an edit that leaves `reply_markup`
      // out takes the buttons off, a picture swapped in place included.
      replyMarkup: markup,
      edits: earlier.edits + 1,
    });
    return this.#edited(params);
  }

  #pin(params: JsonObject, pinned: boolean): FakeTelegramReply {
    const key = `${idText(params.chat_id)}:${idText(params.message_id)}`;
    const earlier = this.#messages.get(key);
    if (!earlier) {
      return refusal(400, "Bad Request: message to pin not found");
    }
    this.#messages.set(key, { ...earlier, pinned });
    return accepted(true);
  }

  #download(token: string, path: string): FakeTelegramReply {
    if (token !== this.#token) return refusal(401, "Unauthorized");
    for (const stored of this.storedFiles.values()) {
      if (stored.path === path) return { status: 200, body: stored.bytes };
    }
    return refusal(404, "Not Found");
  }

  #sent(params: JsonObject, method = "sendMessage") {
    this.#nextMessageId += 1;
    const chatId = Number(params.chat_id);
    const message: JsonObject = {
      message_id: this.#nextMessageId,
      date: Math.floor(this.#now() / 1000),
      chat: { id: chatId, type: chatId < 0 ? "supergroup" : "private" },
    };
    if (params.text !== undefined) message.text = params.text;
    this.#remember(method, params, this.#nextMessageId);
    return accepted(message);
  }

  /** An edit of the bot's own message answers with that message, under its own id. */
  #edited(params: JsonObject) {
    const chatId = Number(params.chat_id);
    return accepted({
      message_id: Number(params.message_id),
      date: Math.floor(this.#now() / 1000),
      chat: { id: chatId, type: chatId < 0 ? "supergroup" : "private" },
    });
  }

  /** An album is a message for each of its pictures, as Telegram answers it. */
  #album(params: JsonObject): FakeTelegramReply {
    const media = z
      .array(z.looseObject({}))
      .min(2)
      .max(10)
      .safeParse(JSON.parse(z.string().catch("[]").parse(params.media)));
    if (!media.success) {
      return refusal(400, "Bad Request: wrong number of media in the album");
    }
    const messages = media.data.map(() => {
      const sent = this.#sent(params).body;
      return z.looseObject({ result: jsonValueSchema }).parse(sent).result;
    });
    return accepted(messages);
  }

  /** A native poll, kept with zero votes, answered as the Message Telegram returns (GR8). */
  #poll(params: JsonObject): FakeTelegramReply {
    const written = z.string().safeParse(params.options);
    const options = z
      .array(z.looseObject({ text: z.string().min(1).max(100) }))
      .min(1)
      .max(12)
      .safeParse(written.success ? JSON.parse(written.data) : params.options);
    const question = z.string().min(1).max(300).safeParse(params.question);
    if (!options.success || !question.success) {
      return refusal(400, "Bad Request: poll must have at least 1 option");
    }
    const sent = this.#sent(params, "sendPoll");
    const message = z
      .looseObject({ result: z.looseObject({ message_id: z.number() }) })
      .parse(sent.body);
    this.#nextPollId += 1;
    const poll: FakeTelegramPoll = {
      id: `poll-${String(this.#nextPollId)}`,
      chatId: idText(params.chat_id),
      messageId: message.result.message_id,
      question: question.data,
      options: options.data.map(({ text }) => text),
      anonymous:
        params.is_anonymous !== false && params.is_anonymous !== "false",
      counts: options.data.map(() => 0),
      voters: 0,
      closed: false,
    };
    this.polls.set(poll.id, poll);
    return accepted({
      ...message.result,
      poll: this.pollObject(poll),
    });
  }

  /** A poll as the Bot API writes one: counts only, never who. */
  pollObject(poll: FakeTelegramPoll): JsonObject {
    return {
      id: poll.id,
      question: poll.question,
      options: poll.options.map((text, index) => ({
        persistent_id: `${poll.id}-${String(index)}`,
        text,
        voter_count: poll.counts[index] ?? 0,
      })),
      total_voter_count: poll.voters,
      is_closed: poll.closed,
      is_anonymous: poll.anonymous,
      type: "regular",
      allows_multiple_answers: false,
      allows_revoting: true,
      members_only: false,
    };
  }

  /** Votes come in, as the room taps them: the counts the next `poll` update carries. */
  vote(pollId: string, counts: readonly number[], voters: number) {
    const poll = this.polls.get(pollId);
    if (!poll || poll.closed) return undefined;
    poll.counts = [...counts];
    poll.voters = voters;
    return poll;
  }

  #stopPoll(params: JsonObject): FakeTelegramReply {
    const chatId = idText(params.chat_id);
    const messageId = Number(idText(params.message_id));
    const poll = [...this.polls.values()].find(
      (entry) => entry.chatId === chatId && entry.messageId === messageId
    );
    if (!poll)
      return refusal(400, "Bad Request: message with poll to stop not found");
    if (poll.closed)
      return refusal(400, "Bad Request: poll has already been closed");
    poll.closed = true;
    return accepted(this.pollObject(poll));
  }

  /**
   * A line only one person sees: a bot that is no admin there may say it only as the answer to
   * that person's tap, within its window, as Telegram's rule is (Bot API 10.2 and 10.3).
   */
  #ephemeral(params: JsonObject): FakeTelegramReply {
    const written = z.string().safeParse(params.ephemeral_message_parameters);
    const parsed = z
      .looseObject({
        receiver_user_id: z.number().optional(),
        callback_query_id: z.string().optional(),
      })
      .safeParse(
        written.success
          ? JSON.parse(written.data)
          : params.ephemeral_message_parameters
      );
    if (!parsed.success) {
      return refusal(400, "Bad Request: invalid ephemeral message parameters");
    }
    const chatId = idText(params.chat_id);
    const tapId = parsed.data.callback_query_id;
    if (tapId === undefined && !this.adminIn.has(chatId)) {
      return refusal(
        400,
        "Bad Request: not enough rights to send ephemeral messages"
      );
    }
    this.#nextEphemeralId += 1;
    this.ephemerals.push({
      chatId,
      receiverId: String(parsed.data.receiver_user_id ?? ""),
      ephemeralId: this.#nextEphemeralId,
      text: z.string().catch("").parse(params.text),
      replyMarkup: this.#markupOf(params),
      tapId,
    });
    return accepted({
      message_id: 0,
      ephemeral_message_id: this.#nextEphemeralId,
      date: Math.floor(this.#now() / 1000),
      chat: { id: Number(chatId), type: "supergroup" },
      receiver_user: { id: parsed.data.receiver_user_id ?? 0, is_bot: false },
      text: params.text ?? "",
    });
  }

  #answer(method: string, params: JsonObject): FakeTelegramReply {
    if (
      method === "sendMessage" &&
      params.ephemeral_message_parameters !== undefined
    ) {
      return this.#ephemeral(params);
    }
    switch (method) {
      case "sendPoll":
        return this.#poll(params);
      case "stopPoll":
        return this.#stopPoll(params);
      case "sendMessage":
      case "sendPhoto":
      case "sendDocument":
      case "sendVideo":
      case "sendVoice":
      case "sendAudio":
      case "sendAnimation":
      case "sendSticker":
      case "sendVideoNote":
        return this.#sent(params, method);
      case "sendMediaGroup":
        return this.#album(params);
      case "editMessageText":
      case "editMessageMedia":
      case "editMessageReplyMarkup":
        return this.#edit(method, params);
      case "pinChatMessage":
        return this.#pin(params, true);
      case "unpinChatMessage":
        return this.#pin(params, false);
      case "deleteMessage":
        return this.#delete(params, false);
      case "deleteMessages":
        return this.#delete(params, true);
      case "createForumTopic":
        return this.#topic(params);
      case "editForumTopic":
        return this.#renameTopic(params);
      // "Thinking…", which shows on their phone and is never a message of its own (BD6).
      case "sendMessageDraft":
        return idText(params.chat_id).startsWith("-")
          ? refusal(400, "Bad Request: drafts are for private chats only")
          : accepted(true);
      case "sendChatAction":
      case "setMessageReaction":
      case "answerCallbackQuery":
      case "leaveChat":
        return accepted(true);
      // A private chat's own menu button (9D), as Telegram checks it: https only for a Mini App.
      case "setChatMenuButton": {
        const chat = idText(params.chat_id);
        if (chat.startsWith("-")) {
          return refusal(
            400,
            "Bad Request: a menu button is for private chats"
          );
        }
        const written = z.string().safeParse(params.menu_button);
        const menu = z
          .looseObject({
            type: z.enum(["default", "commands", "web_app"]),
            text: z.string().min(1).max(64).optional(),
            web_app: z.object({ url: z.string() }).optional(),
          })
          .safeParse(
            written.success ? JSON.parse(written.data) : params.menu_button
          );
        if (
          !menu.success ||
          (menu.data.type === "web_app" &&
            (menu.data.text === undefined ||
              !(menu.data.web_app?.url ?? "").startsWith("https://")))
        ) {
          return refusal(400, "Bad Request: BUTTON_URL_INVALID");
        }
        this.menuButtons.set(chat, {
          type: menu.data.type,
          text: menu.data.text,
          url: menu.data.web_app?.url,
        });
        return accepted(true);
      }
      case "getChatMenuButton": {
        const menu = this.menuButtons.get(idText(params.chat_id));
        return accepted(
          menu?.url === undefined
            ? { type: menu?.type ?? "default" }
            : {
                type: menu.type,
                text: menu.text ?? "",
                web_app: { url: menu.url },
              }
        );
      }
      case "getFile": {
        const stored = this.storedFiles.get(textField.parse(params.file_id));
        return stored
          ? accepted({
              file_id: textField.parse(params.file_id),
              file_unique_id: "unique",
              file_size: stored.bytes.byteLength,
              file_path: stored.path,
            })
          : refusal(
              400,
              "Bad Request: wrong file_id or the file is temporarily unavailable"
            );
      }
      case "getMe":
        return accepted({
          id: 1,
          is_bot: true,
          first_name: this.profile.name,
          username: "fake_agent_bot",
          has_topics_enabled: this.topicsEnabled,
          has_main_web_app: this.mainAppEnabled,
        });
      case "getMyName":
        return accepted({ name: this.profile.name });
      case "getMyDescription":
        return accepted({ description: this.profile.description });
      case "getMyShortDescription":
        return accepted({
          short_description: this.profile.short_description,
        });
      case "getMyCommands":
        return accepted(this.profile.commands);
      case "setMyName":
        this.profile.name = textField.parse(params.name);
        return accepted(true);
      case "setMyDescription":
        this.profile.description = textField.parse(params.description);
        return accepted(true);
      case "setMyShortDescription":
        this.profile.short_description = textField.parse(
          params.short_description
        );
        return accepted(true);
      case "setMyCommands":
        this.profile.commands = listField.parse(params.commands);
        return accepted(true);
      case "getWebhookInfo": {
        const info: JsonObject = {
          url: this.profile.webhookUrl,
          has_custom_certificate: false,
          pending_update_count: this.pendingUpdates.length,
        };
        if (this.profile.allowedUpdates) {
          info.allowed_updates = this.profile.allowedUpdates;
        }
        return accepted(info);
      }
      case "setWebhook":
        this.profile.webhookUrl = textField.parse(params.url);
        this.profile.webhookSecret = textField.parse(params.secret_token);
        this.profile.allowedUpdates = listField
          .optional()
          .parse(params.allowed_updates);
        return accepted(true);
      case "deleteWebhook":
        this.profile.webhookUrl = "";
        return accepted(true);
      case "getUpdates":
        return this.#updates(params);
      default:
        return refusal(404, "Not Found: method not found");
    }
  }

  #updates(params: JsonObject): FakeTelegramReply {
    if (this.profile.webhookUrl) {
      return refusal(
        409,
        "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first"
      );
    }
    // As on the real server: asking for an offset confirms everything before it.
    const offset = z.number().optional().parse(params.offset);
    if (offset !== undefined) {
      const kept = this.pendingUpdates.filter(
        (update) => z.number().parse(update.update_id) >= offset
      );
      this.pendingUpdates.length = 0;
      this.pendingUpdates.push(...kept);
    }
    return {
      ...accepted([...this.pendingUpdates]),
      // A long poll with nothing to say holds on for a moment, without holding up a test.
      delayMs: this.pendingUpdates.length === 0 ? 20 : 0,
    };
  }
}

async function parseBody(contentType: string, body: Buffer) {
  if (contentType.startsWith("multipart/form-data")) {
    const form = await new Response(new Uint8Array(body), {
      headers: { "content-type": contentType },
    }).formData();
    const params: Record<string, JsonValue> = {};
    const files: Record<string, FakeTelegramFile> = {};
    for (const [key, value] of form.entries()) {
      if (value instanceof File) {
        files[key] = {
          name: value.name,
          mediaType: value.type,
          // oxlint-disable-next-line eslint/no-await-in-loop -- One part at a time, in order.
          bytes: new Uint8Array(await value.arrayBuffer()),
        };
      } else {
        // A form body writes every line break in a field as CRLF, and the Bot API keeps none of
        // the carriage returns (TDLib's clean_input_string skips each '\r'), so a caption a person
        // sees, and a lane reads, has plain newlines.
        params[key] = value.replaceAll("\r", "");
      }
    }
    return { params, files };
  }
  const text = body.toString("utf8");
  return {
    params: text ? jsonObjectSchema.parse(JSON.parse(text)) : {},
    files: {},
  };
}

/** What a call said, for a call that says something. */
export function textOf(call: FakeTelegramCall | undefined) {
  return z.string().parse(call?.params.text);
}

export async function startFakeTelegram(token: string, port = 0) {
  const fake = new FakeTelegram(token);
  await fake.start(port);
  return fake;
}

// What Telegram sends ---------------------------------------------------------------

interface MessageParts {
  readonly chatId?: number;
  readonly chatType?: string;
  readonly fromId?: number;
  readonly messageId?: number;
  readonly date?: number;
  readonly languageCode?: string;
  /** The sender's first name as Telegram gives it, "Test" unless a harness names its person. */
  readonly firstName?: string | undefined;
  readonly fields?: JsonObject;
}

let nextUpdateId = 1000;

export function freshUpdateId() {
  nextUpdateId += 1;
  return nextUpdateId;
}

/** A `Message` as the Bot API writes one. */
export function telegramMessage(parts: MessageParts = {}): JsonObject {
  const fromId = parts.fromId ?? 4242;
  const chatId = parts.chatId ?? fromId;
  return {
    message_id: parts.messageId ?? 7,
    date: parts.date ?? 1_793_800_000,
    chat: {
      id: chatId,
      type: parts.chatType ?? (chatId < 0 ? "supergroup" : "private"),
      first_name: parts.firstName ?? "Test",
    },
    from: {
      id: fromId,
      is_bot: false,
      first_name: parts.firstName ?? "Test",
      language_code: parts.languageCode ?? "en",
    },
    ...parts.fields,
  };
}

/**
 * An update's message dated when it is sent, as Telegram dates a real one, to the next whole second:
 * a typed yes counts only when written after its question (LPA3, LPX1), and the fake's own date is
 * older than any question. A lane posts every update through this, taps and all (a tap carries no
 * date of its own, so it passes as it is).
 */
export function datedWhenSent(update: JsonObject): JsonObject {
  const message = jsonObjectSchema.safeParse(update.message);
  if (!message.success) return update;
  return {
    ...update,
    message: { ...message.data, date: Math.ceil(Date.now() / 1000) },
  };
}

export function messageUpdate(
  parts: MessageParts = {},
  updateId = freshUpdateId()
): JsonObject {
  return { update_id: updateId, message: telegramMessage(parts) };
}

export function textUpdate(
  text: string,
  parts: MessageParts = {},
  updateId = freshUpdateId()
) {
  return messageUpdate(
    { ...parts, fields: { ...parts.fields, text } },
    updateId
  );
}

/** A contact card. `userId` is what Telegram itself ties the card to, when it can. */
export function contactUpdate(
  phone: string,
  options: MessageParts & { readonly userId?: number } = {},
  updateId = freshUpdateId()
) {
  const { userId, ...parts } = options;
  const contact: JsonObject = {
    phone_number: phone,
    first_name: parts.firstName ?? "Test",
  };
  if (userId !== undefined) contact.user_id = userId;
  return messageUpdate(
    { ...parts, fields: { ...parts.fields, contact } },
    updateId
  );
}

/** A `poll` update: how one of the bot's polls stands now, counts only (GR8). */
export function pollUpdate(
  fake: FakeTelegram,
  pollId: string,
  updateId = freshUpdateId()
): JsonObject {
  const poll = fake.polls.get(pollId);
  if (!poll) throw new Error(`No poll ${pollId}.`);
  return { update_id: updateId, poll: fake.pollObject(poll) };
}

/** A person as a service message names them. */
function memberOf(person: { readonly id: number; readonly name: string }) {
  return { id: person.id, is_bot: false, first_name: person.name };
}

/** Someone joining a group, or leaving it, as the service message every bot gets (GR13, GR14). */
export function membersUpdate(
  chatId: number,
  change: {
    readonly joined?: readonly { readonly id: number; readonly name: string }[];
    readonly left?: { readonly id: number; readonly name: string } | undefined;
  },
  updateId = freshUpdateId()
): JsonObject {
  const fields: JsonObject = {};
  if (change.joined) fields.new_chat_members = change.joined.map(memberOf);
  if (change.left) fields.left_chat_member = memberOf(change.left);
  return messageUpdate(
    {
      chatId,
      fromId: change.joined?.[0]?.id ?? change.left?.id ?? 1,
      fields,
    },
    updateId
  );
}

export function tapUpdate(
  data: string,
  parts: MessageParts & {
    readonly label?: string;
    readonly tapId?: string;
  } = {},
  updateId = freshUpdateId()
): JsonObject {
  const message = telegramMessage(parts);
  return {
    update_id: updateId,
    callback_query: {
      id: parts.tapId ?? `tap-${String(updateId)}`,
      from: message.from ?? null,
      chat_instance: "instance",
      data,
      message: {
        ...message,
        reply_markup: {
          inline_keyboard: [
            [{ text: parts.label ?? "Okay", callback_data: data }],
          ],
        },
      },
    },
  };
}

/** A call's buttons, as words, to look for a callback or a share button in. */
function markupOf(call: FakeTelegramCall) {
  return JSON.stringify(call.params.reply_markup ?? "");
}

/**
 * Someone new is let in on Telegram, whichever way the door asks (decision FI4): with
 * `door.mergedConsent` off, "hello", the consent tap, then the contact; with it on (the default
 * since PO1), "hello" and the contact under the one button that says Agree. The tap is sent only
 * where the button was offered, so a harness that takes people in through this works either way.
 * Waits for each prompt, then for the welcome and its one question. Nothing here reaches a model.
 * What it gives back lets a harness time the welcome: how many bubbles that chat had when the
 * number went, and when it went.
 */
export async function admitOnTelegram<TDelivered>(input: {
  readonly fake: FakeTelegram;
  readonly deliver: (update: JsonObject) => Promise<TDelivered>;
  readonly fromId: number;
  readonly phone: string;
  readonly timeoutMs?: number | undefined;
  /** Their first words, "hello" unless a harness says otherwise, and that message's id. */
  readonly text?: string | undefined;
  readonly messageId?: number | undefined;
  /** Their first name as Telegram gives it, "Test" unless a harness names its person. */
  readonly firstName?: string | undefined;
  /** When each update says it was sent, in seconds, for a harness that reads the clock. */
  readonly date?: number | undefined;
  /**
   * Or a clock read as each update goes, in seconds, so the tap and the number are dated after the
   * question they answer, as a real person's are (LPA3, LPX1).
   */
  readonly datedAsSent?: (() => number) | undefined;
  /** The chat, when it is not their own private one. */
  readonly chatId?: number | undefined;
  /**
   * Wait only for the welcome, not its question, where a harness reads the question itself. Since
   * OBM1 the two are one message, so this waits as the default does.
   */
  readonly welcomeOnly?: boolean | undefined;
}) {
  const { fake, fromId } = input;
  const dated = () => input.datedAsSent?.() ?? input.date;
  const chatId = input.chatId ?? fromId;
  const timeoutMs = input.timeoutMs ?? 30_000;
  const calls = () =>
    fake
      .callsTo("sendMessage")
      .filter((call) => idText(call.params.chat_id) === String(chatId));
  const waitFor = async (what: string, test: () => boolean) => {
    const deadline = Date.now() + timeoutMs;
    /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
    while (Date.now() < deadline) {
      if (test()) return;
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw new Error(`Timed out waiting for ${what} for ${String(fromId)}.`);
  };
  const before = calls().length;
  await input.deliver(
    textUpdate(input.text ?? "hello", {
      fromId,
      chatId,
      date: dated(),
      messageId: input.messageId,
      firstName: input.firstName,
    })
  );
  // The question is the one that offers the consent tap or the share button, never the first
  // bubble, which can carry a keyboard of its own to take away.
  const asking = (call: FakeTelegramCall) =>
    markupOf(call).includes(`c:${consentOptionId}`) ||
    markupOf(call).includes("request_contact");
  await waitFor("the first question", () => calls().slice(before).some(asking));
  if (
    calls()
      .slice(before)
      .some((call) => markupOf(call).includes(`c:${consentOptionId}`))
  ) {
    const asked = calls().length;
    await input.deliver(
      tapUpdate(`c:${consentOptionId}`, { fromId, chatId, date: dated() })
    );
    await waitFor("the number ask", () =>
      calls()
        .slice(asked)
        .some((call) => markupOf(call).includes("request_contact"))
    );
  }
  const shared = calls().length;
  const sharedAt = Date.now();
  await input.deliver(
    contactUpdate(input.phone, {
      fromId,
      userId: fromId,
      chatId,
      date: dated(),
      firstName: input.firstName,
    })
  );
  // The welcome and its question are one message since OBM1, so either wait ends on that one.
  await waitFor("the welcome", () => calls().length >= shared + 1);
  return { shared, sharedAt };
}
