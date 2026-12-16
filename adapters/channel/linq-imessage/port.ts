/**
 * iMessage through Linq, on Linq's own SDK with an API key. Everything a person feels is
 * decided in core; this says how each intent lands on this provider, and reports it
 * honestly when it lands as something less.
 *
 * Built from @linqapp/sdk 0.47.1 and docs.linqapp.com, read 2026-11-04. No Linq key
 * exists yet, so this has only met a fake server speaking that wire format.
 */
import { createHash } from "node:crypto";
import type {
  Bubble,
  ButtonRows,
  ChannelPort,
  ConversationActivity,
  ConversationRef,
  FetchedAttachment,
  FileLink,
  InboundWebhook,
  MessageRef,
  OutFile,
  Outcome,
} from "@core/ports/channel";
import {
  afterLanded,
  buttonIsValid,
  ChannelSendError,
  handoffWording,
} from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import { ChatLanes } from "@core/ports/pacing";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  gapBeforeBubbleMs,
  gapBeforeLinkMs,
  outboundLeft,
  PairWindow,
} from "./budget";
import {
  capabilitiesFor,
  customByTone,
  editWindowMs,
  hintOf,
  maxUploadBytes,
  tapbackByEmoji,
  tapbackByTone,
  workEmojiByTone,
  voiceMemoFormats,
} from "./capabilities";
import type { LinqHint, Tapback } from "./capabilities";
import { createPresence } from "./presence";
import { attachmentReferenceSchema, receiveLinqWebhook } from "./webhook";
import {
  asPortError,
  attachmentHost,
  blockedOutcome,
  createLinqClient,
  isAbort,
  landingOfRequest,
  pause,
  requestOptions,
  sendFailed,
  statusOf,
  withAttempts,
} from "./wire";

type LinqClient = ReturnType<typeof createLinqClient>;
type MessageContent = Parameters<
  LinqClient["chats"]["messages"]["send"]
>[1]["message"];
type MessagePart = NonNullable<MessageContent["parts"]>[number];
type ContentType = Parameters<
  LinqClient["attachments"]["create"]
>[0]["content_type"];

/** Linq asks for a queue rather than as fast as possible. This is the least it gets. */
const minGapMs = 800;
/** Linq's limit on a link part. Past this it can only go as text. */
const maxLinkChars = 2048;
/** More than a model can take as any kind of file. A bigger one is not worth holding. */
const maxFetchBytes = 25 * 1024 * 1024;

const urlTailPattern = /[.,;:!?)\]}]+$/u;

/**
 * A bubble cut into what must go separately. A `link` part is a rich preview card the provider
 * fetches with nobody clicking (VENDOR; the SDK says a text part sends a URL with no card), so
 * only an address `mayPreview` allows becomes one: the one a search listed this turn, picked by
 * `previewAddress` and carried as `options.linkPreview` (decision WV5). Every other address, which
 * a model may have written, stays inside its text, as the SMS path already sends everything
 * (decision SG3). A caller that allows none keeps every address in the text.
 *
 * `cutAddresses` is for a conversation nothing has been said in yet: there an address with no
 * card is cut out of its words as well, as text of its own, so `planMessages` can keep it out of
 * the first message as it keeps a link (decision BX3).
 */
function segmentsOf(
  text: string,
  mayPreview: (url: string) => boolean = () => true,
  cutAddresses = false
) {
  const segments: { kind: "text" | "link" | "address"; value: string }[] = [];
  const pushText = (value: string) => {
    const trimmed = value.trim();
    if (trimmed) segments.push({ kind: "text", value: trimmed });
  };
  let cursor = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/giu)) {
    const tail = urlTailPattern.exec(match[0])?.[0] ?? "";
    const url = match[0].slice(0, match[0].length - tail.length);
    const card = mayPreview(url);
    if (url.length <= maxLinkChars && (card || cutAddresses)) {
      pushText(text.slice(cursor, match.index));
      segments.push({ kind: card ? "link" : "address", value: url });
      cursor = match.index + url.length;
    }
  }
  pushText(text.slice(cursor));
  return segments;
}

interface PlannedMessage {
  readonly bubble: number;
  /** An `address` is text with no card: an address cut out of its words, sent as it is written. */
  readonly kind: "text" | "link" | "address";
  readonly value: string;
  /** Stable for this part of this bubble, whatever order the plan ends up in. */
  readonly part: string;
  /** Other bubbles that went out inside this one. */
  readonly carries?: readonly number[];
}

/**
 * The messages a `say` becomes. Links go on their own, and the first thing we ever send
 * someone is not a link: a line whose first message carries one is what gets flagged.
 * An address with no card counts as one there too, since it is still a link to read (BX3).
 * A link with nothing to go ahead of it is held, and the caller hears that.
 */
function planMessages(
  bubbles: readonly Bubble[],
  options: {
    readonly splitLinks: boolean;
    readonly firstEver: boolean;
    /** The one address allowed a preview card this turn, exactly as it is written. */
    readonly linkPreview?: string | undefined;
  }
) {
  const messages: PlannedMessage[] = [];
  const waiting: PlannedMessage[] = [];
  let spoken = !options.firstEver;
  const mayPreview = (url: string) => url === options.linkPreview;
  for (const [bubble, { text }] of bubbles.entries()) {
    const segments = options.splitLinks
      ? segmentsOf(text, mayPreview, options.firstEver)
      : [{ kind: "text" as const, value: text.trim() }];
    for (const [index, segment] of segments.entries()) {
      const planned = {
        bubble,
        kind: segment.kind,
        value: segment.value,
        part: `${String(bubble)}.${String(index)}`,
      };
      if (segment.kind !== "text" && !spoken) {
        waiting.push(planned);
      } else {
        messages.push(planned);
        if (segment.kind === "text") {
          spoken = true;
          messages.push(...waiting.splice(0));
        }
      }
    }
  }
  return { messages, held: waiting };
}

