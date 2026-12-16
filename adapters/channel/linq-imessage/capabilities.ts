/**
 * What a Linq conversation can do, which depends on what carries it. The same chat can
 * be iMessage, RCS or SMS, and the table here is Linq's protocol page at
 * docs.linqapp.com/channel/imessage/guides/messaging/protocol-selection, read 2026-11-04.
 */
import type {
  ChannelTransport,
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";

export type LinqTransport = Extract<
  ChannelTransport,
  "imessage" | "rcs" | "sms"
>;

/** Handed out with each inbound event, so any replica can send with no shared state. */
export interface LinqHint {
  readonly transport: LinqTransport;
  readonly group: boolean;
  /** Our own line, for its reputation. Absent when it was not in the event. */
  readonly line?: string | undefined;
}

export function encodeHint(hint: LinqHint) {
  return [hint.transport, hint.group ? "group" : "dm", hint.line ?? ""].join(
    "|"
  );
}

/** A hint it cannot read gets what every transport can do, which is plain text. */
export function hintOf(conversation: ConversationRef): LinqHint {
  const [transport, kind, line] = (conversation.deliveryHint ?? "").split("|");
  return {
    transport:
      transport === "imessage" || transport === "rcs" ? transport : "sms",
    group: kind !== "dm",
    line: line === "" ? undefined : line,
  };
}

/** Linq's own limit for a pre-uploaded file. */
export const maxUploadBytes = 100 * 1024 * 1024;
/** How long one typing call shows, and how often Linq says to call it again. */
const typingTtlMs = 85_000;
export const typingRefreshMs = 60_000;
/** Linq's edit window and its limit on edits, for a message we sent. */
export const editWindowMs = 15 * 60 * 1000;
const maxEdits = 5;

/** What a voice memo can be made from, the types Linq itself lists. */
export const voiceMemoFormats: readonly string[] = [
  "audio/x-m4a",
  "audio/mp4",
  "audio/mpeg",
  "audio/aac",
  "audio/x-caf",
  "audio/x-wav",
  "audio/wav",
  "audio/x-aiff",
  "audio/aiff",
  "audio/amr",
];

const nativeMedia = {
  out: "native",
  in: "native",
  maxBytes: maxUploadBytes,
} as const;
const limitedMedia = { ...nativeMedia, out: "emulated" } as const;
const noMedia = { out: "none", in: "none" } as const;
/**
 * A GIF goes as image/gif, which Linq takes. Its docs do not say the phone plays it, so this says
 * no more than emulated until a phone has shown it moving (decision MCH4).
 */
const gifAsPicture = { ...nativeMedia, out: "emulated" } as const;
/**
 * Linq refuses WebP and OGG outright, so the core turns them into PNG and M4A first (MCH3).
 * Nothing else here is converted.
 */
const linqConversions = {
  "image/webp": "image/png",
  "audio/ogg": "audio/mp4",
} as const;

const imessage = {
  reaction: {
    out: "native",
    in: "native",
    arbitraryEmoji: true,
    remove: true,
    maxPerMessage: 1,
  },
  typing: {
    out: "native",
    in: "none",
    ttlMs: typingTtlMs,
    refreshMs: typingRefreshMs,
  },
  read: { out: "native", in: "none", groups: false },
  threadedReply: "native",
  media: {
    image: nativeMedia,
    video: nativeMedia,
    document: nativeMedia,
    audio: nativeMedia,
    animation: gifAsPicture,
  },
  convertBefore: linqConversions,
  voiceNote: {
    out: "native",
    in: "native",
    formats: voiceMemoFormats,
    maxBytesForInline: maxUploadBytes,
  },
  edit: { support: "native", windowMs: editWindowMs, maxEdits },
  // A picture cannot change in place, nothing can be pinned, and no message carries buttons:
  // a link goes as its own message, so the phone draws its preview (LM1, LM4).
  editMedia: "none",
  pin: "none",
  buttons: {
    url: "emulated",
    app: "emulated",
    copy: "emulated",
    callback: "none",
  },
  thumbnail: "none",
  unsend: { support: "none" },
  draftStream: "none",
  choices: { support: "emulated" },
  // iMessage's screen effects, one a message: confetti on good news only (BD8).
  effect: "native",
  contactCard: "none",
  location: { share: "none", request: "none", live: "none" },
  // Linq's groups get a note and nothing else at launch, so no poll and no line for one person in
  // a room: 8D's vote is asked in words where a channel has no poll of its own (GR8, GR10).
  group: { member: false, polls: "none", privateLine: "none" },
  delivery: { sent: true, delivered: true, read: true, played: false },
  secureHandoff: "link",
  transport: "imessage",
  // A previewed address goes as a link part, a message of its own (`segmentsOf` in port.ts; CBK17).
  linkPreview: "own_message",
} as const satisfies ConversationCapabilities;

const rcs = {
  ...imessage,
  // The six tapbacks reach an Android phone. A custom emoji is an iMessage thing.
  reaction: { ...imessage.reaction, arbitraryEmoji: false },
  typing: { out: "none", in: "none" },
  threadedReply: "none",
  media: {
    image: nativeMedia,
    video: nativeMedia,
    document: limitedMedia,
    audio: nativeMedia,
    animation: gifAsPicture,
  },
  voiceNote: {
    out: "emulated",
    in: "native",
    formats: voiceMemoFormats,
  },
  edit: { support: "emulated" },
  // Effects are an iMessage thing, and RCS drops them without a word.
  effect: "none",
  transport: "rcs",
} as const satisfies ConversationCapabilities;

const sms = {
  ...imessage,
  reaction: { out: "none", in: "none", arbitraryEmoji: false, remove: false },
  typing: { out: "none", in: "none" },
  read: { out: "none", in: "none", groups: false },
  threadedReply: "none",
  media: {
    image: nativeMedia,
    video: nativeMedia,
    document: noMedia,
    audio: noMedia,
    animation: gifAsPicture,
  },
  voiceNote: { out: "none", in: "none" },
  edit: { support: "emulated" },
  effect: "none",
  delivery: { sent: true, delivered: false, read: false, played: false },
  transport: "sms",
  // SMS sends every address inside its text, with no card (SG3).
  linkPreview: "none",
} as const satisfies ConversationCapabilities;

const byTransport = { imessage, rcs, sms } as const;

/** Group chats get a note and nothing else at launch, so nothing else is on offer there. */
export function capabilitiesFor(hint: LinqHint): ConversationCapabilities {
  const base = byTransport[hint.transport];
  if (!hint.group) return base;
  return {
    ...base,
    reaction: { ...base.reaction, out: "none" },
    typing: { out: "none", in: "none" },
    read: { out: "none", in: "none", groups: false },
    threadedReply: "none",
    effect: "none",
  };
}

export type Tapback =
  | "love"
  | "like"
  | "dislike"
  | "laugh"
  | "emphasize"
  | "question";

/** The six native tapbacks, by the emoji the core asks for them with. */
export const tapbackByEmoji: ReadonlyMap<string, Tapback> = new Map([
  ["❤️", "love"],
  ["❤", "love"],
  ["👍", "like"],
  ["👎", "dislike"],
  ["😂", "laugh"],
  ["‼️", "emphasize"],
  ["‼", "emphasize"],
  ["❓", "question"],
  ["❔", "question"],
]);

/** What comes back from a person's tapback, in the same neutral terms. */
export const emojiByTapback: ReadonlyMap<string, string> = new Map<
  Tapback,
  string
>([
  ["love", "❤️"],
  ["like", "👍"],
  ["dislike", "👎"],
  ["laugh", "😂"],
  ["emphasize", "‼️"],
  ["question", "❓"],
]);

/** The tones triage can ask for, and the two more that are only ever asked for by name. */
/**
 * What says a message landed, or what it is about, as a custom emoji on iMessage. The six
 * tapbacks have nothing for these and none means this, so RCS gets nothing rather than a wrong one.
 */
export const workEmojiByTone: ReadonlyMap<string, string> = new Map([
  ["looking", "👀"],
  ["listening", "👂"],
  ["flight", "✈️"],
  ["reminder", "⏰"],
  ["data", "🔍"],
  ["job", "💼"],
  ["done", "✅"],
]);

export const tapbackByTone: ReadonlyMap<string, Tapback> = new Map([
  ["like", "like"],
  ["love", "love"],
  // The heart is what a person puts on a thank-you (decision WV6).
  ["thanks", "love"],
  ["laugh", "laugh"],
  ["emphasize", "emphasize"],
  ["dislike", "dislike"],
  ["question", "question"],
]);

/**
 * The tones the six tapbacks have nothing for. iMessage can say them as one custom emoji.
 * Elsewhere it comes down to the tapback a person would use instead, and the outcome says so.
 */
export const customByTone: ReadonlyMap<
  string,
  { readonly emoji: string; readonly nearest: Tapback }
> = new Map([
  ["celebrate", { emoji: "🎉", nearest: "love" }],
  ["sad", { emoji: "😢", nearest: "love" }],
  // A broken heart on grave news (decision SXSF-6); the heart tapback where none can go.
  ["grief", { emoji: "💔", nearest: "love" }],
]);
