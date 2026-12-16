/**
 * Telegram behind the channel port, over the Bot API with no SDK. The core asks for
 * intents, and this decides how each one lands and says so honestly.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  buttonIsValid,
  ChannelSendError,
  handoffWording,
} from "@core/ports/channel";
import type { SendFailureClass } from "@core/ports/channel";
import { httpsAppUrl, telegramAppFrameOrigins, verifyInitData } from "./webapp";
import { ChatLanes, sleep } from "@core/ports/pacing";
import { telegramShareLink } from "./share";
import type {
  AlbumOutcome,
  Button,
  ButtonRows,
  ChannelPort,
  ChoiceOption,
  ConversationCapabilities,
  ConversationRef,
  FileLink,
  InboundWebhook,
  MessageRef,
  OutFile,
  Outcome,
  SendFileOptions,
  WebhookReceipt,
  WorkingKind,
} from "@core/ports/channel";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  choiceData,
  maxChoiceIdBytes,
  namesSomeoneInGroup,
  parseUpdate,
  updateIdSchema,
} from "./inbound";
import type { BotSelf } from "./inbound";
import { nearestWorkReaction, reactionFor, reactionForTone } from "./reactions";
import { BotApiError, createBotApi } from "./wire";
import type { BotApiParams } from "./wire";
import { WorkingSignals } from "./working";
import { albumItemOf, fileRoute, photoUploadLimit } from "./routes";
import type { FileRoute } from "./routes";

const secretHeader = "x-telegram-bot-api-secret-token";

/** About one message a second per chat before Telegram answers 429. */
const chatGapMs = 1000;
/** A group is limited to 20 messages a minute. */
const groupGapMs = 3000;
/**
 * Past this a send does not hold a process waiting on a flood limit. It comes back as
 * blocked with the time it can go, and the caller keeps it and sends it then.
 */
const maxRateWaitMs = 10_000;
const maxRateRetries = 3;

const maxTextChars = 4096;
const maxCaptionChars = 1024;
const maxButtons = 20;
/** The least time between two edits of one message (LM6). */
const editGapMs = 3000;
/** A document's thumbnail, as Telegram takes one: a JPEG under 200 kB. */
const thumbnailMaxBytes = 200 * 1024;
/**
 * Telegram's confetti message effect, for a booking confirmed (decision BD8). It is the one effect
 * used, in a private chat only, and a send it is refused on goes again without it.
 */
const celebrationEffect = "5046509860389126442";
/** A draft shows for 30 seconds, so "Thinking…" is asked again before it lapses (BD6). */
const draftRefreshMs = 20_000;
/** Past this a placeholder is not kept up: whatever is taking this long has its own card. */
const draftLimitMs = 120_000;
/** A bot can take back its own message for this long. */
const deleteWindowMs = 48 * 60 * 60 * 1000;
/** How long what `getMe` said is kept when it could not be asked. */
const selfRetryMs = 60_000;
/** A Mini App's start parameter: Telegram's own alphabet, 1 to 512 characters (SXSY4-3). */
const startAppPayload = /^[A-Za-z0-9_-]{1,512}$/u;
/**
 * A message after this long with no Bot API call has its connection opened at the door (decision
 * BOB11): the process holds an idle connection 50 s (decision S1), so past this the turn's first
 * call would open a new one, from India in the founders' case, after the burst window and the
 * model. Just under the 50 s, so a connection about to close is not trusted to last the turn.
 */
const warmAfterIdleMs = 45_000;
/** The warm request's own limit. Nothing waits on it. */
const warmLimitMs = 5000;

/** `close_date` must be 5 seconds to a month ahead (Bot API 10.x). */
const pollCloseMinS = 5;
const pollCloseMaxS = 2_628_000;
/** A poll's description holds this much. */
const pollDescriptionChars = 1024;

const megabyte = 1024 * 1024;
const fileUploadLimit = 50 * megabyte;
const downloadLimit = 20 * megabyte;

/** A retried send within this long does not reach Telegram again. */
const deliveredForMs = 10 * 60 * 1000;
const deliveredKept = 5000;

const sentMessageSchema = z.looseObject({ message_id: z.number() });
/** A poll as Telegram reports one: counts only (GR8). */
const pollSchema = z.looseObject({
  id: z.string().min(1),
  options: z.array(z.looseObject({ voter_count: z.number().int() })),
  total_voter_count: z.number().int(),
  is_closed: z.boolean(),
});
const sentPollSchema = z.looseObject({
  message_id: z.number(),
  poll: pollSchema,
});
/** A line only one person sees comes back as message 0, with an id of its own (GR10). */
const sentPrivatelySchema = z.looseObject({
  message_id: z.number(),
  ephemeral_message_id: z.number().optional(),
});
const sentAlbumSchema = z.array(sentMessageSchema).min(1);
/** An edit answers with the message it changed, or true for one sent inline. */
const editedSchema = z.union([sentMessageSchema, z.literal(true)]);
const acceptedSchema = z.unknown();
/** What a call that only does something answers: `true`. */
const doneSchema = z.literal(true);
const fileSchema = z.looseObject({ file_path: z.string().optional() });

const skipped = (reason: string): Outcome => ({ mode: "skipped", reason });

/** The message a send went as, where it landed with one (FGT8). */
function idsOfOutcome(outcome: Outcome) {
  return "id" in outcome && outcome.id !== undefined && outcome.id !== ""
    ? [outcome.id]
    : [];
}

/** An outcome with every message the send went as (FGT8). */
function withIds(outcome: Outcome, ids: readonly string[]): AlbumOutcome {
  return ids.length === 0 ? outcome : { ...outcome, ids: [...ids] };
}

function isDirect(conversation: ConversationRef) {
  return !conversation.conversationId.startsWith("-");
}

function capabilitiesFor(
  direct: boolean,
  topics = false
): ConversationCapabilities {
  const upload = {
    out: "native",
    in: "native",
    maxBytes: fileUploadLimit,
  } as const;
  return {
    reaction: {
      out: "native",
      in: direct ? "native" : "none",
      arbitraryEmoji: false,
      remove: true,
      maxPerMessage: 1,
    },
    typing: { out: "native", in: "none", ttlMs: 5000, refreshMs: 4000 },
    // A bot has no read receipts in either direction.
    read: { out: "none", in: "none", groups: false },
    threadedReply: "native",
    media: {
      image: { out: "native", in: "native", maxBytes: photoUploadLimit },
      video: upload,
      document: upload,
      audio: upload,
      // A GIF or a silent MP4 plays inline, a 512 px WebP is a sticker, and a square clip of a
      // minute or less is a round video when asked for (MCH1).
      animation: upload,
      sticker: upload,
      videoNote: upload,
    },
    voiceNote: {
      out: "native",
      in: "native",
      formats: ["audio/ogg", "audio/mpeg", "audio/mp4"],
      maxBytesForInline: fileUploadLimit,
      captions: true,
    },
    // An edit is a call against the same flood limit as a send, and one every few seconds a
    // message is what Telegram tolerates without slowing the chat (LM6).
    edit: { support: "native", minGapMs: editGapMs },
    // What is built here, said as it is (decision LM4).
    editMedia: "native",
    pin: direct ? "native" : "none",
    buttons: {
      url: "native",
      // A Mini App button is refused outside a private chat. There it goes as a link button.
      app: direct ? "native" : "emulated",
      copy: "native",
      callback: "native",
      maxPerMessage: maxButtons,
    },
    thumbnail: "native",
    unsend: { support: "native", windowMs: deleteWindowMs },
    // "Thinking…" with a stop, a draft in a private chat only (Bot API 9.3, decision BD6).
    draftStream: direct ? "native" : "none",
    choices: { support: "native", maxOptions: maxButtons },
    // A message effect, in a private chat only (BD8).
    effect: direct ? "native" : "none",
    contactCard: "none",
    // A shared location is read, and a live one is read once with its moves kept apart (LM8). A
    // button asks for one in a private chat (BD7).
    location: {
      share: "native",
      request: direct ? "native" : "none",
      live: "native",
    },
    // Direct messages only at launch: a group gets one note, then silence. Where a market has
    // groups on, a native poll goes to a group (GR8), and a line only one person there sees
    // answers a tap of theirs (GR10).
    group: {
      member: false,
      polls: direct ? "none" : "native",
      privateLine: direct ? "none" : "native",
    },
    delivery: { sent: true, delivered: false, read: false, played: false },
    // The live view opens inside Telegram as a Mini App (BW12), with a link where it cannot.
    secureHandoff: direct ? "miniapp" : "link",
    transport: "telegram",
    // Topics in a private chat, where the bot has them on in BotFather (`has_topics_enabled`, BD5).
    threads: direct && topics ? "native" : "none",
  };
}

/** Where a send goes: its topic, when it is in one (BD5). */
function threadOf(conversation: ConversationRef): BotApiParams {
  const id = Number(conversation.threadId);
  return conversation.threadId !== undefined && Number.isSafeInteger(id)
    ? { message_thread_id: id }
    : {};
}

/** A click-to-chat number, digits only, with its country code. */
function waDigits(e164: string | undefined) {
  const digits = e164?.replaceAll(/\D/gu, "") ?? "";
  return /^[1-9]\d{6,14}$/u.test(digits) ? digits : undefined;
}

const workingActions: Readonly<Record<WorkingKind, string>> = {
  typing: "typing",
  voice: "record_voice",
  upload: "upload_document",
  // The header still says typing while the draft says "Thinking…" (BD6).
  thinking: "typing",
};

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function secretsMatch(expected: string, given: string) {
  return timingSafeEqual(digest(expected), digest(given));
}

/** On a line break or a space where one is near, and never through a surrogate pair. */
function splitText(text: string) {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > maxTextChars) {
    const window = rest.slice(0, maxTextChars);
    const breakAt = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const lastUnit = window.codePointAt(maxTextChars - 1) ?? 0;
    const hard =
      lastUnit >= 0xd8_00 && lastUnit <= 0xdb_ff
        ? maxTextChars - 1
        : maxTextChars;
    const cut = breakAt > maxTextChars / 2 ? breakAt : hard;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest !== "") pieces.push(rest);
  return pieces;
}