/** One message in place of several, because this conversation is talking into silence. */
function mergeText(messages: readonly PlannedMessage[]) {
  const texts = messages.filter((message) => message.kind === "text");
  const [first, ...rest] = texts;
  if (!first || rest.length === 0) return messages;
  const merged: PlannedMessage = {
    ...first,
    value: texts.map((message) => message.value).join("\n"),
    carries: rest
      .map((message) => message.bubble)
      .filter((bubble) => bubble !== first.bubble),
  };
  return messages.flatMap((message) => {
    if (message === first) return [merged];
    return message.kind === "text" ? [] : [message];
  });
}

function hasUrl(text: string) {
  return /https?:\/\//iu.test(text);
}

function textPart(value: string): MessagePart {
  return { type: "text", value };
}

/** A file's name reaches Linq and then a phone. It says nothing about a path. */
function safeFileName(name: string) {
  const base = name.split(/[\\/]/u).at(-1) ?? "";
  const clean = base
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .slice(0, 200);
  return clean === "" ? "file" : clean;
}

/** Linq lists these as rejected outright, whatever its type says it accepts. */
const refusedMediaTypes: ReadonlySet<string> = new Set([
  "image/webp",
  "image/svg+xml",
  "audio/flac",
  "audio/ogg",
  "application/ogg",
]);

const uploadableMediaTypes: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/tiff",
  "image/bmp",
  "image/x-icon",
  "video/mp4",
  "video/quicktime",
  "video/mpeg",
  "video/mpeg2",
  "video/x-m4v",
  "video/x-msvideo",
  "video/3gpp",
  "audio/mpeg",
  "audio/mp3",
  "audio/x-m4a",
  "audio/mp4",
  "audio/x-caf",
  "audio/x-wav",
  "audio/x-aiff",
  "audio/aiff",
  "audio/aac",
  "audio/midi",
  "audio/amr",
  "application/pdf",
  "application/vnd.apple.pkpass",
  "text/plain",
  "text/markdown",
  "text/vcard",
  "text/rtf",
  "text/csv",
  "text/html",
  "text/calendar",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/x-iwork-pages-sffpages",
  "application/x-iwork-numbers-sffnumbers",
  "application/x-iwork-keynote-sffkey", // gitleaks:allow -- a media type, not a key.
  "application/epub+zip",
  "text/xml",
  "application/json",
  "application/zip",
  "application/x-gzip",
] satisfies readonly ContentType[]);

function isUploadable(mediaType: string): mediaType is ContentType {
  return uploadableMediaTypes.has(mediaType);
}

function uploadTypeOf(mediaType: string): ContentType | undefined {
  // Linq's memo table says `audio/wav`, and its upload type calls that `audio/x-wav`.
  const normalized = mediaType === "audio/wav" ? "audio/x-wav" : mediaType;
  return !refusedMediaTypes.has(normalized) && isUploadable(normalized)
    ? normalized
    : undefined;
}

const skipped = (reason: string): Outcome => ({ mode: "skipped", reason });
const blockedByPolicy = {
  mode: "blocked",
  reason: "policy",
} as const satisfies Outcome;

/** A chat we hold only to say one thing in. Anything more is not on offer there. */
const groupsTakeNoIntents = {
  mode: "skipped",
  reason: "direct messages only",
} as const satisfies Outcome;

/**
 * Scoped to the chat, because Linq asks for a globally unique key and several of ours
 * mean something only inside one conversation, such as "disclosure". Same chat, same
 * key, same part: the same hash, on any replica, on any attempt.
 */
function wireKey(chatId: string, key: string, part: string) {
  return createHash("sha256")
    .update(`${chatId}\u0000${key}\u0000${part}`)
    .digest("hex");
}

type Sent = Extract<Outcome, { mode: "native" | "blocked" }> & {
  readonly service?: string | null | undefined;
};

/** What landed, in terms of what was hoped for. */
function landed(
  sent: Sent,
  hint: LinqHint,
  options: { readonly threadLost: boolean; readonly merged: boolean }
): Outcome {
  if (sent.mode === "blocked") return sent;
  const { id, service } = sent;
  if (service === "SMS" && hint.transport !== "sms") {
    return {
      mode: "degraded",
      as: "sms",
      id,
      reason: "the recipient could not be reached on anything richer",
    };
  }
  if (service === "RCS" && hint.transport === "imessage") {
    return {
      mode: "degraded",
      as: "rcs",
      id,
      reason: "the recipient is not on iMessage right now",
    };
  }
  if (options.merged) {
    return {
      mode: "degraded",
      as: "one message",
      id,
      reason: "this conversation has had few replies",
    };
  }
  if (options.threadLost) {
    return {
      mode: "degraded",
      as: "plain message",
      id,
      reason: "this transport has no threaded replies",
    };
  }
  return { mode: "native", id };
}

/** A short lived link for one read, from the one host Linq serves attachments from. */
function isAttachmentUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === attachmentHost;
  } catch {
    return false;
  }
}

export function createLinqPort(deps: AdapterDeps): ChannelPort {
  let cachedClient: LinqClient | undefined;
  const client = () => {
    cachedClient ??= createLinqClient(deps);
    return cachedClient;
  };
  const presence = createPresence(deps, client);
  const pairs = new PairWindow();
  const lanes = new ChatLanes(deps.now, minGapMs);
  /** Lines this process has heard are flagged. Linq's own refusal is what counts. */
  const flaggedLines = new Set<string>();
  /** Voice memo results by key. That endpoint takes no idempotency key of its own. */
  const memoOutcomes = new Map<string, Outcome>();

  const activityOf = async (
    conversation: ConversationRef
  ): Promise<ConversationActivity | undefined> =>
    deps.conversationActivity?.(conversation).catch(() => undefined);

  /**
   * Whether we have ever sent anything here, as far as anyone can tell. Not knowing
   * counts as no, which only means a link waits behind some words.
   */
  const isFirstEver = (
    conversation: ConversationRef,
    activity: ConversationActivity | undefined
  ) =>
    !presence.hasSentHere(conversation.conversationId) &&
    activity?.lastOutboundAt === undefined;

  /** One message, with its key on every attempt. A refusal comes back as what it is. */
  async function sendMessage(
    conversation: ConversationRef,
    content: {
      readonly parts: readonly MessagePart[];
      readonly replyTo?: string | undefined;
      readonly key: string;
      /** iMessage's confetti, on good news only (BD8). RCS and SMS drop it without a word. */
      readonly effect?: "celebrate" | undefined;
    },
    ctl: Ctl
  ): Promise<Sent> {
    const chatId = conversation.conversationId;
    const wait = pairs.waitMs(chatId, deps.now());
    if (wait !== undefined) {
      return {
        mode: "blocked",
        reason: "rate",
        retryAfter: new Date(deps.now() + wait).toISOString(),
      };
    }
    await pause(lanes.remainingMs(chatId), ctl.signal);
    // Whether any request of this send may have reached Linq (LAH7): only then can a failure have
    // landed. No key, or a stop before a request began, sends nothing.
    const tried = { mayHaveLeft: false };
    const attempt = (replyTo: string | undefined) =>
      withAttempts(ctl, deps.now, () => {
        const linq = client();
        if (ctl.signal.aborted) {
          throw new PortError("linq.aborted", "The send was cancelled.");
        }
        return linq.chats.messages
          .send(
            chatId,
            {
              message: {
                parts: [...content.parts],
                idempotency_key: content.key,
                reply_to: replyTo ? { message_id: replyTo } : undefined,
                effect:
                  content.effect === "celebrate"
                    ? { type: "screen", name: "confetti" }
                    : undefined,
              },
            },
            requestOptions(ctl.signal)
          )
          .catch((cause: unknown) => {
            if (landingOfRequest(cause) === "unknown") tried.mayHaveLeft = true;
            throw cause;
          });
      });
    try {
      let response;
      try {
        response = await attempt(content.replyTo);
      } catch (cause) {
        // The message it answers is gone. The reply still has something to say.
        const status = statusOf(cause);
        if (!content.replyTo || (status !== 400 && status !== 404)) throw cause;
        response = await attempt(undefined);
      }
      // A key already used on a failed send comes back as that failure, sending nothing.
      if (response.message.delivery_status === "failed") {
        throw sendFailed(
          new PortError(
            "linq.send_failed",
            "Linq says this send has already failed."
          ),
          "not_sent"
        );
      }
      pairs.record(chatId, deps.now());
      lanes.sent(chatId);
      presence.noteOutbound(chatId);
      return {
        mode: "native",
        id: response.message.id,
        service: response.message.service,
      };
    } catch (cause) {
      if (cause instanceof ChannelSendError) throw cause;
      const blocked = blockedOutcome(cause, deps.now());
      if (blocked) return blocked;
      const landing = tried.mayHaveLeft ? "unknown" : "not_sent";
      if (isAbort(cause) || ctl.signal.aborted) {
        throw sendFailed(
          new PortError("linq.aborted", "The send was cancelled."),
          landing
        );
      }
      throw sendFailed(cause, landing);
    }
  }

  /** Whatever else is going to this chat goes first, so a person reads things in order. */
  function say(
    conversation: ConversationRef,
    bubbles: readonly Bubble[],
    options: Parameters<ChannelPort["say"]>[2],
    ctl: Ctl
  ): Promise<readonly Outcome[]> {
    return lanes.exclusive(conversation.conversationId, () =>
      sayInTurn(conversation, bubbles, options, ctl)
    );
  }

  async function sayInTurn(
    conversation: ConversationRef,
    bubbles: readonly Bubble[],
    options: Parameters<ChannelPort["say"]>[2],
    ctl: Ctl
  ): Promise<readonly Outcome[]> {
    const hint = hintOf(conversation);
    const chatId = conversation.conversationId;
    const splitLinks = hint.transport !== "sms";
    const mentionsLink = bubbles.some((bubble) => hasUrl(bubble.text));
    // Only a reply with more than one thing in it pays for this read.
    const activity =
      bubbles.length > 1 || mentionsLink
        ? await activityOf(conversation)
        : undefined;
    const plan = planMessages(bubbles, {
      splitLinks,
      firstEver: mentionsLink && isFirstEver(conversation, activity),
      linkPreview: options.linkPreview,
    });
    const left = activity ? outboundLeft(activity) : undefined;
    const overBudget =
      left !== undefined &&
      plan.messages.filter((message) => message.kind === "text").length > left;
    const messages = overBudget ? mergeText(plan.messages) : plan.messages;
    const threadable =
      hint.transport === "imessage" && !hint.group
        ? options.replyTo
        : undefined;

    const outcomes = new Map<number, Outcome>();
    for (const held of plan.held) {
      outcomes.set(held.bubble, blockedByPolicy);
    }

    /* oxlint-disable eslint/no-await-in-loop -- Messages arrive in order, at a pace a person could read. */
    for (const [index, message] of messages.entries()) {
      if (index > 0) {
        const gap =
          message.kind === "text"
            ? gapBeforeBubbleMs(message.value)
            : gapBeforeLinkMs;
        if (message.kind === "text") presence.typeBetween(conversation);
        await pause(gap, ctl.signal);
        if (ctl.signal.aborted) break;
      }
      const sent = await sendMessage(
        conversation,
        {
          parts: [
            message.kind === "link"
              ? { type: "link", value: message.value }
              : textPart(message.value),
          ],
          // A thread hangs off the first message. The rest follow it.
          replyTo: index === 0 ? threadable?.messageId : undefined,
          key: wireKey(chatId, options.idempotencyKey, message.part),
          // One celebration, on the last words, on iMessage only (BD8).
          effect:
            options.effect === "celebrate" &&
            hint.transport === "imessage" &&
            message.kind === "text" &&
            index === messages.length - 1
              ? "celebrate"
              : undefined,
        },
        ctl
      ).catch((cause: unknown) => {
        // What landed before this message stays landed, and goes back with the failure (RW1,
        // LAH7): each bubble in order that has its outcome, one partly said included.
        if (!(cause instanceof ChannelSendError)) throw cause;
        const before: Outcome[] = [];
        for (const [bubble] of bubbles.entries()) {
          const outcome = outcomes.get(bubble);
          if (outcome === undefined) break;
          before.push(outcome);
        }
        throw afterLanded(cause, before);
      });
      if (sent.mode === "blocked") {
        // Nothing after this would land either, so nothing else is tried.
        for (const [bubble] of bubbles.entries()) {
          if (!outcomes.has(bubble)) outcomes.set(bubble, sent);
        }
        break;
      }
      const carried = message.carries ?? [];
      const outcome = landed(sent, hint, {
        threadLost: index === 0 && options.replyTo !== undefined && !threadable,
        merged: carried.length > 0,
      });
      if (!outcomes.has(message.bubble)) outcomes.set(message.bubble, outcome);
      for (const bubble of carried) outcomes.set(bubble, outcome);
    }
    /* oxlint-enable eslint/no-await-in-loop */

    const said = bubbles.map(
      (bubble, index) =>
        outcomes.get(index) ??
        skipped(
          bubble.text.trim() === ""
            ? "nothing to say"
            : "cancelled before it was sent"
        )
    );
    const last = said.at(-1);
    if (
      options.buttons === undefined ||
      options.buttons.length === 0 ||
      (last?.mode !== "native" && last?.mode !== "degraded")
    ) {
      return said;
    }
    await sendButtonsAfter(
      conversation,
      options.buttons,
      options.idempotencyKey,
      ctl
    );
    return [
      ...said.slice(0, -1),
      {
        mode: "degraded",
        as: "buttons as messages",
        id: last.id,
        reason: "no buttons on this channel",
      },
    ];
  }

  /**
   * Buttons, where a message carries none (LM1): each address goes as a link message of its own, so
   * the phone draws its preview, and each value to copy as words of its own, which a long press
   * copies. A callback has no form here: the words it was under have to stand alone.
   */
  async function sendButtonsAfter(
    conversation: ConversationRef,
    rows: ButtonRows,
    key: string,
    ctl: Ctl
  ) {
    const chatId = conversation.conversationId;
    const buttons = rows.flat().filter(buttonIsValid);
    /* oxlint-disable eslint/no-await-in-loop -- These follow the words, in order. */
    for (const [index, button] of buttons.entries()) {
      if (button.kind === "callback") continue;
      if (
        (button.kind === "url" || button.kind === "app") &&
        !button.value.startsWith("https://")
      ) {
        continue;
      }
      await pause(gapBeforeLinkMs, ctl.signal);
      const sent = await sendMessage(
        conversation,
        {
          // Only an address of ours keeps its card: a page's would be fetched by Apple with
          // nobody clicking (WV5, finding 1), so it goes as words a tap still opens.
          parts: [
            button.kind !== "copy" && button.ownLink === true
              ? { type: "link", value: button.value }
              : textPart(button.value),
          ],
          key: wireKey(chatId, key, `button.${String(index)}`),
        },
        ctl
      );
      if (sent.mode === "blocked") break;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  /** The upload path: no public URL, so nothing has to host a person's file for Linq. */
  async function upload(file: OutFile, contentType: ContentType, ctl: Ctl) {
    const created = await client().attachments.create(
      {
        content_type: contentType,
        filename: safeFileName(file.name),
        size_bytes: file.bytes.byteLength,
      },
      requestOptions(ctl.signal)
    );
    if (!created.upload_url.startsWith("https://")) {
      throw new PortError(
        "linq.upload_refused",
        "Linq offered an upload that is not over HTTPS."
      );
    }
    const stored = await deps.fetch(created.upload_url, {
      method: created.http_method,
      headers: created.required_headers,
      // A redirect would send a person's file to a host nobody chose.
      redirect: "error",
      body: new Blob([new Uint8Array(file.bytes)]),
      signal: ctl.signal,
    });
    if (!stored.ok) {
      throw new PortError(
        "linq.upload_failed",
        `The upload answered ${String(stored.status)}.`,
        { retryable: stored.status >= 500 }
      );
    }
    return created.attachment_id;
  }

  /**
   * Whether a message's first file can go here at all. Linq's guidance is no links or
   * media in a first message, and a large file with a page to read it on goes as a link.
   */
  async function fileGate(
    conversation: ConversationRef,
    file: OutFile
  ): Promise<
    | { readonly go: true; readonly contentType: ContentType }
    | { readonly go: false; readonly outcome: Outcome | "fallback" }
  > {
    const hint = hintOf(conversation);
    if (hint.group) return { go: false, outcome: groupsTakeNoIntents };
    if (isFirstEver(conversation, await activityOf(conversation))) {
      return { go: false, outcome: blockedByPolicy };
    }
    const contentType = uploadTypeOf(file.mediaType);
    const onlyMms =
      hint.transport === "sms" &&
      !file.mediaType.startsWith("image/") &&
      !file.mediaType.startsWith("video/");
    if (
      !contentType ||
      onlyMms ||
      file.bytes.byteLength > maxUploadBytes ||
      file.bytes.byteLength === 0
    ) {
      return { go: false, outcome: "fallback" };
    }
    return { go: true, contentType };
  }

  /** The same file somewhere it can be read, or an honest no. */
  async function sendFallback(
    conversation: ConversationRef,
    options: Parameters<ChannelPort["sendFile"]>[2],
    ctl: Ctl
  ): Promise<Outcome> {
    if (!options.fallbackUrl) {
      return skipped("this file cannot be sent on this conversation");
    }
    const [outcome] = await say(
      conversation,
      [
        {
          text: [options.caption, options.fallbackUrl]
            .filter(Boolean)
            .join(" "),
        },
      ],
      // Only the file's own address keeps its card; a caption's stay in its words (SG3, BX3).
      {
        idempotencyKey: options.idempotencyKey,
        linkPreview: options.fallbackUrl,
      },
      ctl
    );
    if (!outcome || outcome.mode === "skipped" || outcome.mode === "blocked") {
      return outcome ?? skipped("nothing was sent");
    }
    return {
      mode: "degraded",
      as: "link",
      id: outcome.id,
      reason: "this file cannot go as an attachment here",
    };
  }

  /**
   * Each address that goes after a picture as its own message: what the caption held, then the
   * links the caller named (CD5), each once. Only an address allowed a preview goes as a card:
   * a caption's where `linkPreview` names it, a link's where code minted it as ours (`ownLink`).
   * Any other, a page's or a vendor's, goes as words, since Apple fetches a card with nobody
   * clicking (WV5, finding 1, decision A2V1).
   */
  function linksAfter(
    caption: readonly {
      readonly kind: "text" | "link" | "address";
      readonly value: string;
    }[],
    links: readonly FileLink[] | undefined,
    linkPreview: string | undefined
  ) {
    const found = new Map<string, boolean>();
    for (const segment of caption) {
      if (segment.kind === "link") found.set(segment.value, true);
    }
    // An address the caption's words already hold is not sent again, card or not.
    const words = caption
      .filter((segment) => segment.kind !== "link")
      .map((segment) => segment.value)
      .join(" ");
    for (const link of links ?? []) {
      if (!/^https?:\/\//iu.test(link.url) || link.url.length > maxLinkChars) {
        continue;
      }
      if (!found.has(link.url) && words.includes(link.url)) continue;
      const card =
        link.ownLink === true ||
        link.url === linkPreview ||
        found.get(link.url) === true;
      found.set(link.url, card);
    }
    return [...found].map(([value, card]) => ({ value, card }));
  }

  async function sendLinksAfter(
    conversation: ConversationRef,
    addresses: readonly { readonly value: string; readonly card: boolean }[],
    key: string,
    part: string,
    ctl: Ctl
  ) {
    const chatId = conversation.conversationId;
    /* oxlint-disable eslint/no-await-in-loop -- These follow the picture, in order. */
    for (const [index, address] of addresses.entries()) {
      await pause(gapBeforeLinkMs, ctl.signal);
      await sendMessage(
        conversation,
        {
          parts: [
            address.card
              ? { type: "link", value: address.value }
              : textPart(address.value),
          ],
          key: wireKey(chatId, key, `${part}.link.${String(index)}`),
        },
        ctl
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  /** One file, with its words and then each of its links as a message of its own. */
  async function sendOneFile(
    conversation: ConversationRef,
    file: OutFile,
    options: Parameters<ChannelPort["sendFile"]>[2],
    ctl: Ctl
  ): Promise<Outcome> {
    const gate = await fileGate(conversation, file);
    if (!gate.go) {
      return gate.outcome === "fallback"
        ? sendFallback(conversation, options, ctl)
        : gate.outcome;
    }
    const chatId = conversation.conversationId;
    const caption = options.caption
      ? segmentsOf(options.caption, (url) => url === options.linkPreview)
      : [];
    const words = caption
      .filter((segment) => segment.kind === "text")
      .map((segment) => segment.value)
      .join(" ");
    let attachmentId: string;
    try {
      attachmentId = await upload(file, gate.contentType, ctl);
    } catch (cause) {
      const blocked = blockedOutcome(cause, deps.now());
      if (blocked) return blocked;
      throw asPortError(cause);
    }
    const sent = await sendMessage(
      conversation,
      {
        parts: [
          ...(words ? [textPart(words)] : []),
          { type: "media", attachment_id: attachmentId },
        ],
        key: wireKey(chatId, options.idempotencyKey, "file"),
      },
      ctl
    );
    if (sent.mode === "blocked") return sent;
    await sendLinksAfter(
      conversation,
      linksAfter(caption, options.links, options.linkPreview),
      options.idempotencyKey,
      "file",
      ctl
    );
    if (options.buttons !== undefined && options.buttons.length > 0) {
      await sendButtonsAfter(
        conversation,
        options.buttons,
        `${options.idempotencyKey}:file`,
        ctl
      );
    }
    const outcome = landed(sent, hintOf(conversation), {
      threadLost: false,
      merged: false,
    });
    // Linq has no sticker and no round video: the picture or clip went as itself (MCH1).
    const nearest =
      options.as === "sticker"
        ? "picture"
        : options.as === "video_note"
          ? "video"
          : undefined;
    return nearest !== undefined && outcome.mode === "native"
      ? {
          mode: "degraded",
          as: nearest,
          id: outcome.id,
          reason: `this chat has no ${options.as === "sticker" ? "stickers" : "round videos"}`,
        }
      : outcome;
  }

  async function readBody(response: Response) {
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > maxFetchBytes || !response.body) {
      await response.body?.cancel();
      return declared > maxFetchBytes ? undefined : new Uint8Array();
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body.getReader();
    /* oxlint-disable eslint/no-await-in-loop -- A stream can only be read one chunk at a time. */
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxFetchBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  /** Undefined when the file is not there to read. Anything else that goes wrong throws. */
  async function download(url: string, ctl: Ctl) {
    // A signed webhook is the only source of this, and it is still checked: every URL
    // we fetch is, and this one is a place to send a request on someone's word.
    if (!isAttachmentUrl(url)) return undefined;
    let response: Response;
    try {
      response = await deps.fetch(url, {
        method: "GET",
        redirect: "error",
        signal: ctl.signal,
      });
    } catch (cause) {
      throw new PortError(
        "linq.attachment_unreachable",
        "The attachment could not be read.",
        { retryable: true, cause }
      );
    }
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new PortError(
        "linq.attachment_failed",
        `The attachment answered ${String(response.status)}.`,
        { retryable: response.status >= 500 }
      );
    }
    return readBody(response);
  }

  async function fetchAttachment(
    _conversation: ConversationRef,
    attachment: Parameters<NonNullable<ChannelPort["fetchAttachment"]>>[1],
    ctl: Ctl
  ): Promise<FetchedAttachment | undefined> {
    let reference;
    try {
      reference = attachmentReferenceSchema.parse(
        JSON.parse(
          Buffer.from(attachment.reference, "base64url").toString("utf8")
        )
      );
    } catch {
      return undefined;
    }
    if ((attachment.bytes ?? 0) > maxFetchBytes) return undefined;
    let bytes = await download(reference.url, ctl);
    // An ephemeral link lasts minutes and the API signs a new one. A zero-retention file
    // is deleted by its one read, so there is nothing a second link could reach.
    if (bytes === undefined && attachment.readOnce !== true) {
      try {
        const fresh = await client().attachments.retrieve(
          reference.id,
          requestOptions(ctl.signal)
        );
        if (fresh.download_url) bytes = await download(fresh.download_url, ctl);
      } catch (cause) {
        if (statusOf(cause) !== 404) throw asPortError(cause);
      }
    }
    if (bytes === undefined) return undefined;
    return {
      bytes,
      mediaType: attachment.mediaType,
      name: attachment.name,
    };
  }

  async function correctionBubble(
    message: MessageRef,
    text: string,
    reason: string,
    ctl: Ctl
  ): Promise<Outcome> {
    const conversation = message.conversation;
    const hint = hintOf(conversation);
    const sent = await sendMessage(
      conversation,
      {
        parts: [textPart(text)],
        replyTo: hint.transport === "imessage" ? message.messageId : undefined,
        key: wireKey(
          conversation.conversationId,
          `correction:${message.messageId}`,
          createHash("sha256").update(text).digest("hex")
        ),
      },
      ctl
    );
    if (sent.mode === "blocked") return sent;
    return { mode: "degraded", as: "correction bubble", id: sent.id, reason };
  }

  /** Past Linq's own window a patch can only fail, and a failure costs a person time. */
  async function canStillEdit(messageId: string, ctl: Ctl) {
    try {
      const message = await client().messages.retrieve(
        messageId,
        requestOptions(ctl.signal)
      );
      const sentAt = Date.parse(message.sent_at ?? message.created_at);
      return deps.now() - sentAt < editWindowMs;
    } catch (cause) {
      if (statusOf(cause) === 404) return false;
      throw cause;
    }
  }

  async function react(
    on: MessageRef,
    tapback: { readonly type: Tapback } | { readonly custom: string },
    op: "add" | "remove",
    ctl: Ctl
  ): Promise<Outcome> {
    try {
      await withAttempts(ctl, deps.now, () =>
        client().messages.addReaction(
          on.messageId,
          "custom" in tapback
            ? { operation: op, type: "custom", custom_emoji: tapback.custom }
            : { operation: op, type: tapback.type },
          requestOptions(ctl.signal)
        )
      );
      return { mode: "native" };
    } catch (cause) {
      const blocked = blockedOutcome(cause, deps.now());
      if (blocked) return blocked;
      throw asPortError(cause);
    }
  }

  return {
    // The handle a message came from is all the proof a thread here can hold.
    entry: {
      consentFirst: false,
      numberProof: "sender",
      lanes: false,
      tapbacksAsText: true,
    },
    capabilities: (conversation) =>
      Promise.resolve(capabilitiesFor(hintOf(conversation))),

    // The line a person texts to reach us, as an `sms:` address, for the sign-up page's button
    // (decision FI1). The deployment's own number, never a vendor call: an anonymous page load
    // reaches no vendor (critic A2).
    reachLink() {
      const line = deps.env.LINQ_PHONE_NUMBER?.trim();
      return Promise.resolve(
        line !== undefined && /^\+[1-9]\d{6,14}$/u.test(line)
          ? `sms:${line}`
          : undefined
      );
    },

    // Walking to a point in Apple Maps, the iPhone's own (LOC4). Nothing is sent: it is a link.
    placeLink(_conversation, point) {
      const destination = `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
      return Promise.resolve(
        `https://maps.apple.com/?daddr=${destination}&dirflg=w`
      );
    },

    async policy(conversation, ctl) {
      const hint = hintOf(conversation);
      const [chat, numbers, activity] = await Promise.all([
        client()
          .chats.retrieve(
            conversation.conversationId,
            requestOptions(ctl.signal)
          )
          .catch((cause: unknown) => {
            throw asPortError(cause);
          }),
        hint.line
          ? client()
              .phoneNumbers.list(requestOptions(ctl.signal))
              .catch(() => undefined)
          : undefined,
        activityOf(conversation),
      ]);
      const reputation = numbers?.phone_numbers.find(
        (number) => number.phone_number === hint.line
      )?.reputation.status;
      const flagged = hint.line !== undefined && flaggedLines.has(hint.line);
      const lineHealth = flagged
        ? ("flagged" as const)
        : reputation === "CRITICAL"
          ? ("critical" as const)
          : reputation === "AT_RISK"
            ? ("at_risk" as const)
            : reputation === "HEALTHY"
              ? ("healthy" as const)
              : undefined;
      const status = chat.health_status.status;
      return {
        canSendFreeform:
          status !== "OPTED_OUT" &&
          status !== "CRITICAL" &&
          !flagged &&
          lineHealth !== "critical",
        canInitiate: "no" as const,
        budget: {
          minGapMs,
          consecutiveOutboundLeft: activity
            ? outboundLeft(activity)
            : undefined,
        },
        lineHealth,
      };
    },

    dataPath: () =>
      Promise.resolve({
        relay: ["Linq", "Apple"],
        relayRetention:
          "Not stated on the default plan. With zero retention on, content is not written to Linq's database, and its delivery queues hold it for up to 4 hours, or up to 7 days after a failure on Linq's side.",
      }),

    async acknowledge(conversation, on, tone, ctl) {
      const hint = hintOf(conversation);
      if (hint.group) return groupsTakeNoIntents;
      if (hint.transport === "sms") {
        return skipped("SMS has no tapbacks, and a text saying ok is worse");
      }
      const type = tone ? tapbackByTone.get(tone) : undefined;
      if (type) return react(on, { type }, "add", ctl);
      const work = tone ? workEmojiByTone.get(tone) : undefined;
      if (work) {
        return capabilitiesFor(hint).reaction.arbitraryEmoji
          ? react(on, { custom: work }, "add", ctl)
          : skipped("this transport has only the six tapbacks");
      }
      const custom = tone ? customByTone.get(tone) : undefined;
      if (!custom) return skipped("no reaction for this tone");
      if (capabilitiesFor(hint).reaction.arbitraryEmoji) {
        return react(on, { custom: custom.emoji }, "add", ctl);
      }
      const nearest = await react(on, { type: custom.nearest }, "add", ctl);
      return nearest.mode === "native"
        ? {
            mode: "degraded",
            as: custom.nearest,
            reason: "this transport has only the six tapbacks",
          }
        : nearest;
    },

    markSeen: (conversation, on, ctl) =>
      presence.markSeen(conversation, on.messageId, ctl),

    // Whatever the work is, typing is the only signal this provider has for it.
    showWorking: (conversation, _kind, ctl) => presence.show(conversation, ctl),

    stopWorking: (conversation, ctl) => presence.stop(conversation, ctl.signal),

    say,

    async react(conversation, on, emoji, op, ctl) {
      const hint = hintOf(conversation);
      if (hint.group) return groupsTakeNoIntents;
      if (hint.transport === "sms") return skipped("SMS has no tapbacks");
      const type = tapbackByEmoji.get(emoji);
      if (type) return react(on, { type }, op, ctl);
      // A custom tapback is an iMessage thing, and it is one emoji or nothing.
      const graphemes = [...new Intl.Segmenter().segment(emoji)];
      if (
        hint.transport !== "imessage" ||
        graphemes.length !== 1 ||
        !/\p{Extended_Pictographic}/u.test(emoji)
      ) {
        return skipped("this reaction cannot be shown here");
      }
      return react(on, { custom: emoji }, op, ctl);
    },

    sendFile: (conversation, file, options, ctl) =>
      sendOneFile(conversation, file, options, ctl),

    async sendAlbum(conversation, files, options, ctl) {
      const [first] = files;
      if (first === undefined) return skipped("nothing to send");
      const gates = await Promise.all(
        files.map((file) => fileGate(conversation, file))
      );
      const refused = gates.find((gate) => !gate.go);
      const types = gates.flatMap((gate) =>
        gate.go ? [gate.contentType] : []
      );
      // SMS carries one picture a message, and anything that cannot go here goes as it can.
      if (
        files.length === 1 ||
        refused !== undefined ||
        hintOf(conversation).transport === "sms"
      ) {
        if (refused !== undefined && refused.outcome !== "fallback") {
          return refused.outcome;
        }
        let landedFirst: Outcome | undefined;
        /* oxlint-disable eslint/no-await-in-loop -- In order, one at a time. */
        for (const [index, file] of files.entries()) {
          const one = await sendOneFile(
            conversation,
            file,
            {
              idempotencyKey: `${options.idempotencyKey}.${String(index)}`,
              caption: index === 0 ? options.caption : undefined,
              links: index === files.length - 1 ? options.links : undefined,
            },
            ctl
          );
          if (one.mode === "blocked") return landedFirst ?? one;
          landedFirst ??= one;
        }
        /* oxlint-enable eslint/no-await-in-loop */
        return landedFirst ?? skipped("nothing was sent");
      }
      const chatId = conversation.conversationId;
      const caption = options.caption
        ? segmentsOf(options.caption, (url) => url === options.linkPreview)
        : [];
      const words = caption
        .filter((segment) => segment.kind === "text")
        .map((segment) => segment.value)
        .join(" ");
      const attachments: string[] = [];
      try {
        /* oxlint-disable eslint/no-await-in-loop -- Uploaded in order, so the album keeps it. */
        for (const [index, file] of files.entries()) {
          const contentType = types[index];
          if (contentType === undefined) continue;
          attachments.push(await upload(file, contentType, ctl));
        }
        /* oxlint-enable eslint/no-await-in-loop */
      } catch (cause) {
        const blocked = blockedOutcome(cause, deps.now());
        if (blocked) return blocked;
        throw asPortError(cause);
      }
      // One message: the words, then every picture, which iMessage shows as one stack (CD3).
      const sent = await sendMessage(
        conversation,
        {
          parts: [
            ...(words ? [textPart(words)] : []),
            ...attachments.map((id) => ({
              type: "media" as const,
              attachment_id: id,
            })),
          ],
          key: wireKey(chatId, options.idempotencyKey, "album"),
        },
        ctl
      );
      if (sent.mode === "blocked") return sent;
      await sendLinksAfter(
        conversation,
        linksAfter(caption, options.links, options.linkPreview),
        options.idempotencyKey,
        "album",
        ctl
      );
      return landed(sent, hintOf(conversation), {
        threadLost: false,
        merged: false,
      });
    },

    async sendVoice(conversation, audio, options, ctl) {
      const hint = hintOf(conversation);
      if (hint.group) return groupsTakeNoIntents;
      if (hint.transport === "sms") return skipped("SMS has no audio here");
      const remembered = memoOutcomes.get(options.idempotencyKey);
      if (remembered) return remembered;
      const gate = await fileGate(conversation, audio);
      if (!gate.go) {
        return gate.outcome === "fallback"
          ? skipped("this audio cannot be sent as a voice message")
          : gate.outcome;
      }
      if (!voiceMemoFormats.includes(audio.mediaType)) {
        return skipped("this audio cannot be sent as a voice message");
      }
      const chatId = conversation.conversationId;
      if (hint.transport === "rcs") {
        // Linq's voice memo call falls back to a plain file there anyway, and this way
        // the send carries an idempotency key.
        const attachmentId = await upload(audio, gate.contentType, ctl).catch(
          (cause: unknown) => {
            throw asPortError(cause);
          }
        );
        const sent = await sendMessage(
          conversation,
          {
            parts: [{ type: "media", attachment_id: attachmentId }],
            key: wireKey(chatId, options.idempotencyKey, "voice"),
          },
          ctl
        );
        if (sent.mode === "blocked") return sent;
        return {
          mode: "degraded",
          as: "audio file",
          id: sent.id,
          reason: "only iMessage has voice memo bubbles",
        };
      }
      const wait = pairs.waitMs(chatId, deps.now());
      if (wait !== undefined) {
        return {
          mode: "blocked",
          reason: "rate",
          retryAfter: new Date(deps.now() + wait).toISOString(),
        };
      }
      try {
        const attachmentId = await upload(audio, gate.contentType, ctl);
        // One attempt only. This endpoint documents no idempotency key, so a second
        // attempt could be a second bubble. The header is here in case Linq honours it.
        const response = await client().chats.sendVoicememo(
          chatId,
          { attachment_id: attachmentId },
          {
            ...requestOptions(ctl.signal),
            headers: {
              "Idempotency-Key": wireKey(
                chatId,
                options.idempotencyKey,
                "voice"
              ),
            },
          }
        );
        pairs.record(chatId, deps.now());
        presence.noteOutbound(chatId);
        const outcome: Outcome = { mode: "native", id: response.voice_memo.id };
        memoOutcomes.set(options.idempotencyKey, outcome);
        if (memoOutcomes.size > 1000) {
          const oldest = memoOutcomes.keys().next().value;
          if (oldest !== undefined) memoOutcomes.delete(oldest);
        }
        return outcome;
      } catch (cause) {
        const blocked = blockedOutcome(cause, deps.now());
        if (blocked) return blocked;
        throw asPortError(cause);
      }
    },

    async askChoice(conversation, prompt, options, idempotencyKey, ctl) {
      // A tap that shares a location or a number has no form here (BD7): the prompt says it alone.
      const choices = options.filter(({ requests }) => requests === undefined);
      const text = [
        prompt,
        ...choices.map(
          (option, index) => `${String(index + 1)}. ${option.label}`
        ),
      ].join("\n");
      const sent = await sendMessage(
        conversation,
        {
          parts: [textPart(text)],
          key: wireKey(conversation.conversationId, idempotencyKey, "choice"),
        },
        ctl
      );
      if (sent.mode === "blocked") return sent;
      return {
        mode: "degraded",
        as: "numbered text",
        id: sent.id,
        reason: "no buttons on this channel",
      };
    },

    // WhatsApp's click-to-chat with the words ready (BD9), sent as its own link here, where no
    // message carries buttons. Nothing is sent by us; they press send themselves.
    draftLink(_conversation, draft) {
      const digits = draft.to?.replaceAll(/\D/gu, "") ?? "";
      const number = /^[1-9]\d{6,14}$/u.test(digits) ? digits : undefined;
      if (
        draft.text.trim() === "" ||
        (draft.to !== undefined && number === undefined)
      ) {
        return Promise.resolve(undefined);
      }
      const link = `https://wa.me/${number ?? ""}?text=${encodeURIComponent(draft.text)}`;
      return Promise.resolve(link.length <= maxLinkChars ? link : undefined);
    },

    // The live view's link goes as the link itself, with the words its caller gave (BW12).
    async handoff(conversation, purpose, url, idempotencyKey, ctl, words) {
      if (!url.startsWith("https://") || url.length > maxLinkChars) {
        return blockedByPolicy;
      }
      const [outcome] = await say(
        conversation,
        [{ text: `${(words ?? handoffWording[purpose]).prompt} ${url}` }],
        // The handoff's own address is ours, so it keeps its card (SG3, BX3).
        { idempotencyKey, linkPreview: url },
        ctl
      );
      if (
        !outcome ||
        outcome.mode === "skipped" ||
        outcome.mode === "blocked"
      ) {
        return outcome ?? blockedByPolicy;
      }
      return {
        mode: "degraded",
        as: "link",
        id: outcome.id,
        reason: "no secure handoff on this channel",
      };
    },

    async edit(message, text, ctl, options) {
      // Asked for in place only (a forget's, FGT9): a correction bubble is never sent instead.
      const anew = (reason: string) =>
        options?.inPlaceOnly === true
          ? Promise.resolve(skipped(reason))
          : correctionBubble(message, text, reason, ctl);
      const hint = hintOf(message.conversation);
      if (hint.transport !== "imessage") {
        return anew("only iMessage can edit a message");
      }
      try {
        if (!(await canStillEdit(message.messageId, ctl))) {
          return await anew("past the 15 minutes Linq allows");
        }
        await client().messages.update(
          message.messageId,
          { text },
          requestOptions(ctl.signal)
        );
        return { mode: "native", id: message.messageId };
      } catch (cause) {
        if (cause instanceof PortError) throw cause;
        const status = statusOf(cause);
        // A 4xx here is Linq saying no, most likely the limit of five edits.
        if (status !== undefined && status >= 400 && status < 500) {
          const blocked = blockedOutcome(cause, deps.now());
          if (blocked) return blocked;
          return anew("Linq would not edit it");
        }
        throw asPortError(cause);
      }
    },

    // Linq's delete only removes its own record. The person still sees the message, and
    // saying otherwise would be a lie, so this is never called.
    unsend: () =>
      Promise.resolve(
        skipped(
          "iMessage through Linq has no unsend, and the person still sees it"
        )
      ),

    // Inbound first, always: this line is for people who wrote to us.
    initiate: () => Promise.resolve(blockedByPolicy),
    // Sharing is what prompts someone to save the card, and only an operator can set one up.
    // A line with no card answers 404, and that is nothing a person needs to hear about.
    async shareIdentity(conversation, ctl) {
      try {
        await client().chats.shareContactCard(
          conversation.conversationId,
          requestOptions(ctl.signal)
        );
        return { mode: "native" };
      } catch {
        return { mode: "skipped", reason: "no contact card on this line" };
      }
    },

    // Webhooks are the only source of events.
    onEvent: () => Promise.resolve(),

    receiveWebhook(webhook: InboundWebhook) {
      const receipt = receiveLinqWebhook(webhook, deps);
      if (receipt.outcome === "accepted") {
        for (const event of receipt.events) {
          if (event.type === "line.health") {
            if (event.health === "flagged") flaggedLines.add(event.line);
            else flaggedLines.delete(event.line);
          }
        }
      }
      return Promise.resolve(receipt);
    },

    fetchAttachment,
  };
}