function httpUrl(value: string) {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function fitsInButton(option: ChoiceOption) {
  return new TextEncoder().encode(option.id).byteLength <= maxChoiceIdBytes;
}

/** Telegram takes up to 10 pictures in one album. */
const maxAlbum = 10;
/** A link button's words, kept to what fits a phone's width. */
const maxButtonChars = 64;
const maxLinkButtons = 10;
const maxButtonUrlChars = 2048;

/** The links that can be buttons: http or https, and short enough for Telegram to take. */
function linkButtons(links: readonly FileLink[] | undefined) {
  return (links ?? [])
    .filter(
      (link) =>
        httpUrl(link.url) &&
        link.url.length <= maxButtonUrlChars &&
        link.label.trim() !== ""
    )
    .slice(0, maxLinkButtons);
}

/** A link's words on its button, kept to what fits a phone's width. */
function buttonWords(link: FileLink) {
  return Array.from(
    new Intl.Segmenter().segment(link.label.trim()),
    ({ segment }) => segment
  )
    .slice(0, maxButtonChars)
    .join("");
}

/** One button a row, each opening its page outside the chat (decision CD5). */
function linkKeyboard(links: readonly FileLink[]) {
  return links.length === 0
    ? undefined
    : {
        inline_keyboard: links.map((link) => [
          { text: buttonWords(link), url: link.url },
        ]),
      };
}

/**
 * A link Telegram will not take on a button, as a message of its own: its words, then its one
 * address, never beside another (decision CD8).
 */
function linkMessage(link: FileLink) {
  return `${buttonWords(link)}\n${link.url}`;
}

/**
 * The preview a refused link's message may show: only one of ours that code minted. A store's or
 * a vendor's page stays quiet, since Telegram's servers fetch a preview with nobody clicking (WV5,
 * finding 1, decision A2V1).
 */
function previewOf(link: FileLink) {
  return link.ownLink === true ? link.url : undefined;
}

type TelegramButton =
  | { readonly text: string; readonly url: string }
  | { readonly text: string; readonly web_app: { readonly url: string } }
  | { readonly text: string; readonly copy_text: { readonly text: string } }
  | { readonly text: string; readonly callback_data: string };

/**
 * One general button as Telegram draws it (LM1), or nothing for one no channel could carry. A Mini
 * App button goes only in a private chat, and elsewhere as a link to the same page.
 */
function telegramButton(
  button: Button,
  direct: boolean
): TelegramButton | undefined {
  if (!buttonIsValid(button)) return undefined;
  const text = buttonWords({ label: button.label, url: "" });
  switch (button.kind) {
    case "url":
      return { text, url: button.value };
    case "app":
      return direct
        ? { text, web_app: { url: button.value } }
        : { text, url: button.value };
    case "copy":
      return { text, copy_text: { text: button.value } };
    case "callback":
      return { text, callback_data: choiceData(button.value) };
    default:
      return undefined;
  }
}

/** Telegram draws at most 8 buttons a row. */
const maxRowButtons = 8;

/**
 * No buttons, said outright: an edit that leaves `reply_markup` out has kept a picture's buttons on
 * a phone, so a settled screen still showed [Stop] (wave 6's leftover 7). An empty keyboard is none.
 */
function noKeyboard() {
  return { inline_keyboard: [] };
}

/**
 * Links first, one a row (CD5), then the rows asked for, as one inline keyboard. Nothing when there
 * is no button to draw.
 */
function inlineKeyboard(
  links: readonly FileLink[],
  rows: ButtonRows | undefined,
  direct: boolean
) {
  const drawn: TelegramButton[][] = [
    ...links.map((link) => [{ text: buttonWords(link), url: link.url }]),
    ...(rows ?? [])
      .map((row) =>
        row
          .flatMap((button) => telegramButton(button, direct) ?? [])
          .slice(0, maxRowButtons)
      )
      .filter((row) => row.length > 0),
  ];
  let count = 0;
  const kept = drawn.flatMap((row) => {
    const room = maxButtons - count;
    if (room <= 0) return [];
    const slice = row.slice(0, room);
    count += slice.length;
    return [slice];
  });
  return kept.length === 0 ? undefined : { inline_keyboard: kept };
}

/** Only what never holds an address: what is left when Telegram refuses a button's address. */
function withoutAddresses(rows: ButtonRows | undefined): ButtonRows {
  return (rows ?? [])
    .map((row) =>
      row.filter(({ kind }) => kind === "callback" || kind === "copy")
    )
    .filter((row) => row.length > 0);
}

/** The addresses a refused keyboard held, each to follow as a message of its own (CD8). */
function addressesOf(
  links: readonly FileLink[],
  rows: ButtonRows | undefined
): readonly FileLink[] {
  return [
    ...links,
    ...(rows ?? [])
      .flat()
      .filter(
        (button) =>
          (button.kind === "url" || button.kind === "app") &&
          buttonIsValid(button)
      )
      .map((button) => ({ label: button.label, url: button.value })),
  ];
}

/** A row's buttons to try again with: every Mini App button as a link to the same page. */
function appsAsLinks(rows: ButtonRows | undefined): ButtonRows | undefined {
  return rows?.map((row) =>
    row.map((button) =>
      button.kind === "app" ? { ...button, kind: "url" as const } : button
    )
  );
}

function hasKind(rows: ButtonRows | undefined, kind: Button["kind"]) {
  return (rows ?? []).some((row) => row.some((button) => button.kind === kind));
}

/** Pictures Telegram shows in an album: a photo it would take on its own. */
function albumPhoto(file: OutFile) {
  return albumItemOf(file) === "photo";
}

/** Whole seconds, at least one, or nothing where the length is unknown or not a length. */
function voiceDuration(seconds: number | undefined) {
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0
    ? Math.max(1, Math.round(seconds))
    : undefined;
}

function voiceRoute(audio: OutFile) {
  return /^audio\/(?:ogg|opus|mpeg|mp4|m4a|x-m4a)\b/u.test(
    audio.mediaType.toLowerCase()
  )
    ? ({ method: "sendVoice", field: "voice" } as const)
    : ({
        method: "sendDocument",
        field: "document",
        degraded: "not OGG/Opus, MP3 or M4A, so it cannot play as a voice note",
      } as const);
}

function blockedByRate(retryAt: number): Outcome {
  return {
    mode: "blocked",
    reason: "rate",
    retryAfter: new Date(retryAt).toISOString(),
  };
}

/** A Bot API failure as the port's closed class (RW1). */
function failureClassOf(kind: BotApiError["kind"]): SendFailureClass {
  switch (kind) {
    case "server":
    case "malformed":
      return "server";
    case "unreachable":
    case "aborted":
      return "unreachable";
    case "rate_limited":
      return "rate";
    case "forbidden":
      return "forbidden";
    case "bad_request":
      return "bad_request";
    case "too_large":
      return "too_large";
    default:
      return "other";
  }
}

/**
 * A bubble's send that threw, with what landed before it (RW1). Telegram takes no key of ours, so a
 * failure is resendable only where it provably never went: T6 still holds, and nothing that may have
 * landed is ever sent again from here.
 */
function brokeOff(cause: unknown, landed: readonly Outcome[]) {
  if (cause instanceof BotApiError) {
    return new ChannelSendError(cause.code, cause.message, {
      failure: failureClassOf(cause.kind),
      landing: cause.landing,
      resendable: cause.landing === "not_sent",
      retryable: cause.retryable,
      landed,
    });
  }
  // Every failure on the wire is a `BotApiError` (`wire.ts` reads each one's landing), so anything
  // else broke on our side before the request went: a local file, a lane, a stop (LAH7).
  return new ChannelSendError(
    "telegram.send_failed",
    "A Telegram send failed before it went.",
    {
      failure: "other",
      landing: "not_sent",
      resendable: true,
      retryable: false,
      landed,
    }
  );
}

/** What a send under a key came to, kept for a while, so the same key never goes twice. */
class Delivered<T = Outcome> {
  readonly #outcomes = new Map<
    string,
    { readonly outcome: T; readonly at: number }
  >();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  get(key: string) {
    const entry = this.#outcomes.get(key);
    if (!entry) return undefined;
    if (this.#now() - entry.at > deliveredForMs) {
      this.#outcomes.delete(key);
      return undefined;
    }
    return entry.outcome;
  }

  remember(key: string, outcome: T) {
    if (this.#outcomes.size >= deliveredKept) {
      const oldest = this.#outcomes.keys().next().value;
      if (oldest !== undefined) this.#outcomes.delete(oldest);
    }
    this.#outcomes.set(key, { outcome, at: this.#now() });
  }
}

export function createTelegramPort(deps: AdapterDeps): ChannelPort {
  /** When this port last asked the Bot API anything, which is what keeps its connection open. */
  let lastCallAt = deps.now();
  const api = createBotApi({
    token: deps.env.TELEGRAM_BOT_TOKEN,
    fetch: (input, init) => {
      lastCallAt = deps.now();
      return deps.fetch(input, init);
    },
  });
  /**
   * After a gap, open the connection the turn will send on while it is still waiting out its burst
   * window (decision BOB11). The request is `getMe`, the bot's own profile: it names no chat and no
   * person, carries nothing anyone said, and puts nothing on any phone. Its answer is not read, so
   * what the port knows about itself (its name, its topics) does not change. Nothing waits on it,
   * and a failure is nobody's.
   */
  function warmAfterGap() {
    if (deps.now() - lastCallAt < warmAfterIdleMs) return;
    // A burst's second message, a moment behind, finds this one already on its way.
    lastCallAt = deps.now();
    void api
      .call("getMe", {}, z.unknown(), AbortSignal.timeout(warmLimitMs))
      .catch(() => undefined);
  }
  const lanes = new ChatLanes(deps.now, chatGapMs);
  /** A poll sent under a key, so a retried call does not put the same vote to a group twice. */
  const sentPolls = new Map<
    string,
    { readonly outcome: Outcome; readonly pollId: string }
  >();
  /** Asked for once, because a bot's username does not change under a running process. */
  let ownUsername: string | undefined;
  /**
   * Whether the bot has topics on in private chats, as `getMe` said and when (BD5). On stays on;
   * off is asked again after a minute, since BotFather can turn it on under a running process.
   */
  let topicsSaid: { readonly on: boolean; readonly at: number } | undefined;
  /**
   * Whether the bot has a Main Mini App, as `getMe` said and when (Bot API 8.0's
   * `has_main_web_app`, SXSY4-3). On stays on; off is asked again after a minute, since only
   * BotFather sets it, under a running process.
   */
  let mainAppSaid: { readonly on: boolean; readonly at: number } | undefined;
  /** The bot's own id is the token's first part, so a group's reply to it needs no call. */
  const ownId = botIdOf(deps.env.TELEGRAM_BOT_TOKEN);
  async function askMe(signal: AbortSignal) {
    const me = await api.call(
      "getMe",
      {},
      z.looseObject({
        username: z.string().optional(),
        has_topics_enabled: z.boolean().optional(),
        has_main_web_app: z.boolean().optional(),
      }),
      signal
    );
    ownUsername = me.username;
    topicsSaid = { on: me.has_topics_enabled === true, at: deps.now() };
    mainAppSaid = { on: me.has_main_web_app === true, at: deps.now() };
    return me;
  }
  /** The bot's Main Mini App, which only BotFather sets. A failed ask says no for a minute. */
  async function mainAppOn(signal: AbortSignal) {
    if (
      mainAppSaid !== undefined &&
      (mainAppSaid.on || deps.now() - mainAppSaid.at < selfRetryMs)
    ) {
      return mainAppSaid.on;
    }
    try {
      return (await askMe(signal)).has_main_web_app === true;
    } catch {
      mainAppSaid = { on: false, at: deps.now() };
      return false;
    }
  }
  async function username(signal: AbortSignal) {
    if (ownUsername !== undefined) return ownUsername;
    await askMe(signal);
    return ownUsername;
  }
  /** Topics in a private chat, which only BotFather turns on. A failed ask says no for a minute. */
  async function topicsOn() {
    if (
      topicsSaid !== undefined &&
      (topicsSaid.on || deps.now() - topicsSaid.at < selfRetryMs)
    ) {
      return topicsSaid.on;
    }
    try {
      return (
        (await askMe(AbortSignal.timeout(3000))).has_topics_enabled === true
      );
    } catch {
      topicsSaid = { on: false, at: deps.now() };
      return false;
    }
  }
  /** The drafts shown as "Thinking…" in each chat, and the next draft's id (BD6). */
  const drafts = new Map<
    string,
    {
      readonly draftId: number;
      readonly timer: ReturnType<typeof setInterval>;
      readonly startedAt: number;
      leases: number;
    }
  >();
  let nextDraftId = (deps.now() % 1_000_000) * 1000 + 1;
  /** Drafts are refused here (an old server, a client that has none), so typing stands in. */
  let draftsRefused = false;
  /** Who the bot is, for a group. A slow or failed `getMe` leaves only replies and links. */
  async function self(): Promise<BotSelf> {
    const named = await username(AbortSignal.timeout(3000)).catch(
      () => undefined
    );
    return { id: ownId, username: named };
  }
  const delivered = new Delivered(deps.now);
  /** Sends as the person that may have reached them and threw, by key (LAH1). */
  const mayHaveLanded = new Delivered<ChannelSendError>(deps.now);
  /** The sends of this port still on their way, by key, so one key never goes twice at once. */
  const sending = new Map<string, Promise<Outcome>>();
  const working = new WorkingSignals({
    now: deps.now,
    isHeld: (chat) => lanes.remainingMs(chat) > chatGapMs,
    activity: async (conversation) =>
      deps.conversationActivity?.(conversation).catch(() => undefined),
    send: async (chat, action, signal) => {
      try {
        await api.call(
          "sendChatAction",
          { chat_id: chat, action },
          acceptedSchema,
          signal
        );
        return true;
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "rate_limited") {
          working.pauseUntil(chat, deps.now() + (cause.retryAfterMs ?? 1000));
          return true;
        }
        return !(
          cause instanceof BotApiError &&
          (cause.kind === "forbidden" || cause.kind === "bad_request")
        );
      }
    },
  });

  function stopDraft(chat: string) {
    const entry = drafts.get(chat);
    if (!entry) return;
    clearInterval(entry.timer);
    drafts.delete(chat);
  }

  /**
   * "Thinking…" with a stop under it (decision BD6): a draft with no words in a private chat, asked
   * again before its 30 seconds lapse, until the work is over, its words have gone, or a limit. Never
   * a model's words: the guards read whole text, and a draft shows before them. A server that has no
   * drafts leaves typing alone to say it, for the rest of this process.
   */
  /** Gives back one hold on a chat's draft, and the last one stops it. */
  function draftReleaser(chat: string, draftId: number) {
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const entry = drafts.get(chat);
      if (entry?.draftId !== draftId) return;
      entry.leases -= 1;
      if (entry.leases <= 0) stopDraft(chat);
    };
  }

  /**
   * "Thinking…" with a stop under it (decision BD6): a draft with no words in a private chat, asked
   * again before its 30 seconds lapse, until the work is over, its words have gone, or a limit. Never
   * a model's words: the guards read whole text, and a draft shows before them. A server that has no
   * drafts leaves typing alone to say it, for the rest of this process.
   */
  function startDraft(conversation: ConversationRef) {
    const chat = conversation.conversationId;
    const existing = drafts.get(chat);
    if (existing) {
      existing.leases += 1;
      return draftReleaser(chat, existing.draftId);
    }
    const draftId = nextDraftId;
    nextDraftId = nextDraftId >= 2_000_000_000 ? 1 : nextDraftId + 1;
    const startedAt = deps.now();
    let lastShownAt = 0;
    const show = async () => {
      if (draftsRefused || drafts.get(chat)?.draftId !== draftId) return;
      lastShownAt = deps.now();
      try {
        await api.call(
          "sendMessageDraft",
          {
            chat_id: Number(chat),
            ...threadOf(conversation),
            draft_id: draftId,
            // Empty shows Telegram's own "Thinking…".
            text: "",
            can_stop: true,
          },
          acceptedSchema,
          AbortSignal.timeout(5000)
        );
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "rate_limited") {
          return;
        }
        // Refused, or a server with no such method: typing says it from here.
        if (
          cause instanceof BotApiError &&
          (cause.kind === "bad_request" || cause.kind === "unauthorized")
        ) {
          draftsRefused = true;
        }
        stopDraft(chat);
      }
    };
    const refresh = async () => {
      if (deps.now() - startedAt >= draftLimitMs) {
        stopDraft(chat);
        return;
      }
      // Words of ours went since it showed: a draft under them would say more is coming.
      const activity = await deps
        .conversationActivity?.(conversation)
        .catch(() => undefined);
      if (
        activity?.turnOpen === false ||
        (activity?.lastOutboundAt ?? 0) >= lastShownAt
      ) {
        stopDraft(chat);
        return;
      }
      await show();
    };
    const timer = setInterval(() => {
      void refresh();
    }, draftRefreshMs);
    // Nothing should stay alive just to say it is thinking.
    timer.unref();
    drafts.set(chat, { draftId, startedAt, leases: 1, timer });
    void show();
    return draftReleaser(chat, draftId);
  }

  /**
   * Holds for the gap, sends, and goes again on a 429, which says the message did not
   * go. Only that failure is retried: Telegram has no idempotency key, so a send that
   * timed out may have landed, and sending it again could say it twice.
   */
  async function paced<T>(
    chat: string,
    gapMs: number,
    ctl: Ctl,
    send: () => Promise<T>
  ): Promise<T | Outcome> {
    for (let tries = 0; ; tries += 1) {
      const waitMs = lanes.remainingMs(chat);
      const readyAt = deps.now() + waitMs;
      if (
        waitMs > maxRateWaitMs ||
        (ctl.deadlineAt !== undefined && readyAt > ctl.deadlineAt)
      ) {
        return blockedByRate(readyAt);
      }
      if (waitMs > 0) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for a turn, one attempt at a time. */
        await sleep(waitMs, ctl.signal).catch(() => {
          // Stopped while waiting its turn, so this one never went (RW1).
          throw new BotApiError("aborted", { landing: "not_sent" });
        });
      }
      const startedAt = deps.now();
      try {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One attempt at a time, because the next depends on this one. */
        const result = await send();
        lanes.sent(chat, startedAt);
        if (gapMs > chatGapMs) lanes.holdUntil(chat, deps.now() + gapMs);
        return result;
      } catch (cause) {
        if (!(cause instanceof BotApiError) || cause.kind !== "rate_limited") {
          throw cause;
        }
        const retryAt = deps.now() + (cause.retryAfterMs ?? 1000);
        lanes.holdUntil(chat, retryAt);
        if (tries >= maxRateRetries) return blockedByRate(retryAt);
      }
    }
  }

  function gapFor(conversation: ConversationRef) {
    return isDirect(conversation) ? chatGapMs : groupGapMs;
  }

  /**
   * A send's result, or how it was stopped. A person who blocked us is not an error. An effect it
   * will not put here (BD8), or a topic that has gone (BD5), costs the words nothing: they go again
   * without it, the second said as the main thread.
   */
  async function sendMessage(
    conversation: ConversationRef,
    params: BotApiParams,
    ctl: Ctl
  ): Promise<Outcome> {
    const chat = conversation.conversationId;
    let attempt: BotApiParams = { ...threadOf(conversation), ...params };
    let lostThread = false;
    /* oxlint-disable eslint/no-await-in-loop -- Each try drops what the one before was refused for. */
    for (let tries = 0; tries < 3; tries += 1) {
      try {
        const sent = attempt;
        const result = await paced(chat, gapFor(conversation), ctl, () =>
          api.call(
            "sendMessage",
            {
              chat_id: chat,
              // A preview makes Telegram's servers fetch a link a model wrote, and a link
              // can carry something out with nobody clicking it.
              link_preview_options: { is_disabled: true },
              ...sent,
            },
            sentMessageSchema,
            ctl.signal
          )
        );
        if (!("message_id" in result)) return result;
        const id = String(result.message_id);
        return lostThread
          ? {
              mode: "degraded",
              as: "the main thread",
              id,
              reason: "its topic is gone",
            }
          : { mode: "native", id };
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "forbidden") {
          return { mode: "blocked", reason: "opt_out" };
        }
        if (
          cause instanceof BotApiError &&
          cause.refusal === "effect_invalid" &&
          attempt.message_effect_id !== undefined
        ) {
          const { message_effect_id: _effect, ...plain } = attempt;
          attempt = plain;
          continue;
        }
        if (
          cause instanceof BotApiError &&
          cause.refusal === "thread_missing" &&
          attempt.message_thread_id !== undefined
        ) {
          const { message_thread_id: _thread, ...main } = attempt;
          attempt = main;
          lostThread = true;
          continue;
        }
        throw cause;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return skipped("Telegram would not take this message");
  }

  /**
   * Sends what this key has not sent yet, and remembers what landed. A second send of a key whose
   * first is still on its way waits for that one and takes its outcome: it was remembered only
   * once it returned, so two sends of one key at once both went.
   */
  /**
   * One send under a key. With `keepLost` (a reply sent as the person, which no delivery row
   * follows), a send that may have reached them and threw is kept under its key as long as one that
   * landed (LAH1): the same key again throws the same failure and sends nothing.
   */
  async function once(
    key: string,
    send: () => Promise<Outcome>,
    options: { readonly keepLost?: boolean } = {}
  ): Promise<Outcome> {
    const earlier = delivered.get(key);
    if (earlier) return earlier;
    const lost = mayHaveLanded.get(key);
    if (lost) throw lost;
    const going = sending.get(key);
    if (going) return going;
    const attempt = (async () => {
      try {
        const outcome = await send();
        if (outcome.mode === "native" || outcome.mode === "degraded") {
          delivered.remember(key, outcome);
        }
        return outcome;
      } catch (cause) {
        if (
          options.keepLost === true &&
          cause instanceof ChannelSendError &&
          cause.landing !== "not_sent"
        ) {
          mayHaveLanded.remember(key, cause);
        }
        throw cause;
      }
    })();
    sending.set(key, attempt);
    try {
      return await attempt;
    } finally {
      sending.delete(key);
    }
  }

  async function sayOne(
    conversation: ConversationRef,
    text: string,
    extras: BotApiParams,
    ctl: Ctl,
    /** The one address whose card may show, on the piece that holds it (decision WV5). */
    preview?: string
  ): Promise<Outcome> {
    const pieces = splitText(text);
    if (pieces.length === 0) return skipped("nothing to say");
    let last: Outcome = skipped("nothing to say");
    const previewOn = pieces.findIndex(
      (piece) => preview !== undefined && piece.includes(preview)
    );
    /* oxlint-disable eslint/no-await-in-loop -- The pieces of one bubble go in order, a gap apart. */
    for (const [index, piece] of pieces.entries()) {
      const card: BotApiParams =
        index === previewOn && preview !== undefined
          ? { link_preview_options: { url: preview, is_disabled: false } }
          : {};
      last = await sendMessage(
        conversation,
        // A keyboard or a reply belongs on the part someone reads first or last.
        index === pieces.length - 1
          ? { text: piece, ...card, ...extras }
          : { text: piece, ...card },
        ctl
      );
      if (last.mode === "blocked") return last;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return pieces.length > 1 && last.mode === "native"
      ? {
          mode: "degraded",
          as: `${String(pieces.length)} messages`,
          id: last.id,
          reason: `over Telegram's ${String(maxTextChars)} character limit`,
        }
      : last;
  }

  async function setReaction(
    on: MessageRef,
    emoji: string | undefined,
    ctl: Ctl
  ): Promise<"done" | Outcome> {
    const messageId = Number(on.messageId);
    if (!Number.isSafeInteger(messageId)) {
      return skipped("this message has no id Telegram can read");
    }
    try {
      await api.call(
        "setMessageReaction",
        {
          chat_id: on.conversation.conversationId,
          message_id: messageId,
          reaction: emoji === undefined ? [] : [{ type: "emoji", emoji }],
        },
        acceptedSchema,
        ctl.signal
      );
      return "done";
    } catch (cause) {
      // A reaction is a courtesy. The message may be gone, and that changes nothing.
      if (cause instanceof BotApiError) {
        return skipped(`reaction not applied: ${cause.code}`);
      }
      throw cause;
    }
  }

  async function upload(
    conversation: ConversationRef,
    route: { readonly method: string; readonly field: string },
    file: OutFile,
    params: BotApiParams,
    ctl: Ctl,
    /** A thumbnail, uploaded beside the file under its own field (LM4). */
    thumbnail?: OutFile
  ): Promise<Outcome> {
    const chat = conversation.conversationId;
    const main = {
      field: route.field,
      name: file.name,
      mediaType: file.mediaType,
      bytes: file.bytes,
    };
    try {
      const where = { chat_id: chat, ...threadOf(conversation), ...params };
      const result = await paced(chat, gapFor(conversation), ctl, () =>
        api.upload(
          route.method,
          thumbnail ? { ...where, thumbnail: "attach://thumbnail" } : where,
          thumbnail
            ? [
                main,
                {
                  field: "thumbnail",
                  name: "thumbnail.jpg",
                  mediaType: thumbnail.mediaType,
                  bytes: thumbnail.bytes,
                },
              ]
            : main,
          sentMessageSchema,
          ctl.signal
        )
      );
      return "message_id" in result
        ? { mode: "native", id: String(result.message_id) }
        : result;
    } catch (cause) {
      if (cause instanceof BotApiError && cause.kind === "forbidden") {
        return { mode: "blocked", reason: "opt_out" };
      }
      throw cause;
    }
  }

  /**
   * These links as a sent message's buttons, in place of the ones it has: "taken", "refused" where
   * Telegram will not take an address among them, or "stopped" where it cannot be asked now.
   */
  async function setLinkButtons(
    conversation: ConversationRef,
    messageId: number,
    links: readonly FileLink[],
    ctl: Ctl
  ): Promise<"taken" | "refused" | "stopped"> {
    const chat = conversation.conversationId;
    try {
      const result = await paced(chat, gapFor(conversation), ctl, () =>
        api.call(
          "editMessageReplyMarkup",
          {
            chat_id: chat,
            message_id: messageId,
            reply_markup: linkKeyboard(links),
          },
          editedSchema,
          ctl.signal
        )
      );
      return result === true || "message_id" in result ? "taken" : "stopped";
    } catch (cause) {
      if (!(cause instanceof BotApiError)) throw cause;
      return cause.refusal === "button_invalid" ? "refused" : "stopped";
    }
  }

  /**
   * Once Telegram has refused a message's link buttons (BUTTON_URL_INVALID) and the message went
   * without them: each link is tried alone, added to the ones it took, so one address it will not
   * take costs no other link its button. Each it still refuses follows as a message of its own,
   * its words and its one address, with that page's preview, since a link here is a page code read
   * (decision CD8). One link alone was the one refused, so it is not asked again. What went is
   * already in front of them, so a failure here stops what is left and is not thrown.
   */
  async function keepTakenLinks(
    conversation: ConversationRef,
    messageId: string | undefined,
    links: readonly FileLink[],
    ctl: Ctl
  ) {
    const id = Number(messageId);
    const taken: FileLink[] = [];
    const refused: FileLink[] = [];
    let asking = links.length > 1 && Number.isSafeInteger(id);
    /* oxlint-disable eslint/no-await-in-loop -- One at a time, each on the buttons the last one left. */
    for (const link of links) {
      const answer = asking
        ? await setLinkButtons(conversation, id, [...taken, link], ctl)
        : "refused";
      if (answer === "taken") taken.push(link);
      else refused.push(link);
      // A flood limit, or a message Telegram will not edit: the rest go as words.
      if (answer === "stopped") asking = false;
    }
    let went = 0;
    for (const link of refused) {
      const said = await sayOne(
        conversation,
        linkMessage(link),
        {},
        ctl,
        previewOf(link)
      ).catch((cause: unknown) => {
        if (cause instanceof BotApiError) return undefined;
        throw cause;
      });
      if (said?.mode !== "native" && said?.mode !== "degraded") break;
      went += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return { refused: refused.length, left: refused.length - went };
  }

  /**
   * Addresses Telegram would not take on buttons, each as a message of its own after what they
   * belong to: its words and its one address, with a preview only for ours (CD8, A2V1). What went is in front
   * of them already, so a failure here stops what is left and is not thrown.
   */
  async function linksAsMessages(
    conversation: ConversationRef,
    links: readonly FileLink[],
    ctl: Ctl
  ) {
    /* oxlint-disable eslint/no-await-in-loop -- In order, one at a time, as a person reads them. */
    for (const link of links) {
      const said = await sayOne(
        conversation,
        linkMessage(link),
        {},
        ctl,
        previewOf(link)
      ).catch((cause: unknown) => {
        if (cause instanceof BotApiError) return undefined;
        throw cause;
      });
      if (said?.mode !== "native" && said?.mode !== "degraded") break;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  /**
   * Words with buttons under them (LM1), and where Telegram refuses an address among them, the
   * nearest honest thing: Mini App buttons as links, then the words with only the buttons that hold
   * no address and each address after as a message of its own (CD8). Said as degraded.
   */
  async function sayWithButtons(
    conversation: ConversationRef,
    text: string,
    extras: BotApiParams,
    rows: ButtonRows,
    ctl: Ctl,
    preview?: string
  ): Promise<Outcome> {
    const direct = isDirect(conversation);
    const tries: { readonly rows: ButtonRows; readonly dropped: boolean }[] = [
      { rows, dropped: false },
      ...(hasKind(rows, "app")
        ? [{ rows: appsAsLinks(rows) ?? [], dropped: false }]
        : []),
      { rows: withoutAddresses(rows), dropped: true },
    ];
    for (const [index, attempt] of tries.entries()) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One keyboard at a time, the next only if this one is refused.
        const sent = await sayOne(
          conversation,
          text,
          {
            ...extras,
            reply_markup: inlineKeyboard([], attempt.rows, direct),
          },
          ctl,
          preview
        );
        if (!attempt.dropped || sent.mode === "blocked") {
          return index === 0 || sent.mode !== "native"
            ? sent
            : {
                mode: "degraded",
                as: "link buttons",
                id: sent.id,
                reason: "Telegram refused the in-app button here",
              };
        }
        if (sent.mode !== "native" && sent.mode !== "degraded") return sent;
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each address after the words.
        await linksAsMessages(conversation, addressesOf([], rows), ctl);
        return {
          mode: "degraded",
          as: "links as messages",
          id: sent.id,
          reason: "Telegram refused these addresses on buttons",
        };
      } catch (cause) {
        if (
          !(cause instanceof BotApiError) ||
          cause.refusal !== "button_invalid" ||
          attempt.dropped
        ) {
          throw cause;
        }
      }
    }
    return skipped("nothing to say");
  }

  /** Too big to carry, so a link if the caller has one, and the plain truth if not. */
  async function linkInstead(
    conversation: ConversationRef,
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<Outcome> {
    const url = options.fallbackUrl;
    const reason = "over the 50 MB Telegram lets a bot upload";
    if (!url || !httpUrl(url)) {
      return skipped(`${reason}, and there is no link to send instead`);
    }
    const text = options.caption ? `${options.caption}\n${url}` : url;
    const outcome = await sayOne(conversation, text, {}, ctl);
    return outcome.mode === "native"
      ? { mode: "degraded", as: "link", id: outcome.id, reason }
      : outcome;
  }

  async function sendAsFile(
    conversation: ConversationRef,
    file: OutFile,
    route: FileRoute,
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<Outcome> {
    if (file.bytes.byteLength > fileUploadLimit) {
      return linkInstead(conversation, options, ctl);
    }
    const { caption } = options;
    // A sticker and a round video take no words, so they follow as a message (MCH1).
    const fits =
      caption === undefined ||
      (route.noCaption !== true && caption.length <= maxCaptionChars);
    // Where it opens goes as a button under it, never as addresses in its words (CD5).
    const buttons = linkButtons(options.links);
    const keyboard = inlineKeyboard(
      buttons,
      options.buttons,
      isDirect(conversation)
    );
    // A thumbnail goes on a document, a video or a voice file sent as one, as Telegram takes it.
    const thumbnail =
      options.thumbnail !== undefined &&
      route.field !== "photo" &&
      route.field !== "sticker" &&
      /^image\/jpe?g$/u.test(options.thumbnail.mediaType.toLowerCase()) &&
      options.thumbnail.bytes.byteLength <= thumbnailMaxBytes
        ? options.thumbnail
        : undefined;
    let outcome: Outcome;
    try {
      outcome = await upload(
        conversation,
        route,
        file,
        {
          // An undefined value is left off the wire.
          caption: fits && caption ? caption : undefined,
          reply_markup: keyboard,
          // On what it answers, as words are, and still sent if that message is gone (LNM4).
          reply_parameters: options.replyTo
            ? {
                message_id: Number(options.replyTo.messageId),
                allow_sending_without_reply: true,
              }
            : undefined,
          // A voice note's length, so its bubble shows it before it is played (CV-8, KB8).
          duration:
            route.field === "voice"
              ? voiceDuration(options.durationSeconds)
              : undefined,
          // A track's title, a clip's size and length, a round video's side (MCH1).
          ...route.fields,
        },
        ctl,
        thumbnail
      );
    } catch (cause) {
      if (!(cause instanceof BotApiError)) throw cause;
      if (cause.kind === "too_large") {
        return linkInstead(conversation, options, ctl);
      }
      if (
        thumbnail !== undefined &&
        cause.kind === "bad_request" &&
        cause.refusal !== "button_invalid"
      ) {
        // The file still goes, as itself, with the icon Telegram draws.
        return sendAsFile(
          conversation,
          file,
          route,
          { ...options, thumbnail: undefined },
          ctl
        );
      }
      if (
        cause.refusal === "button_invalid" &&
        keyboard !== undefined &&
        options.buttons !== undefined
      ) {
        // Telegram would not take an address among these buttons. The file goes with the
        // buttons that hold none, and each address follows as a message of its own (CD8).
        const bare = await sendAsFile(
          conversation,
          file,
          route,
          hasKind(options.buttons, "app")
            ? { ...options, buttons: appsAsLinks(options.buttons) }
            : {
                ...options,
                links: undefined,
                buttons: withoutAddresses(options.buttons),
              },
          ctl
        );
        if (bare.mode !== "native" && bare.mode !== "degraded") return bare;
        if (hasKind(options.buttons, "app")) return bare;
        await linksAsMessages(
          conversation,
          addressesOf(buttons, options.buttons),
          ctl
        );
        return {
          mode: "degraded",
          as: "links as messages",
          id: bare.id,
          reason: "Telegram refused these addresses on buttons",
        };
      }
      if (cause.refusal === "button_invalid" && keyboard !== undefined) {
        // Telegram would not take an address among these on a button. The picture and its words
        // go without them, never with an address added, and each link is then tried alone (CD8).
        const bare = await sendAsFile(
          conversation,
          file,
          route,
          { ...options, links: undefined },
          ctl
        );
        if (bare.mode !== "native" && bare.mode !== "degraded") return bare;
        const links = await keepTakenLinks(conversation, bare.id, buttons, ctl);
        if (links.refused === 0) return bare;
        return {
          mode: "degraded",
          as: links.left === 0 ? "links as messages" : "without some links",
          id: bare.id,
          reason:
            links.left === 0
              ? "Telegram refused these addresses on buttons"
              : "Telegram refused these addresses on buttons, and not all could follow it",
        };
      }
      if (cause.refusal !== "photo_invalid" || route.field !== "photo") {
        throw cause;
      }
      // Too tall or too wide to be a photo. It can still be a file.
      return sendAsFile(
        conversation,
        file,
        {
          method: "sendDocument",
          field: "document",
          degraded: "Telegram would not take it as a photo",
        },
        options,
        ctl
      );
    }
    if (outcome.mode !== "native") return outcome;
    if (!fits && caption) await sayOne(conversation, caption, {}, ctl);
    return route.degraded
      ? {
          mode: "degraded",
          as: route.field,
          id: outcome.id,
          reason: route.degraded,
        }
      : outcome;
  }

  /**
   * A vendor's GIF by its address, which Telegram fetches itself, so we never hold or pass on a
   * copy (MCH6). Only https; a fetch Telegram could not make is said plainly, never retried as a
   * download of ours.
   */
  async function animationByLink(
    conversation: ConversationRef,
    url: string,
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<Outcome> {
    let address: URL;
    try {
      address = new URL(url);
    } catch {
      return skipped("not an address Telegram can fetch");
    }
    if (address.protocol !== "https:") {
      return skipped("only an https address is fetched");
    }
    const chat = conversation.conversationId;
    const { caption } = options;
    const fits = caption === undefined || caption.length <= maxCaptionChars;
    try {
      const result = await paced(chat, gapFor(conversation), ctl, () =>
        api.call(
          "sendAnimation",
          {
            chat_id: chat,
            ...threadOf(conversation),
            // As the vendor gave it, unchanged.
            animation: url,
            caption: fits && caption ? caption : undefined,
            reply_markup: inlineKeyboard(
              linkButtons(options.links),
              options.buttons,
              isDirect(conversation)
            ),
          },
          sentMessageSchema,
          ctl.signal
        )
      );
      if (!("message_id" in result)) return result;
      if (!fits && caption) await sayOne(conversation, caption, {}, ctl);
      return { mode: "native", id: String(result.message_id) };
    } catch (cause) {
      if (!(cause instanceof BotApiError)) throw cause;
      if (cause.kind === "forbidden")
        return { mode: "blocked", reason: "opt_out" };
      if (cause.kind === "bad_request") {
        return skipped("Telegram could not fetch that animation");
      }
      throw cause;
    }
  }

  /** Each picture on its own, the words on the first and any link buttons on the last. */
  async function oneByOne(
    conversation: ConversationRef,
    files: readonly OutFile[],
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<AlbumOutcome> {
    let first: Outcome | undefined;
    // Every message the pictures went as, so each can be taken back by its id (FGT8).
    const ids: string[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- In order, one at a time, as a person reads them. */
    for (const [index, file] of files.entries()) {
      const sent = await sendAsFile(
        conversation,
        file,
        fileRoute(file, {}),
        {
          idempotencyKey: options.idempotencyKey,
          caption: index === 0 ? options.caption : undefined,
          links: index === files.length - 1 ? options.links : undefined,
        },
        ctl
      );
      if (sent.mode === "blocked") return withIds(first ?? sent, ids);
      ids.push(...idsOfOutcome(sent));
      first ??= sent;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return withIds(first ?? skipped("nothing to send"), ids);
  }

  /**
   * Pictures as one album (decision CD3): up to 10 a group, the words once, on the first. An album
   * carries no buttons, so where there are links the words and their buttons follow it as one
   * message. Anything Telegram will not show in an album goes one picture at a time instead.
   */
  async function sendGroup(
    conversation: ConversationRef,
    files: readonly OutFile[],
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<AlbumOutcome> {
    if (files.length === 0) return skipped("nothing to send");
    if (
      files.length === 1 ||
      !files.every((file) => albumItemOf(file) !== undefined)
    ) {
      const single = await oneByOne(conversation, files, options, ctl);
      return files.length === 1 || single.mode !== "native"
        ? single
        : {
            mode: "degraded",
            as: "pictures one by one",
            id: single.id,
            ids: single.ids,
            reason: "Telegram shows only photos and videos in an album",
          };
    }
    const chat = conversation.conversationId;
    const { caption } = options;
    const buttons = linkButtons(options.links);
    const keyboard = linkKeyboard(buttons);
    const onAlbum =
      caption !== undefined &&
      caption !== "" &&
      caption.length <= maxCaptionChars &&
      keyboard === undefined
        ? caption
        : undefined;
    let first: Outcome | undefined;
    // Every picture is a message of its own: each id, so a forget can take each back (FGT8).
    const ids: string[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One album at a time, in order. */
    for (let start = 0; start < files.length; start += maxAlbum) {
      const chunk = files.slice(start, start + maxAlbum);
      if (chunk.length === 1) {
        const [last] = chunk;
        if (last === undefined) break;
        const single = await sendAsFile(
          conversation,
          last,
          fileRoute(last, {}),
          { idempotencyKey: options.idempotencyKey },
          ctl
        );
        if (single.mode === "blocked") return withIds(first ?? single, ids);
        ids.push(...idsOfOutcome(single));
        first ??= single;
        continue;
      }
      // Photos and MP4 videos together in one album (MCH1), each under a field of its kind.
      const media = chunk.map((file, index): JsonObject => {
        const kind = albumItemOf(file) ?? "photo";
        const attach = `attach://${kind}${String(index)}`;
        // The words once, on the album's first picture.
        return start === 0 && index === 0 && onAlbum !== undefined
          ? { type: kind, media: attach, caption: onAlbum }
          : { type: kind, media: attach };
      });
      let sent: z.infer<typeof sentAlbumSchema> | Outcome;
      try {
        sent = await paced(
          chat,
          // Each picture is a message to Telegram's flood limit, so the lane rests for a few.
          gapFor(conversation) * Math.min(chunk.length, 4),
          ctl,
          () =>
            api.upload(
              "sendMediaGroup",
              { chat_id: chat, ...threadOf(conversation), media },
              chunk.map((file, index) => ({
                field: `${albumItemOf(file) ?? "photo"}${String(index)}`,
                name: file.name,
                mediaType: file.mediaType,
                bytes: file.bytes,
              })),
              sentAlbumSchema,
              ctl.signal
            )
        );
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "forbidden") {
          return { mode: "blocked", reason: "opt_out" };
        }
        if (
          cause instanceof BotApiError &&
          (cause.refusal === "photo_invalid" || cause.kind === "too_large")
        ) {
          // Telegram would not take these as an album. Each still goes, as itself.
          const rest = await oneByOne(
            conversation,
            files.slice(start),
            { ...options, caption: start === 0 ? caption : undefined },
            ctl
          );
          const id = first?.mode === "native" ? first.id : undefined;
          const all = [...ids, ...(rest.ids ?? [])];
          return rest.mode === "native"
            ? {
                mode: "degraded",
                as: "pictures one by one",
                id: id ?? rest.id,
                ids: all,
                reason: "Telegram would not take these as an album",
              }
            : withIds(first ?? rest, all);
        }
        throw cause;
      }
      if (!Array.isArray(sent)) return withIds(first ?? sent, ids);
      ids.push(...sent.map((message) => String(message.message_id)));
      first ??= { mode: "native", id: String(sent[0]?.message_id ?? "") };
    }
    /* oxlint-enable eslint/no-await-in-loop */
    if (onAlbum === undefined && (caption || keyboard !== undefined)) {
      // Words too long for an album, or words with their buttons, right after it.
      const words = await wordsAfterAlbum(conversation, caption, buttons, ctl);
      if (words !== undefined) ids.push(words);
    }
    return withIds(first ?? skipped("nothing to send"), ids);
  }

  /**
   * The words after an album, with its links' buttons, since an album carries none; without words
   * of their own, the buttons' labels stand in. Where Telegram refuses the buttons, the words go
   * without them and each link is tried alone, as under a picture (CD8). A lone link refused with
   * nothing to say goes as itself, with nothing before it.
   */
  async function wordsAfterAlbum(
    conversation: ConversationRef,
    caption: string | undefined,
    links: readonly FileLink[],
    ctl: Ctl
  ) {
    const hasWords = caption !== undefined && caption !== "";
    const words = hasWords
      ? caption
      : links.map((link) => link.label).join("\n");
    const keyboard = linkKeyboard(links);
    try {
      const said = await sayOne(
        conversation,
        words,
        { reply_markup: keyboard },
        ctl
      );
      return idsOfOutcome(said)[0];
    } catch (cause) {
      if (
        !(cause instanceof BotApiError) ||
        cause.refusal !== "button_invalid" ||
        keyboard === undefined
      ) {
        throw cause;
      }
    }
    const said =
      hasWords || links.length > 1
        ? await sayOne(conversation, words, {}, ctl)
        : undefined;
    if (said?.mode === "blocked" || said?.mode === "skipped") return undefined;
    await keepTakenLinks(conversation, said?.id, links, ctl);
    return said?.id;
  }

  return {
    // Its bot terms ask for explicit, active, revocable consent before anything goes to
    // an AI, its updates never carry a number, and a contact button can ask for one.
    entry: { consentFirst: true, numberProof: "asked", lanes: false },
    async capabilities(conversation) {
      const direct = isDirect(conversation);
      // Only a private chat has topics, so only there is `getMe` asked whether they are on.
      return capabilitiesFor(direct, direct ? await topicsOn() : false);
    },

    policy: (conversation) =>
      Promise.resolve({
        canSendFreeform: true,
        // A bot can only reach someone who has already started it, and a 403 says so.
        canInitiate: isDirect(conversation) ? "yes" : "no",
        budget: { minGapMs: gapFor(conversation) },
      }),

    dataPath: () =>
      Promise.resolve({
        relay: ["Telegram"],
        relayRetention:
          "Bot chats are cloud chats that Telegram keeps, and it states no retention period for them.",
      }),

    async acknowledge(_conversation, on, tone, ctl) {
      const emoji = tone ? reactionForTone(tone) : undefined;
      const nearest = tone ? nearestWorkReaction(tone) : undefined;
      if (!emoji && !nearest) return skipped("no reaction for this tone");
      const result = await setReaction(on, emoji ?? nearest ?? "", ctl);
      if (result !== "done") return result;
      return emoji
        ? { mode: "native" }
        : {
            mode: "degraded",
            as: nearest ?? "",
            reason: "Telegram has a fixed set of reactions",
          };
    },

    markSeen: () => Promise.resolve(skipped("a bot has no read receipts")),

    async showWorking(conversation, kind, ctl) {
      const chat = conversation.conversationId;
      const action = workingActions[kind];
      const release = working.start(conversation, action);
      const releaseDraft =
        kind === "thinking" && isDirect(conversation) && !draftsRefused
          ? startDraft(conversation)
          : undefined;
      try {
        await api.call(
          "sendChatAction",
          { chat_id: chat, action },
          acceptedSchema,
          ctl.signal
        );
      } catch (cause) {
        // A flood limit passes. Anything else will not get better by repeating it.
        if (!(cause instanceof BotApiError) || cause.kind !== "rate_limited") {
          release();
          releaseDraft?.();
          throw cause;
        }
        // Only the signal waits. A reply still tries, and Telegram says if it may go.
        working.pauseUntil(chat, deps.now() + (cause.retryAfterMs ?? 1000));
      }
      return {
        stop: () => {
          release();
          releaseDraft?.();
          return Promise.resolve();
        },
      };
    },

    stopWorking(conversation) {
      // Telegram has no call for this. Its signal lapses within 5 seconds of the last one, and a
      // draft within 30, or as soon as the bot sends a message.
      working.stopAll(conversation.conversationId);
      stopDraft(conversation.conversationId);
      return Promise.resolve();
    },

    // Telegram lets a business bot write in a private chat of the account that connected it,
    // as that account, and only within 24 hours of the other side's last message: its own
    // limit, which comes back as a refusal here. It has no way to react as them.
    sayOnBehalf(on, ctl) {
      return once(
        `business:${on.connectionId}:${on.chatId}:${on.idempotencyKey}`,
        () =>
          paced(on.chatId, chatGapMs, ctl, () =>
            api.call(
              "sendMessage",
              {
                business_connection_id: on.connectionId,
                chat_id: on.chatId,
                text: on.text,
                link_preview_options: { is_disabled: true },
              },
              sentMessageSchema,
              ctl.signal
            )
          )
            .then((result): Outcome =>
              "message_id" in result
                ? { mode: "native", id: String(result.message_id) }
                : result
            )
            .catch((cause: unknown): Outcome => {
              if (
                cause instanceof BotApiError &&
                (cause.kind === "forbidden" || cause.kind === "bad_request")
              ) {
                return { mode: "blocked", reason: "window" };
              }
              // Classed as every send is (RW1, LAH1): one that may have reached their customer
              // says so, and is never offered again as if it had not.
              throw brokeOff(cause, []);
            }),
        { keepLost: true }
      );
    },

    say(conversation, bubbles, options, ctl) {
      const chat = conversation.conversationId;
      return lanes.exclusive(chat, async () => {
        const outcomes: Outcome[] = [];
        let stopped: Outcome | undefined;
        // One card at most, on the first bubble that holds its address.
        const previewOn = bubbles.findIndex(
          (bubble) =>
            options.linkPreview !== undefined &&
            bubble.text.includes(options.linkPreview)
        );
        /* oxlint-disable eslint/no-await-in-loop -- Bubbles go in order, one at a time, and the lane paces them. */
        for (const [index, bubble] of bubbles.entries()) {
          if (stopped) {
            outcomes.push(stopped);
            continue;
          }
          const isFirst = index === 0;
          const isLast = index === bubbles.length - 1;
          const buttons =
            isLast && (options.buttons?.length ?? 0) > 0
              ? options.buttons
              : undefined;
          // One message holds one keyboard: with buttons on the last bubble, the prompt goes off
          // the screen with the first one where there are two.
          const dismissHere =
            options.dismissPrompt === true &&
            (buttons === undefined ? isLast : isFirst && !isLast);
          // Quiet for something read when they look (BD2), and one celebration on good news (BD8).
          const touches: BotApiParams = {
            disable_notification: options.quiet === true ? true : undefined,
            message_effect_id:
              isLast && options.effect === "celebrate" && isDirect(conversation)
                ? celebrationEffect
                : undefined,
          };
          const extras: BotApiParams = {
            reply_parameters:
              isFirst && options.replyTo
                ? {
                    message_id: Number(options.replyTo.messageId),
                    allow_sending_without_reply: true,
                  }
                : undefined,
            reply_markup: dismissHere ? { remove_keyboard: true } : undefined,
            ...touches,
          };
          const preview = index === previewOn ? options.linkPreview : undefined;
          const outcome = await once(
            `${chat}:${options.idempotencyKey}:${String(index)}`,
            () =>
              buttons === undefined
                ? sayOne(conversation, bubble.text, extras, ctl, preview)
                : sayWithButtons(
                    conversation,
                    bubble.text,
                    { reply_parameters: extras.reply_parameters, ...touches },
                    buttons,
                    ctl,
                    preview
                  )
          ).catch((cause: unknown) => {
            // What landed before this bubble stays landed, and goes back with the failure (RW1).
            throw brokeOff(cause, [...outcomes]);
          });
          outcomes.push(outcome);
          if (outcome.mode === "blocked") stopped = outcome;
          // Each bubble is its own message here, so its landing is known as it lands.
          if (outcome.mode === "native" || outcome.mode === "degraded") {
            options.onLanded?.(index, Date.now());
          }
        }
        /* oxlint-enable eslint/no-await-in-loop */
        return outcomes;
      });
    },

    async react(_conversation, on, emoji, op, ctl) {
      if (op === "remove") {
        const removed = await setReaction(on, undefined, ctl);
        return removed === "done" ? { mode: "native" } : removed;
      }
      const reaction = reactionFor(emoji);
      if (!reaction) return skipped("Telegram has no reaction close to this");
      const result = await setReaction(on, reaction.emoji, ctl);
      if (result !== "done") return result;
      return reaction.exact
        ? { mode: "native" }
        : {
            mode: "degraded",
            as: reaction.emoji,
            reason: "Telegram has a fixed set of reactions",
          };
    },

    sendFile(conversation, file, options, ctl) {
      const chat = conversation.conversationId;
      return lanes.exclusive(chat, () =>
        once(`${chat}:${options.idempotencyKey}:file`, () =>
          sendAsFile(conversation, file, fileRoute(file, options), options, ctl)
        )
      );
    },

    sendVoice(conversation, audio, options, ctl) {
      const chat = conversation.conversationId;
      return lanes.exclusive(chat, () =>
        once(`${chat}:${options.idempotencyKey}:voice`, () =>
          sendAsFile(conversation, audio, voiceRoute(audio), options, ctl)
        )
      );
    },

    sendAnimationLink(conversation, url, options, ctl) {
      const chat = conversation.conversationId;
      return lanes.exclusive(chat, () =>
        once(`${chat}:${options.idempotencyKey}:animation-link`, () =>
          animationByLink(conversation, url, options, ctl)
        )
      );
    },

    sendAlbum(conversation, files, options, ctl) {
      const chat = conversation.conversationId;
      return lanes.exclusive(chat, () =>
        once(`${chat}:${options.idempotencyKey}:album`, () =>
          sendGroup(conversation, files, options, ctl)
        )
      );
    },

    askChoice(conversation, prompt, options, idempotencyKey, ctl) {
      const chat = conversation.conversationId;
      return lanes.exclusive(chat, () =>
        once(`${chat}:${idempotencyKey}`, async () => {
          const contact = options.find(
            (option) => option.requests === "contact"
          );
          if (contact) {
            // Telegram offers this only in a private chat, on a keyboard of its own.
            if (!isDirect(conversation)) {
              return skipped("a contact can only be shared in a direct chat");
            }
            return sayOne(
              conversation,
              prompt,
              {
                reply_markup: {
                  keyboard: [[{ text: contact.label, request_contact: true }]],
                  resize_keyboard: true,
                  one_time_keyboard: true,
                },
              },
              ctl
            );
          }
          // Telegram's own [Share location], in a private chat only (BD7). The tap sends their
          // location as a message, which is read as one.
          const location = options.find(
            (option) => option.requests === "location"
          );
          if (location) {
            if (!isDirect(conversation)) {
              return skipped(
                "a location can only be asked for in a direct chat"
              );
            }
            return sayOne(
              conversation,
              prompt,
              {
                reply_markup: {
                  keyboard: [
                    [{ text: location.label, request_location: true }],
                  ],
                  resize_keyboard: true,
                  one_time_keyboard: true,
                },
              },
              ctl
            );
          }
          if (options.length <= maxButtons && options.every(fitsInButton)) {
            return sayOne(
              conversation,
              prompt,
              {
                reply_markup: {
                  inline_keyboard: options.map((option) => [
                    {
                      text: option.label,
                      callback_data: choiceData(option.id),
                    },
                  ]),
                },
              },
              ctl
            );
          }
          const outcome = await sayOne(
            conversation,
            [
              prompt,
              ...options.map(
                (option, index) => `${String(index + 1)}. ${option.label}`
              ),
            ].join("\n"),
            {},
            ctl
          );
          return outcome.mode === "native"
            ? {
                mode: "degraded",
                as: "numbered text",
                id: outcome.id,
                reason: "these options do not fit on Telegram's buttons",
              }
            : outcome;
        })
      );
    },

    handoff(conversation, purpose, url, idempotencyKey, ctl, words) {
      const chat = conversation.conversationId;
      if (!httpUrl(url)) {
        return Promise.resolve({ mode: "blocked", reason: "policy" });
      }
      const wording = words ?? handoffWording[purpose];
      // The live view opens inside Telegram as a Mini App, which needs HTTPS (decision BW12).
      // Where Telegram refuses that button (a business chat, an old client), a plain link button,
      // and where it refuses that too, the link in words.
      const buttons: readonly (
        | { readonly text: string; readonly url: string }
        | { readonly text: string; readonly web_app: { readonly url: string } }
      )[] =
        purpose === "browser" && url.startsWith("https://")
          ? [
              { text: wording.button, web_app: { url } },
              { text: wording.button, url },
            ]
          : [{ text: wording.button, url }];
      return lanes.exclusive(chat, () =>
        once(`${chat}:${idempotencyKey}`, async () => {
          for (const [index, button] of buttons.entries()) {
            try {
              // oxlint-disable-next-line eslint/no-await-in-loop -- One button kind at a time, in order of preference.
              const sent = await sayOne(
                conversation,
                wording.prompt,
                { reply_markup: { inline_keyboard: [[button]] } },
                ctl
              );
              return index === 0 || sent.mode !== "native"
                ? sent
                : {
                    mode: "degraded",
                    as: "link",
                    id: sent.id,
                    reason: "Telegram refused the in-app button here",
                  };
            } catch (cause) {
              // Telegram refuses a button for some addresses, and it can still be read.
              if (
                !(cause instanceof BotApiError) ||
                cause.refusal !== "button_invalid"
              ) {
                throw cause;
              }
            }
          }
          const outcome = await sayOne(
            conversation,
            `${wording.prompt}\n${url}`,
            {},
            ctl
          );
          return outcome.mode === "native"
            ? {
                mode: "degraded",
                as: "link",
                id: outcome.id,
                reason: "Telegram refused this address on a button",
              }
            : outcome;
        })
      );
    },

    verifyAppOpen(proof) {
      const botToken = deps.env.TELEGRAM_BOT_TOKEN;
      return Promise.resolve(
        botToken
          ? verifyInitData(proof, botToken)
          : { ok: false as const, code: "bad_signature" as const }
      );
    },

    appFrameOrigins() {
      return Promise.resolve(telegramAppFrameOrigins);
    },

    // The chat's own menu button (9D): a Mini App needs https, and only a private chat has one.
    async setMenuButton(conversation, button, ctl) {
      if (!isDirect(conversation)) {
        return skipped("only a private chat has a menu button of its own");
      }
      if (button !== undefined && !httpsAppUrl(button.url)) {
        return { mode: "blocked", reason: "policy" };
      }
      const chat = conversation.conversationId;
      try {
        const result = await paced(chat, chatGapMs, ctl, () =>
          api.call(
            "setChatMenuButton",
            {
              chat_id: chat,
              menu_button:
                button === undefined
                  ? { type: "default" }
                  : {
                      type: "web_app",
                      text: button.label.slice(0, 64),
                      web_app: { url: button.url },
                    },
            },
            doneSchema,
            ctl.signal
          )
        );
        return result === true ? { mode: "native", id: chat } : result;
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "forbidden") {
          return { mode: "blocked", reason: "opt_out" };
        }
        if (cause instanceof BotApiError && cause.kind === "bad_request") {
          return skipped("Telegram would not set this menu button");
        }
        throw cause;
      }
    },

    async edit(message, text, ctl, options) {
      const { conversation, messageId } = message;
      const id = Number(messageId);
      if (!Number.isSafeInteger(id)) {
        return skipped("this message has no id Telegram can read");
      }
      const chat = conversation.conversationId;
      if (text.length > maxTextChars) {
        return skipped("too long for one message, so it cannot be edited");
      }
      const direct = isDirect(conversation);
      const tries = [
        options?.buttons,
        hasKind(options?.buttons, "app")
          ? appsAsLinks(options?.buttons)
          : undefined,
        withoutAddresses(options?.buttons),
      ].filter(
        (rows, index): rows is ButtonRows | undefined =>
          index === 0 || rows !== undefined
      );
      for (const [index, rows] of tries.entries()) {
        try {
          // Edits count against the chat's flood limit like sends, and wait for it the same way.
          // oxlint-disable-next-line eslint/no-await-in-loop -- One keyboard at a time, the next only if this one is refused.
          const result = await paced(chat, gapFor(conversation), ctl, () =>
            api.call(
              "editMessageText",
              {
                chat_id: chat,
                message_id: id,
                text,
                link_preview_options: { is_disabled: true },
                // With none, the buttons it had go: said outright, as a picture's edit needs.
                reply_markup: inlineKeyboard([], rows, direct) ?? noKeyboard(),
              },
              editedSchema,
              ctl.signal
            )
          );
          if (result !== true && !("message_id" in result)) return result;
          return index === 0
            ? { mode: "native", id: messageId }
            : {
                mode: "degraded",
                as: "without some buttons",
                id: messageId,
                reason: "Telegram refused an address on a button",
              };
        } catch (cause) {
          if (!(cause instanceof BotApiError) || cause.kind !== "bad_request") {
            if (cause instanceof BotApiError && cause.kind === "forbidden") {
              return { mode: "blocked", reason: "opt_out" };
            }
            throw cause;
          }
          if (cause.refusal === "not_modified") {
            return { mode: "native", id: messageId };
          }
          if (cause.refusal === "button_invalid") continue;
          if (cause.refusal === "other") throw cause;
          break;
        }
      }
      // Asked for in place only, as a forget's edit is (FGT9): nothing goes in its place.
      if (options?.inPlaceOnly === true) {
        return skipped("Telegram would not edit the original");
      }
      // Too old, gone, or not ours to edit: the words go as a new message, which the caller
      // keeps as the living one from here (LM6).
      const outcome = await lanes.exclusive(chat, () =>
        (options?.buttons?.length ?? 0) > 0 && options?.buttons !== undefined
          ? sayWithButtons(conversation, text, {}, options.buttons, ctl)
          : sayOne(conversation, text, {}, ctl)
      );
      return outcome.mode === "native" || outcome.mode === "degraded"
        ? {
            mode: "degraded",
            as: "new message",
            id: outcome.id,
            reason: "Telegram would not edit the original",
          }
        : outcome;
    },

    async editMedia(message, file, options, ctl) {
      const { conversation, messageId } = message;
      const id = Number(messageId);
      if (!Number.isSafeInteger(id)) {
        return skipped("this message has no id Telegram can read");
      }
      if (!albumPhoto(file)) {
        return skipped("only a photo can be swapped in place here");
      }
      const chat = conversation.conversationId;
      const caption =
        options.caption !== undefined &&
        options.caption !== "" &&
        options.caption.length <= maxCaptionChars
          ? options.caption
          : undefined;
      const media: JsonObject =
        caption === undefined
          ? { type: "photo", media: "attach://photo" }
          : { type: "photo", media: "attach://photo", caption };
      try {
        const result = await paced(chat, gapFor(conversation), ctl, () =>
          api.upload(
            "editMessageMedia",
            {
              chat_id: chat,
              message_id: id,
              media,
              reply_markup:
                inlineKeyboard([], options.buttons, isDirect(conversation)) ??
                noKeyboard(),
            },
            {
              field: "photo",
              name: file.name,
              mediaType: file.mediaType,
              bytes: file.bytes,
            },
            editedSchema,
            ctl.signal
          )
        );
        if (result !== true && !("message_id" in result)) return result;
        return { mode: "native", id: messageId };
      } catch (cause) {
        if (!(cause instanceof BotApiError)) throw cause;
        if (cause.kind === "forbidden") {
          return { mode: "blocked", reason: "opt_out" };
        }
        if (cause.refusal === "not_modified") {
          return { mode: "native", id: messageId };
        }
        if (
          cause.kind !== "bad_request" ||
          (cause.refusal !== "cannot_edit" &&
            cause.refusal !== "message_missing" &&
            cause.refusal !== "button_invalid")
        ) {
          throw cause;
        }
      }
      // It cannot change in place, so the picture goes again as a new message, which the caller
      // keeps from here (LM2).
      const sent = await lanes.exclusive(chat, () =>
        sendAsFile(
          conversation,
          file,
          fileRoute(file, {}),
          {
            idempotencyKey: `edit-media:${messageId}`,
            caption: options.caption,
            buttons: options.buttons,
          },
          ctl
        )
      );
      return sent.mode === "native" || sent.mode === "degraded"
        ? {
            mode: "degraded",
            as: "new message",
            id: sent.id,
            reason: "Telegram would not change the picture in place",
          }
        : sent;
    },

    async pin(message, ctl) {
      const id = Number(message.messageId);
      if (!Number.isSafeInteger(id)) {
        return skipped("this message has no id Telegram can read");
      }
      if (!isDirect(message.conversation)) {
        return skipped("only a private chat's messages are pinned here");
      }
      const chat = message.conversation.conversationId;
      try {
        const result = await paced(chat, chatGapMs, ctl, () =>
          api.call(
            "pinChatMessage",
            // Quietly: a pin is never a notification of its own.
            { chat_id: chat, message_id: id, disable_notification: true },
            doneSchema,
            ctl.signal
          )
        );
        return result === true
          ? { mode: "native", id: message.messageId }
          : result;
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "forbidden") {
          return { mode: "blocked", reason: "opt_out" };
        }
        if (cause instanceof BotApiError && cause.kind === "bad_request") {
          return skipped("Telegram would not pin this message");
        }
        throw cause;
      }
    },

    async unpin(message, ctl) {
      const id = Number(message.messageId);
      if (!Number.isSafeInteger(id)) {
        return skipped("this message has no id Telegram can read");
      }
      const chat = message.conversation.conversationId;
      try {
        const result = await paced(chat, chatGapMs, ctl, () =>
          api.call(
            "unpinChatMessage",
            { chat_id: chat, message_id: id },
            doneSchema,
            ctl.signal
          )
        );
        return result === true
          ? { mode: "native", id: message.messageId }
          : result;
      } catch (cause) {
        if (
          cause instanceof BotApiError &&
          (cause.kind === "forbidden" || cause.kind === "bad_request")
        ) {
          // Already unpinned, gone, or not reachable: either way it is not pinned.
          return skipped("Telegram had nothing to unpin");
        }
        throw cause;
      }
    },

    async unsend(message, ctl) {
      const id = Number(message.messageId);
      if (!Number.isSafeInteger(id)) {
        return skipped("this message has no id Telegram can read");
      }
      try {
        await api.call(
          "deleteMessage",
          { chat_id: message.conversation.conversationId, message_id: id },
          acceptedSchema,
          ctl.signal
        );
        return { mode: "native" };
      } catch (cause) {
        if (
          cause instanceof BotApiError &&
          (cause.refusal === "cannot_delete" ||
            cause.refusal === "message_missing")
        ) {
          // Past 48 hours, or already gone. The core is told it did not happen.
          return skipped("Telegram would not delete this message");
        }
        throw cause;
      }
    },

    // Several of ours at once, as forgetting asks (BD10), within 48 hours: one at a time, so each
    // counted as taken back is one Telegram said it deleted (FGT10). Its bulk call answers true even
    // where it skipped an id it could not delete, so a count from it was never proven. One refused
    // costs the others nothing; one that cannot be asked (stopped, unreachable) ends the run, and
    // it and those after it are counted as kept, with those already taken still counted.
    async unsendMany(conversation, messageIds, ctl) {
      const chat = conversation.conversationId;
      const asked = [...new Set(messageIds)];
      const ids = asked
        .map(Number)
        .filter((id) => Number.isSafeInteger(id) && id > 0);
      const taken: string[] = [];
      let kept = asked.length - ids.length;
      /* oxlint-disable eslint/no-await-in-loop -- One at a time, each answered before the next. */
      for (const [at, id] of ids.entries()) {
        try {
          await api.call(
            "deleteMessage",
            { chat_id: chat, message_id: id },
            acceptedSchema,
            ctl.signal
          );
          taken.push(String(id));
        } catch (failure) {
          if (
            failure instanceof BotApiError &&
            failure.kind === "bad_request"
          ) {
            // Past 48 hours, gone already, or not ours to delete: still on their screen, or never was.
            kept += 1;
            continue;
          }
          kept += ids.length - at;
          break;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return { unsent: taken.length, kept, taken };
    },

    // A topic in their private chat with the bot, named for the errand (BD5). Only where BotFather
    // has topics on; elsewhere it says so and the errand stays in the main thread.
    async openThread(conversation, title, ctl) {
      if (!isDirect(conversation) || !(await topicsOn())) {
        return { outcome: skipped("this chat has no topics") };
      }
      const chat = conversation.conversationId;
      const name = Array.from(
        new Intl.Segmenter().segment(title.replaceAll(/\s+/gu, " ").trim()),
        ({ segment }) => segment
      )
        .slice(0, 128)
        .join("");
      if (name === "") return { outcome: skipped("a topic needs a name") };
      try {
        const topic = await paced(chat, chatGapMs, ctl, () =>
          api.call(
            "createForumTopic",
            { chat_id: chat, name },
            z.looseObject({ message_thread_id: z.number().int() }),
            ctl.signal
          )
        );
        if (!("message_thread_id" in topic)) return { outcome: topic };
        const threadId = String(topic.message_thread_id);
        const named = await username(AbortSignal.timeout(3000)).catch(
          () => undefined
        );
        return {
          outcome: { mode: "native", id: threadId },
          threadId,
          link:
            named === undefined
              ? undefined
              : `https://t.me/${named}/${threadId}`,
        };
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "forbidden") {
          return { outcome: { mode: "blocked", reason: "opt_out" } };
        }
        if (cause instanceof BotApiError && cause.kind === "bad_request") {
          return { outcome: skipped("Telegram would not open a topic here") };
        }
        throw cause;
      }
    },

    async renameThread(conversation, threadId, title, ctl) {
      const id = Number(threadId);
      if (!isDirect(conversation) || !Number.isSafeInteger(id)) {
        return skipped("this chat has no such topic");
      }
      const chat = conversation.conversationId;
      try {
        const result = await paced(chat, chatGapMs, ctl, () =>
          api.call(
            "editForumTopic",
            {
              chat_id: chat,
              message_thread_id: id,
              name: title.replaceAll(/\s+/gu, " ").trim().slice(0, 128),
            },
            doneSchema,
            ctl.signal
          )
        );
        return result === true ? { mode: "native", id: threadId } : result;
      } catch (cause) {
        if (
          cause instanceof BotApiError &&
          (cause.kind === "bad_request" || cause.kind === "forbidden")
        ) {
          return skipped("Telegram would not rename this topic");
        }
        throw cause;
      }
    },

    // WhatsApp's click-to-chat with the words filled in, as a button they tap and send themselves
    // (BD9). Only WhatsApp's: a text message's link is core's `replyLink`.
    draftLink(_conversation, draft) {
      if (draft.text.trim() === "") return Promise.resolve(undefined);
      const digits = waDigits(draft.to);
      if (draft.to !== undefined && digits === undefined) {
        return Promise.resolve(undefined);
      }
      const link = `https://wa.me/${digits ?? ""}?text=${encodeURIComponent(draft.text)}`;
      return Promise.resolve(
        link.length <= maxButtonUrlChars ? link : undefined
      );
    },

    // Walking to a point in Google Maps, which opens its app on either phone or its page (LOC4).
    placeLink(_conversation, point) {
      const destination = `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
      return Promise.resolve(
        `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=walking`
      );
    },

    initiate(target, intent, ctl) {
      if (!intent.text) return Promise.resolve(skipped("nothing to say"));
      const conversation = {
        channel: target.channel,
        conversationId: target.address,
      };
      const text = intent.text;
      return lanes.exclusive(target.address, () =>
        once(`${target.address}:${intent.idempotencyKey}`, () =>
          sayOne(conversation, text, {}, ctl)
        )
      );
    },

    async reachLink(ctl) {
      const named = await username(ctl.signal);
      return named ? `https://t.me/${named}` : undefined;
    },

    // The bot's Main Mini App opened in their chat with a start parameter, which Telegram hands the
    // page inside the opening it signs (`start_param` in `initData`), so the page proves which
    // account opened it (SXSY4-3). Only where BotFather has one set (`has_main_web_app`); a start
    // parameter is Telegram's own alphabet, at most 512 characters. Compact: one short step.
    async appLink(payload, ctl) {
      if (!startAppPayload.test(payload)) return undefined;
      if (!(await mainAppOn(ctl.signal))) return undefined;
      const named = await username(ctl.signal).catch(() => undefined);
      return named
        ? `https://t.me/${named}?startapp=${payload}&mode=compact`
        : undefined;
    },

    shareLink: telegramShareLink,

    async leaveGroup(conversation, ctl) {
      if (isDirect(conversation)) return false;
      try {
        await api.call(
          "leaveChat",
          { chat_id: conversation.conversationId },
          acceptedSchema,
          ctl.signal
        );
        return true;
      } catch (cause) {
        // Already out of it, or it is gone: either way the bot is not there.
        if (
          cause instanceof BotApiError &&
          (cause.kind === "forbidden" || cause.kind === "bad_request")
        ) {
          return true;
        }
        throw cause;
      }
    },

    async askPoll(conversation, poll, ctl) {
      if (isDirect(conversation)) {
        return { outcome: skipped("a poll here goes to a group") };
      }
      const earlier = sentPolls.get(poll.idempotencyKey);
      if (earlier) return earlier;
      const closeAt =
        poll.closesAt === undefined
          ? undefined
          : Math.floor(poll.closesAt / 1000);
      const closeIn =
        closeAt === undefined
          ? undefined
          : closeAt - Math.floor(deps.now() / 1000);
      const keyboard =
        poll.buttons === undefined
          ? undefined
          : inlineKeyboard([], poll.buttons, false);
      const closesItself =
        closeIn !== undefined &&
        closeIn >= pollCloseMinS &&
        closeIn <= pollCloseMaxS;
      // What is undefined is left off the wire.
      const params: BotApiParams = {
        chat_id: conversation.conversationId,
        question: poll.question,
        options: poll.options.map((text) => ({ text })),
        is_anonymous: poll.anonymous,
        allows_multiple_answers: poll.multiple,
        close_date: closesItself ? closeAt : undefined,
        hide_results_until_closes: poll.hideResults === true ? true : undefined,
        description: poll.description?.slice(0, pollDescriptionChars),
        reply_markup: keyboard,
      };
      const send = (attempt: BotApiParams) =>
        paced(conversation.conversationId, groupGapMs, ctl, () =>
          api.call("sendPoll", attempt, sentPollSchema, ctl.signal)
        );
      try {
        let result: z.infer<typeof sentPollSchema> | Outcome;
        try {
          result = await send(params);
        } catch (cause) {
          // A server older than the poll's newer fields still takes the poll without them.
          if (
            !(cause instanceof BotApiError) ||
            cause.kind !== "bad_request" ||
            (params.description === undefined &&
              params.hide_results_until_closes === undefined)
          ) {
            throw cause;
          }
          const {
            description: _description,
            hide_results_until_closes: _hidden,
            ...plain
          } = params;
          result = await send(plain);
        }
        if (!("message_id" in result)) return { outcome: result };
        const sent = {
          outcome: { mode: "native", id: String(result.message_id) } as const,
          pollId: result.poll.id,
        };
        if (sentPolls.size >= deliveredKept) {
          const oldest = sentPolls.keys().next().value;
          if (oldest !== undefined) sentPolls.delete(oldest);
        }
        sentPolls.set(poll.idempotencyKey, sent);
        return sent;
      } catch (cause) {
        if (cause instanceof BotApiError && cause.kind === "forbidden") {
          return { outcome: { mode: "blocked", reason: "opt_out" } };
        }
        if (cause instanceof BotApiError && cause.kind === "bad_request") {
          return { outcome: skipped("Telegram would not take this poll") };
        }
        throw cause;
      }
    },

    async stopPoll(message, ctl) {
      try {
        const poll = await api.call(
          "stopPoll",
          {
            chat_id: message.conversation.conversationId,
            message_id: Number(message.messageId),
            // Its buttons go with it: an ended poll has nothing left to end.
            reply_markup: noKeyboard(),
          },
          pollSchema,
          ctl.signal
        );
        return {
          pollId: poll.id,
          counts: poll.options.map((option) => Math.max(0, option.voter_count)),
          voters: Math.max(0, poll.total_voter_count),
          closed: true,
        };
      } catch (cause) {
        // Closed already, or gone: the caller keeps the last counts it had.
        if (
          cause instanceof BotApiError &&
          (cause.kind === "bad_request" || cause.kind === "forbidden")
        ) {
          return undefined;
        }
        throw cause;
      }
    },

    async sayPrivately(conversation, to, text, options, ctl) {
      if (isDirect(conversation)) {
        return skipped("a private chat is private already");
      }
      const receiver = Number(to.senderId);
      if (!Number.isSafeInteger(receiver) || receiver <= 0) {
        return skipped("nobody to show it to");
      }
      const keyboard = inlineKeyboard([], options.buttons, false);
      return once(options.idempotencyKey, async () => {
        try {
          await paced(conversation.conversationId, groupGapMs, ctl, () =>
            api.call(
              "sendMessage",
              {
                chat_id: conversation.conversationId,
                text: text.slice(0, maxTextChars),
                link_preview_options: { is_disabled: true },
                // Shown to them alone: as the answer to their tap where there is one, which is
                // the one way a bot that is no admin there may do it (Bot API 10.2 and 10.3).
                ephemeral_message_parameters:
                  to.tapId === undefined
                    ? { receiver_user_id: receiver }
                    : {
                        receiver_user_id: receiver,
                        callback_query_id: to.tapId,
                      },
                reply_markup: keyboard,
              },
              sentPrivatelySchema,
              ctl.signal
            )
          );
          return { mode: "native" };
        } catch (cause) {
          if (
            cause instanceof BotApiError &&
            (cause.kind === "bad_request" || cause.kind === "forbidden")
          ) {
            return skipped("Telegram would not show it to them alone");
          }
          throw cause;
        }
      });
    },

    async fetchAttachment(_conversation, attachment, ctl) {
      try {
        const file = await api.call(
          "getFile",
          { file_id: attachment.reference },
          fileSchema,
          ctl.signal
        );
        // Telegram has no path for a file past what a bot may download.
        if (!file.file_path) return undefined;
        const bytes = await api.download(
          file.file_path,
          downloadLimit,
          ctl.signal
        );
        return {
          bytes,
          mediaType: attachment.mediaType,
          name: attachment.name,
        };
      } catch (cause) {
        if (
          cause instanceof BotApiError &&
          (cause.refusal === "file_too_big" ||
            cause.refusal === "file_missing" ||
            cause.kind === "too_large")
        ) {
          return undefined;
        }
        throw cause;
      }
    },

    // Webhooks are the only source of events on a server. Long polling for local
    // development forwards each update into the same route, with the same secret.
    onEvent: () => Promise.resolve(),

    async receiveWebhook(webhook: InboundWebhook): Promise<WebhookReceipt> {
      const secret = deps.env.TELEGRAM_WEBHOOK_SECRET_TOKEN;
      const given = webhook.headers[secretHeader];
      if (!secret || !given || !secretsMatch(secret, given)) {
        return { outcome: "rejected", status: 401 };
      }
      // Nothing in the body is read before the secret has passed.
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder().decode(webhook.body));
      } catch {
        return { outcome: "rejected", status: 400 };
      }
      const envelope = updateIdSchema.safeParse(json);
      if (!envelope.success) {
        return { outcome: "rejected", status: 400 };
      }
      // Only once the secret has passed, so nobody without it can make the bot call out.
      warmAfterGap();
      const { events, tapId } = parseUpdate(
        envelope.data,
        namesSomeoneInGroup(envelope.data)
          ? await self()
          : { id: ownId, username: ownUsername }
      );
      if (tapId !== undefined) {
        // The tap's spinner should stop whatever the tap goes on to mean, and nothing
        // that follows waits for it. A second answer to a retried update does no harm.
        void api
          .call(
            "answerCallbackQuery",
            { callback_query_id: tapId },
            acceptedSchema,
            AbortSignal.timeout(5000)
          )
          .catch(() => undefined);
      }
      return { outcome: "accepted", events };
    },
  };
}

/** A bot token is `<bot id>:<secret>`. Only the id is read, and nothing is logged. */
function botIdOf(token: string | undefined) {
  const id = Number(token?.split(":", 1)[0]);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
