/**
 * The core asks for intents, never platform calls. Capabilities are per
 * conversation. Every send returns how it landed, and `skipped` is never an
 * error, because silence is a valid outcome.
 */
import { z } from "zod";
import type { ChannelId } from "../control-plane/types";
import { PortError } from "./common";
import type { Ctl } from "./common";

export type Support = "native" | "emulated" | "none";

/** How a channel carries one kind of file, and the most it takes. */
export interface MediaSupport {
  readonly out: Support;
  readonly in: Support;
  readonly maxBytes?: number;
}

/**
 * The richer kinds a channel may also carry (decision MCH1): a GIF or silent clip that plays by
 * itself and loops (`animation`), a sticker, and a round video note. Absent means none, and a file
 * asked to go as one goes as the nearest honest thing instead.
 */
export type RichMediaKind = "animation" | "sticker" | "videoNote";

/** What a channel may need a file turned into before it takes it (MCH3). */
export type ConvertibleType = "image/webp" | "audio/ogg" | "image/gif";
export type ConvertTarget = "image/png" | "audio/mp4" | "video/mp4";

/**
 * What actually carried a message. One channel can degrade per recipient, and it
 * matters: SMS senders are spoofable, so SMS never proves who someone is.
 */
export type ChannelTransport =
  | "imessage"
  | "rcs"
  | "sms"
  | "amb"
  | "telegram"
  | "telegram_business"
  | "whatsapp"
  | "simulator";

export interface ConversationRef {
  readonly channel: ChannelId;
  readonly conversationId: string;
  /**
   * Opaque routing data the adapter handed out with the inbound event and needs
   * back on every send, so a send can run on any replica with no shared state.
   */
  readonly deliveryHint?: string | undefined;
  /**
   * A topic inside this conversation, where a channel has them (Telegram's topics in a private
   * chat, decision BD5). A send to this ref goes into that topic, and an inbound message from one
   * names it. Left out, the main thread.
   */
  readonly threadId?: string | undefined;
}

export interface MessageRef {
  readonly conversation: ConversationRef;
  readonly messageId: string;
}

export interface ChannelAddress {
  readonly channel: ChannelId;
  readonly address: string;
}

/**
 * What this deployment's own records say about a conversation. A provider cannot say
 * whether a turn is still running, and its history can come back empty, so any replica
 * asks here instead of holding state of its own.
 */
export interface ConversationActivity {
  /** Epoch ms of the last message that reached this person from us. */
  readonly lastOutboundAt?: number | undefined;
  /** A turn is still running here, on some replica. */
  readonly turnOpen: boolean;
  readonly inboundLastDay: number;
  readonly outboundLastDay: number;
}

/**
 * What a provider asks of the way in. The adapter that knows the provider states it, so
 * nothing above a port has to name one. Absent, a channel asks nothing special.
 */
export interface ChannelEntry {
  /** Its terms ask for an active tap before anything a person writes reaches an AI. */
  readonly consentFirst: boolean;
  /**
   * How a number gets proved here. `sender` means the address they wrote from is the only
   * evidence there can be, so asking for more would be a lie. `asked` means they can share it.
   */
  readonly numberProof: "sender" | "asked";
  /** Its owner limits what an agent may do, by market or by recipient. */
  readonly lanes: boolean;
  /** A phone can send a reaction here as words, such as `Liked "dinner at 8"`. */
  readonly tapbacksAsText?: boolean | undefined;
  /**
   * The most characters a question's words can hold with its button on them, where that is fewer
   * than a message holds (WhatsApp's 1,024). Two parts of one step on the way in go as one message
   * only within it (decision OBM2). Absent, a message's own length is the bound.
   */
  readonly askChars?: number | undefined;
}

export interface ConversationCapabilities {
  readonly reaction: {
    readonly out: Support;
    readonly in: Support;
    readonly arbitraryEmoji: boolean;
    readonly remove: boolean;
    readonly maxPerMessage?: number;
  };
  readonly typing: {
    readonly out: Support;
    readonly in: Support;
    readonly ttlMs?: number;
    readonly refreshMs?: number;
    readonly requiresInboundId?: boolean;
    /** Showing it also marks the message read, so there is no second call to make. */
    readonly marksRead?: boolean;
  };
  readonly read: {
    readonly out: Support;
    readonly in: Support;
    readonly groups: boolean;
  };
  readonly threadedReply: Support;
  readonly media: Readonly<
    Record<"image" | "video" | "document" | "audio", MediaSupport>
  > &
    Readonly<Partial<Record<RichMediaKind, MediaSupport>>>;
  /**
   * A file this channel refuses in one form and takes in another, so the core converts it before
   * it goes (decision MCH3): iMessage takes no WebP or OGG, WhatsApp no GIF. Absent means none.
   */
  readonly convertBefore?:
    | Readonly<Partial<Record<ConvertibleType, ConvertTarget>>>
    | undefined;
  readonly voiceNote: {
    readonly out: Support;
    readonly in: Support;
    readonly formats?: readonly string[];
    readonly maxBytesForInline?: number;
    /** A voice note shows `SendFileOptions.caption` under it. Left out, it does not. */
    readonly captions?: boolean;
  };
  readonly edit: {
    readonly support: Support;
    readonly windowMs?: number;
    readonly maxEdits?: number;
    /** The least time between two edits of one message, where the provider sets one. */
    readonly minGapMs?: number;
  };
  /**
   * A picture we sent can be swapped for another in place (`editMedia`), its caption and buttons
   * with it. Absent where a channel cannot, and its caller sends a new picture instead (LM2).
   */
  readonly editMedia: Support;
  /** A message we sent can be pinned to the top of the chat (`pin`, `unpin`) (LM3). */
  readonly pin: Support;
  /** Buttons under a message, by kind (`Button`, LM1). `none` where the channel draws none. */
  readonly buttons: {
    readonly url: Support;
    /** Opens inside the channel's own app, in a private chat only (a Telegram Mini App). */
    readonly app: Support;
    readonly copy: Support;
    readonly callback: Support;
    readonly maxPerMessage?: number;
  };
  /** A document can carry a small picture of itself, which the chat shows in place of an icon. */
  readonly thumbnail: Support;
  readonly unsend: { readonly support: Support; readonly windowMs?: number };
  /**
   * A placeholder that says it is thinking, with a stop the person can press (`showWorking` with
   * `thinking`, and `generation.stopped` when they press it). Never a model's words (BD6).
   */
  readonly draftStream: Support;
  readonly choices: { readonly support: Support; readonly maxOptions?: number };
  readonly effect: Support;
  readonly contactCard: "native" | "vcard" | "none";
  /**
   * `share`: a location someone sends is read. `request`: we can ask for one with a button.
   * `live`: a location shared live is read as one share, its moves kept apart from words (LM8).
   */
  readonly location: {
    readonly share: Support;
    readonly request: Support;
    readonly live: Support;
  };
  readonly group: {
    readonly member: boolean;
    readonly maxParticipants?: number;
    /** The channel's own vote in a group (`askPoll`, `stopPoll`, `poll.update`, GR8). */
    readonly polls?: Support | undefined;
    /**
     * A line in a group that only one person in it sees (`sayPrivately`, GR10). Telegram's needs
     * that person's tap a moment before, unless the bot is an admin there.
     */
    readonly privateLine?: Support | undefined;
  };
  readonly delivery: {
    readonly sent: boolean;
    readonly delivered: boolean;
    readonly read: boolean;
    readonly played: boolean;
  };
  readonly secureHandoff: "miniapp" | "auth_card" | "link" | "none";
  readonly transport: ChannelTransport;
  /**
   * Topics inside a direct chat (`openThread`, `ConversationRef.threadId`), where the channel has
   * them and the bot has them on (BD5). Absent means none.
   */
  readonly threads?: Support | undefined;
  /**
   * How a link's preview card arrives (CBK17): `own_message` where a previewed link goes as a
   * message of its own, so text, card and text are three (Linq's link part on iMessage and RCS);
   * `none` where none is drawn. Absent where the card rides on the words' own message (Telegram).
   */
  readonly linkPreview?: "own_message" | "none" | undefined;
}

/**
 * A link that opens the person's own app with these words ready for them to send, to this number
 * where one is given (decision BD9): WhatsApp's click-to-chat, whose address only an adapter may
 * name. A text message's or an email's link names no host and is `replyLink`'s, in core. Nothing is
 * sent by us; they press send themselves.
 */
export interface DraftLinkRequest {
  readonly app: "whatsapp";
  /** E.164, when the words are for one person. Left out, they pick who in their own app. */
  readonly to?: string | undefined;
  readonly text: string;
}

/** What a topic opened as (BD5). */
export interface OpenedThread {
  readonly outcome: Outcome;
  /** The topic's own id, which every send into it carries. */
  readonly threadId?: string | undefined;
  /** An address that opens it, where the channel has one, for a button in the main thread. */
  readonly link?: string | undefined;
}

/** What a few of our own messages taken back came to (BD10). */
export interface UnsentMany {
  readonly unsent: number;
  /** Too old, gone already, or refused: still on their screen as far as we know. */
  readonly kept: number;
  /** The ids counted in `unsent`, each one the channel said it took back (FGT10). */
  readonly taken?: readonly string[] | undefined;
}

export interface ConversationPolicy {
  /** False when a messaging window is closed, the user opted out, or the line is unhealthy. */
  readonly canSendFreeform: boolean;
  readonly canInitiate: "yes" | "template_only" | "invitation_only" | "no";
  readonly windowClosesAt?: string;
  readonly marketLane?: "general_purpose" | "support_only";
  readonly budget: {
    readonly consecutiveOutboundLeft?: number;
    readonly minGapMs?: number;
    readonly costPerMessageUsd?: number;
    readonly newConversationsLeftToday?: number;
    /**
     * The most separate messages one turn should send here, where each one costs (decision RBC1).
     * A status line or an early first bubble goes only while it leaves room for the answer, and a
     * job's hand-back or a line held for the window rides with the answer as one message. What has
     * to be said (a disclosure, a safety line, an approval ask with its buttons) is never held to
     * it. Unset, a turn sends as it always has: Telegram and iMessage state none.
     */
    readonly mostSendsPerTurn?: number;
  };
  readonly lineHealth?: "healthy" | "at_risk" | "critical" | "flagged";
  readonly quietHours?: boolean;
}

/**
 * Stated by the adapter, so what we tell users is generated from what runs. Whether a
 * vendor may train on a message is not here: that is the declaration's to say, in one place.
 */
export interface ChannelDataPath {
  readonly relay: readonly string[];
  readonly atRestRegion?: string;
  readonly inUseOutsideRegionMaxMs?: number;
  readonly relayRetention: string;
}

/** How a send landed. The core never assumes. */
export type Outcome =
  | { readonly mode: "native"; readonly id?: string }
  | {
      readonly mode: "degraded";
      readonly as: string;
      readonly id?: string;
      readonly reason: string;
    }
  | { readonly mode: "skipped"; readonly reason: string }
  | {
      readonly mode: "blocked";
      readonly reason:
        | "window"
        | "market"
        | "opt_out"
        | "line_flagged"
        | "streak"
        | "rate"
        | "policy";
      readonly retryAfter?: string;
    };

/**
 * What an album's send did, with every message it went as (FGT8): each picture of a Telegram album
 * is a message of its own, so a forget of what the pictures show can take each back by its id.
 */
export type AlbumOutcome = Outcome & {
  readonly ids?: readonly string[] | undefined;
};

/** Whether what was sent reached them. `skipped` is fine for a courtesy, and no use here. */
export function everyBubbleLanded(outcomes: readonly Outcome[]) {
  return (
    outcomes.length > 0 &&
    outcomes.every(({ mode }) => mode === "native" || mode === "degraded")
  );
}

/** Why a send threw, as a closed code (OR-RESULTS-ONCE, decision RW1). */
export const sendFailureClasses = [
  "server",
  "unreachable",
  "rate",
  "forbidden",
  "bad_request",
  "too_large",
  "other",
] as const;
export type SendFailureClass = (typeof sendFailureClasses)[number];

/**
 * Whether a send that failed may have reached the person anyway: `not_sent` when it provably never
 * reached the provider (a refused connection, a failed name lookup, a refusal the provider answered
 * with), `unknown` when it may have landed (a reset or a timeout after the request was written, a
 * server error). An adapter that cannot tell says `unknown`.
 */
export type SendLanding = "not_sent" | "unknown";

/**
 * Codes of a failure that happened before any byte of the request was written: no connection, no
 * address for the name, no handshake. Undici's (VENDOR), pinned on the installed version by
 * `adapters/channel/telegram/tests/landing.test.ts`. Anything not here, a reset or a closed socket
 * included, may have landed.
 */
const neverWritten: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_NONAME",
  "EAI_FAIL",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);
/** A system call that only ever runs before a request is written. */
const beforeWriting: ReadonlySet<string> = new Set(["connect", "getaddrinfo"]);

/** The two closed fields a system error carries, read and nothing else of it. */
const systemFailure = z
  .object({
    code: z.string().optional().catch(undefined),
    syscall: z.string().optional().catch(undefined),
  })
  .catch({});

/**
 * Whether a request that threw on the wire had been written (RW1, LAH7), the one reading every
 * channel adapter uses: read off its causes' code and system call, three causes deep at most. A cause
 * can quote the URL, and a URL can hold a token, so nothing else of it is read, and nothing is kept.
 */
export function landingOfThrow(cause: unknown): SendLanding {
  let current: unknown = cause;
  for (let depth = 0; depth < 3 && current instanceof Error; depth += 1) {
    const { code, syscall } = systemFailure.parse(current);
    if (code !== undefined && neverWritten.has(code)) return "not_sent";
    if (syscall !== undefined && beforeWriting.has(syscall)) return "not_sent";
    current = current.cause;
  }
  return "unknown";
}

/** A send that threw, read as codes, whichever adapter threw it. */
export interface SendFailure {
  readonly failure: SendFailureClass;
  readonly landing: SendLanding;
  /**
   * Sending it again under its key cannot say it twice: it never left, or the provider itself takes
   * our key and drops a repeat. Otherwise a resend is the founders' choice to make (RW2).
   */
  readonly resendable: boolean;
  /** Another try could go: a refusal that would hold every time is not. */
  readonly transient: boolean;
  /** One outcome per bubble said before it broke off, in order: those landed, and stay landed. */
  readonly landed: readonly Outcome[];
}

/**
 * A `say` that broke off part way (RW1): the bubbles before it landed, and their outcomes come back
 * with the failure, so a caller that tries again sends only what is still owed. The code and the
 * message are the adapter's own, fixed and free of anything the provider said. A send that landed
 * anything is never handed to another adapter in the chain, which would say those bubbles again.
 */
export class ChannelSendError extends PortError implements SendFailure {
  readonly failure: SendFailureClass;
  readonly landing: SendLanding;
  readonly resendable: boolean;
  readonly transient: boolean;
  readonly landed: readonly Outcome[];

  constructor(
    code: string,
    message: string,
    failure: Omit<SendFailure, "transient"> & {
      readonly transient?: boolean | undefined;
      readonly retryable: boolean;
    }
  ) {
    const anyLanded = failure.landed.some(
      ({ mode }) => mode === "native" || mode === "degraded"
    );
    super(code, message, { retryable: failure.retryable && !anyLanded });
    this.name = "ChannelSendError";
    this.failure = failure.failure;
    this.landing = failure.landing;
    this.resendable = failure.resendable;
    this.transient =
      failure.transient ??
      (failure.failure === "server" ||
        failure.failure === "unreachable" ||
        failure.failure === "rate");
    this.landed = failure.landed;
  }
}

/**
 * The same failure, carrying what of its send had already landed (RW1, LAH7): an adapter whose one
 * send is several requests says so where a later one fails, whatever that one's own landing.
 */
export function afterLanded(
  failed: ChannelSendError,
  landed: readonly Outcome[]
): ChannelSendError {
  if (landed.length === 0) return failed;
  return new ChannelSendError(failed.code, failed.message, {
    failure: failed.failure,
    landing: failed.landing,
    resendable: failed.resendable,
    transient: failed.transient,
    retryable: failed.retryable,
    landed: [...landed, ...failed.landed],
  });
}

/**
 * How a send's throw reads (RW1). An adapter that classes its failures throws a `ChannelSendError`.
 * Anything else is read as cautiously as it can be: it may have landed, so it is not resendable, and
 * it is transient only where its port error says a retry is worth it.
 */
export function sendFailureOf(cause: unknown): SendFailure {
  if (cause instanceof ChannelSendError) return cause;
  return {
    failure: "other",
    landing: "unknown",
    resendable: false,
    transient: cause instanceof PortError && cause.retryable,
    landed: [],
  };
}

export interface Bubble {
  readonly text: string;
}

/**
 * What a button does when tapped (decision LM1). `url` opens an https or `tg://` address outside
 * the chat. `app` opens an https page inside the channel's own app (a Telegram Mini App), and only
 * in a private chat. `copy` puts its value on their clipboard. `callback` comes back as `choice.in`
 * with `optionId` set to its value.
 */
export const buttonKinds = ["url", "app", "copy", "callback"] as const;
export type ButtonKind = (typeof buttonKinds)[number];

/**
 * One button under a message (decision LM1). A button is only ever a faster way to say yes to
 * exactly what it shows: it never carries more than its label says. A channel that cannot draw a
 * kind says so on the outcome and does the nearest honest thing: a link after the words, the value
 * to copy as words, or nothing for a callback (whose words must stand on their own).
 */
export interface Button {
  readonly kind: ButtonKind;
  /** What it says, kept to what fits a phone's width. */
  readonly label: string;
  /**
   * `url` and `app`: the address. `copy`: the words that go on the clipboard. `callback`: what
   * comes back on a tap, `[a-z]:` and printable ASCII after it, such as `t:<task>:<interaction>:<option>`
   * for work (`core/living/keys.ts`). Never anything a model wrote.
   */
  readonly value: string;
  /**
   * `url` and `app`: an address of ours that code minted (a page by its token, a pay link, a watch
   * link), whose preview card a channel may draw (PR6). Left out for a page's or a vendor's address,
   * which a channel's servers would fetch with nobody clicking: those go as words (WV5, finding 1).
   */
  readonly ownLink?: true | undefined;
}

/** Rows of buttons, top to bottom, each row left to right. */
export type ButtonRows = readonly (readonly Button[])[];

/** The limits every channel's buttons are held to, Telegram's being the tightest (LM1). */
export const buttonLimits = {
  /** Telegram's callback data is 64 bytes, and the adapter's own two-byte mark goes with it. */
  callbackBytes: 62,
  copyChars: 256,
  labelChars: 64,
  urlChars: 2048,
} as const;

const callbackValue = /^[a-z]:[\x21-\x7e]+$/u;

/** Whether this is a button any channel could carry. A private chat for `app` is each adapter's. */
export function buttonIsValid(button: Button) {
  const label = button.label.trim();
  if (label === "" || label.length > buttonLimits.labelChars) return false;
  switch (button.kind) {
    case "url":
      return (
        button.value.length <= buttonLimits.urlChars &&
        (/^https:\/\/[^\s]+$/u.test(button.value) ||
          /^tg:\/\/[^\s]+$/u.test(button.value))
      );
    case "app":
      return (
        button.value.length <= buttonLimits.urlChars &&
        /^https:\/\/[^\s]+$/u.test(button.value)
      );
    case "copy":
      return (
        button.value.length >= 1 &&
        button.value.length <= buttonLimits.copyChars
      );
    case "callback":
      return (
        callbackValue.test(button.value) &&
        new TextEncoder().encode(button.value).byteLength <=
          buttonLimits.callbackBytes
      );
    default:
      return false;
  }
}

export interface SayOptions {
  /** Webhooks are at-least-once, so every send carries a stable key. */
  readonly idempotencyKey: string;
  readonly replyTo?: MessageRef;
  /**
   * Buttons under the last bubble (LM1). A channel without a kind does the nearest honest thing and
   * says so on that bubble's outcome.
   */
  readonly buttons?: ButtonRows | undefined;
  /** This answers something `askChoice` left on screen, so that can go away now. */
  readonly dismissPrompt?: boolean;
  /**
   * A line from the door, the one thing still allowed to reach someone outside a
   * channel's lane. Only the door sets it: a market's stack takes it off.
   */
  readonly asDecline?: boolean;
  /**
   * The one address in these bubbles that may show its preview card, which a channel otherwise
   * keeps off. Only `previewAddress` in `core/turn/link-preview.ts` picks it: one a search listed
   * on this turn, exactly, so a provider's fetch of it carries nothing a model wrote (decision WV5).
   */
  readonly linkPreview?: string | undefined;
  /**
   * One celebration on the last bubble, for good news only: a booking confirmed (decision BD8).
   * Telegram's message effect in a private chat, iMessage's confetti. A channel with none sends the
   * words alone, and says nothing about it.
   */
  readonly effect?: "celebrate" | undefined;
  /**
   * It arrives without a sound, for something they read when they look, such as the morning's
   * board (BD2). Where a channel cannot send quietly, it goes as usual.
   */
  readonly quiet?: boolean | undefined;
  /**
   * Told as each bubble lands, with its place and when, so a turn's first bubble is timed as it
   * landed and not as the whole send did (SPEED-CERT, decisions SS2 and B2X4). A channel that
   * answers for a send and not for each bubble leaves it untold, and its caller times the send.
   */
  readonly onLanded?: ((index: number, at: number) => void) | undefined;
  /**
   * Nobody's turn waits on these words: a job's result (RW1). The channel's own answer is waited
   * for as long as a result can afford, not a reply's few seconds, so a provider that is slow to
   * answer leaves a send that landed, not one nobody can know the landing of (decision OWN42).
   */
  readonly unhurried?: true | undefined;
}

export interface OutFile {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** Where what a picture shows can be opened: "Open on decathlon.in" and its address (CD5). */
export interface FileLink {
  readonly label: string;
  /**
   * http or https, a page code read or a vendor gave and never an address a model wrote, cleaned
   * of trackers and anything personal (`shownLink`). Telegram puts it on a button (CD8). A channel
   * that would draw its preview card draws one only for `ownLink` (finding 1, decision A2V1).
   */
  readonly url: string;
  /** An address of ours that code minted (`Button.ownLink`), whose preview card may show. */
  readonly ownLink?: true | undefined;
}

export interface SendFileOptions {
  readonly idempotencyKey: string;
  readonly caption?: string;
  /**
   * The message this file answers, where the channel threads a file under it as it does words: a
   * job's result that rides on its file is on what asked for it (LNM4). Left out, it is on none.
   */
  readonly replyTo?: MessageRef | undefined;
  /**
   * The one address in the caption that may show its preview card, as `SayOptions`' `linkPreview`
   * means it (decision WV5). Every other address in a caption stays in its words, so a provider's
   * fetch never carries an address a model wrote. Nothing sets it yet. `links` are code's (CD8).
   */
  readonly linkPreview?: string | undefined;
  /** Where the same file can be read, for a channel that cannot carry one this big. */
  readonly fallbackUrl?: string;
  /**
   * Where what it shows can be opened, never as a block of addresses in the caption (decision
   * CD5). A channel with buttons puts each on one under the file; one without sends each bare
   * address after it, so the phone can draw its own preview. The same as a `url` button each, one
   * a row, ahead of `buttons` (LM1).
   */
  readonly links?: readonly FileLink[] | undefined;
  /** Buttons under the file, after any `links` (LM1). */
  readonly buttons?: ButtonRows | undefined;
  /**
   * A small picture of a document, shown in place of its icon where a channel has that (LM4): page
   * one of a PDF, or the top of a sheet. A JPEG of at most 200 KB and 320 pixels a side, or the
   * channel leaves it off and still sends the file.
   */
  readonly thumbnail?: OutFile | undefined;
  /**
   * How long a voice note plays, in whole seconds, where the audio said so (CV-8, decision KB8):
   * a channel that shows it draws the note's length before it is downloaded. Left out, none is sent.
   */
  readonly durationSeconds?: number | undefined;
  /**
   * How it should arrive, where the channel has that form (decision MCH1): a looping clip that
   * plays inline, a playable track, a round video note, or a sticker. Left out, the adapter picks
   * from the bytes: a GIF plays inline, MP3 and M4A arrive as a track. A round video note goes only
   * when asked for. A channel without the form sends the nearest honest thing and says so.
   */
  readonly as?: "animation" | "audio" | "video_note" | "sticker" | undefined;
  /** A track's name, shown in a player. A made voice says "(AI voice)" in it (VS3). */
  readonly title?: string | undefined;
  /** Who a track is by, shown in a player. */
  readonly performer?: string | undefined;
  /** A picture's or a clip's size in pixels, where the caller knows it. */
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

/** What goes with a picture swapped in place (LM2). Left out, the caption and buttons go. */
export interface EditMediaOptions {
  readonly caption?: string | undefined;
  readonly buttons?: ButtonRows | undefined;
}

/** What goes with words changed in place (LM1). Left out, the buttons go. */
export interface EditOptions {
  readonly buttons?: ButtonRows | undefined;
  /**
   * Nothing new is sent where the channel refuses the edit: the outcome says `skipped`, so a
   * forget that edits our words out of an answer never sends them again (FGT9).
   */
  readonly inPlaceOnly?: boolean | undefined;
}

export interface ChoiceOption {
  readonly id: string;
  readonly label: string;
  /**
   * The tap shares something the channel itself vouches for, rather than picking an
   * option. A contact comes back as a message carrying `verifiedPhone`, and a location as a
   * message carrying `shared` (decision BD7), never as `choice.in`. A private chat only.
   */
  readonly requests?: "contact" | "location";
}

/**
 * A vote put to a group in the channel's own form (decision GR8): Telegram's native poll. Its words
 * are the person's, or what a model made of their ask, and never anyone else's in the room.
 */
export interface PollRequest {
  /** 1 to 300 characters. */
  readonly question: string;
  /** 2 to 10 answers, each 1 to 100 characters, in the order they show. */
  readonly options: readonly string[];
  /**
   * Nobody's name shows against a vote. The default: votes are other people's, so only counts
   * come back (GR7). Named only when the person asks, and the poll then says so itself.
   */
  readonly anonymous: boolean;
  readonly multiple: boolean;
  /** When it closes, in epoch ms. A channel that closes polls itself does it then. */
  readonly closesAt?: number | undefined;
  /** The counts stay hidden until it closes, where a channel can do that. */
  readonly hideResults?: boolean | undefined;
  /** A line under the question: who asks and where the result goes. */
  readonly description?: string | undefined;
  /** Buttons under the poll, such as the owner's [End it now] (LM1). */
  readonly buttons?: ButtonRows | undefined;
  readonly idempotencyKey: string;
}

/** How a poll stands: counts only, never who voted for what (GR7). */
export interface PollTally {
  /** The channel's own id for the poll, which every `poll.update` names. */
  readonly pollId: string;
  /** Votes for each answer, in the order asked. */
  readonly counts: readonly number[];
  readonly voters: number;
  readonly closed: boolean;
}

/** What `askPoll` answers: how the message landed, and the poll's own id where it did. */
export interface SentPoll {
  readonly outcome: Outcome;
  readonly pollId?: string | undefined;
}

/** Who a private line in a group is for, and the tap it answers where it answers one (GR10). */
export interface PrivateLineTarget {
  /** Their key on this channel, as on their messages. */
  readonly senderId: string;
  /** The provider's handle on a tap of theirs, from `group.tap`, inside its window. */
  readonly tapId?: string | undefined;
}

/**
 * What the person sees while we work. `thinking` is a placeholder that says so, with a stop they
 * can press, where a channel draws one (`draftStream`, decision BD6); elsewhere it is typing.
 */
export type WorkingKind = "typing" | "voice" | "upload" | "thinking";

/**
 * What a reaction says, in neutral terms. Each channel says it its own way, or says on the
 * outcome that it could only come close. The core never picks an emoji for a channel.
 */
export const reactionTones = [
  "like",
  "love",
  "laugh",
  "emphasize",
  "thanks",
  "celebrate",
  "sad",
  /**
   * Grave news in their own life (SV5 as amended by the round-2 diagnosis's x2 fold-in, decision
   * SXSF-6): a broken heart where a channel has one, the heart a person would put where it has
   * none. Code chooses it alone, on grave news, never a model's tone pick.
   */
  "grief",
] as const;

export type ReactionTone = (typeof reactionTones)[number];

/**
 * What goes on a message before there is an answer, so a person knows it landed, or on one whose
 * subject has an emoji of its own. A bounded list, so nothing here is made up on the spot. Each
 * channel says these its own way: where it has no such emoji it comes close or says nothing, and
 * the outcome says which. `looking` needs no model at all on a file or a voice note.
 */
export const workReactions = [
  "looking",
  "listening",
  "flight",
  "reminder",
  "data",
  "job",
  /** A job they asked for is done: it replaces what said it landed (decision WV6). */
  "done",
] as const;

export type WorkReaction = (typeof workReactions)[number];

/** The adapter owns keepalive until `stop` is called. */
export interface WorkingHandle {
  stop(): Promise<void>;
}

/** `browser` is the live view (decision BW11): on Telegram it opens inside the chat as a Mini App. */
export type HandoffPurpose = "oauth" | "payment" | "approval" | "browser";

/**
 * The words beside a link, when the caller has its own from config copy. Left out, the fixed
 * wording below is used.
 */
export interface HandoffWords {
  readonly prompt: string;
  readonly button: string;
}

/**
 * A Mini App's opening, as the page posted it: the raw `initData` string, and whose account the
 * link was sent to. Only the adapter that holds the bot's token can check it.
 */
export interface AppOpenProof {
  readonly channel: ChannelId;
  readonly initData: string;
  /** The person's own id on this channel, the one the link went to. */
  readonly expectedUserId: string;
  /** Epoch ms. */
  readonly now: number;
}

/** Why an opening was refused, as a code. Never what the payload held. */
export type AppOpenVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "malformed" | "bad_signature" | "stale" | "wrong_user";
    };

/** A chat's menu button that opens our app (9D): its words and the https page it opens. */
export interface MenuButton {
  readonly label: string;
  readonly url: string;
}

/** What a person reads beside a link that leaves the chat. It has no product in it. */
export const handoffWording: Readonly<
  Record<HandoffPurpose, { readonly prompt: string; readonly button: string }>
> = {
  oauth: { prompt: "Tap to connect your account.", button: "Connect" },
  payment: { prompt: "Tap to finish paying.", button: "Open checkout" },
  approval: { prompt: "Tap to review this.", button: "Review" },
  browser: { prompt: "Tap to open the browser.", button: "Open browser" },
};

/** The button that opens a longer list of options, on a channel that draws one. */
export const choiceMenuLabel = "Choose";

export interface InitiateIntent {
  /** On a channel that only opens with an approved template, the template's name. */
  readonly purpose: string;
  readonly idempotencyKey: string;
  readonly text?: string;
  /** Which approved translation to send, on a channel where that is a choice. */
  readonly language?: string;
}

export interface InboundAttachment {
  readonly kind: "image" | "video" | "document" | "audio" | "voice";
  readonly mediaType: string;
  /** Opaque to all but the adapter. It can hold a live link, so it is never logged. */
  readonly reference: string;
  readonly bytes?: number;
  /** What the sender's file was called. Never trusted as a path or a type. */
  readonly name?: string | undefined;
  /** The provider deletes the file on the first read, so it can be fetched only once. */
  readonly readOnce?: boolean | undefined;
  /**
   * A smaller copy of the same picture under its own reference, where a provider keeps one.
   * Reading it costs far less, and leaves the file itself unread.
   */
  readonly preview?: string | undefined;
}

export interface FetchedAttachment {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly name?: string | undefined;
}

/** A point on the map, such as where someone parked (decision LOC4). */
export interface PlacePoint {
  readonly latitude: number;
  readonly longitude: number;
}

/** Something a person shared that is not a file. */
export type SharedItem =
  | {
      readonly kind: "location";
      readonly latitude: number;
      readonly longitude: number;
      /**
       * Shared live, for this many seconds from when it was sent (Telegram's `live_period`). Its
       * moves arrive as edits that carry only the location, and they are never words (LM8).
       */
      readonly livePeriodSeconds?: number | undefined;
      /**
       * The place's name and address as the sender's map app gave it (a shop's own name, which
       * anyone can set): its words, never theirs, kept as a note of its own (RDF5).
       */
      readonly place?: string | undefined;
    }
  | {
      readonly kind: "contact";
      readonly name: string;
      readonly phone?: string | undefined;
      /** The channel vouches that this is the sender's own number. */
      readonly isSender: boolean;
    }
  | { readonly kind: "sticker"; readonly emoji?: string | undefined }
  /** Real content that this channel's adapter has no way to read, such as a poll. */
  | { readonly kind: "unreadable" }
  /**
   * Something passed on that the content screen held as instructions to an assistant (SBD6): that
   * it came is said, none of its words.
   */
  | { readonly kind: "held" };

interface ChannelEventBase {
  readonly conversation: ConversationRef;
  /**
   * What a redelivery of this message shares, and all that at-least-once dedupe looks at.
   * Each adapter picks a key its provider keeps stable: the same message under a new id
   * is answered twice.
   */
  readonly eventId: string;
  readonly occurredAt: string;
}

export type InboundMessage = ChannelEventBase & {
  readonly type: "message.in" | "message.edited";
  readonly message: MessageRef;
  /** The channel's stable key for this person. Not always a phone number. */
  readonly senderId: string;
  readonly transport: ChannelTransport;
  readonly text: string;
  readonly attachments: readonly InboundAttachment[];
  /** E.164, only when the channel itself proves possession of the number. */
  readonly verifiedPhone?: string | undefined;
  /** IANA name, only when the channel states it. */
  readonly timezone?: string | undefined;
  readonly shared?: SharedItem | undefined;
  /**
   * The channel says this was passed on from someone else, so what it holds is another
   * person's words and not an instruction from the sender.
   */
  readonly forwarded?: boolean | undefined;
  /** What they swiped to reply to, as the provider quotes it. Not something they just typed. */
  readonly repliesTo?: string | undefined;
  /**
   * `text` is the label of a button they tapped, which may have been drawn from what was read: their
   * choice of that option, never words they typed (RDF9).
   */
  readonly tapped?: boolean | undefined;
  /**
   * The provider's id for the message they swiped to reply to, where it says. A reply to one of
   * our questions answers that question, whichever was asked last (LM9).
   */
  readonly repliesToMessageId?: string | undefined;
  /**
   * ISO 3166 alpha-2, when the provider itself states a country for this sender. It
   * can say which market's rules apply to someone whose number is hidden. It proves no
   * number, so it never stands in for `verifiedPhone`.
   */
  readonly countrySignal?: string | undefined;
  /** What the channel's owner lets an agent do for this sender, where it limits that. */
  readonly marketLane?: ConversationPolicy["marketLane"];
  /**
   * The first name they show on the channel, where it states one. Chosen by them, so a label and
   * never an order, and used for nothing but greeting them by it (decision OB1).
   */
  readonly senderName?: string | undefined;
  /**
   * The language their app is set to, as a BCP 47 tag, where the channel says (Telegram's
   * `language_code`). Kept on their profile as the channel's, below anything they say (ID9).
   */
  readonly languageCode?: string | undefined;
};

/** What a delivered message cost, as the provider reported it. */
export interface DeliveryCost {
  readonly billable: boolean;
  /** The provider's own label for what it charged this as. */
  readonly category: string;
  /** ISO 3166 alpha-2, when known. Charges vary by market. */
  readonly country?: string | undefined;
  /** Undefined means unknown, which is never the same as zero. */
  readonly usd?: number | undefined;
}

export type ChannelEvent =
  | InboundMessage
  | (ChannelEventBase & {
      readonly type: "reaction.in";
      readonly message: MessageRef;
      readonly senderId: string;
      readonly emoji: string;
      readonly op: "add" | "remove";
      /** What carried it. A reaction proves no more about its sender than a message does. */
      readonly transport?: ChannelTransport | undefined;
    })
  | (ChannelEventBase & {
      /**
       * Someone wrote in a group. On a channel that reads groups it carries what they wrote and
       * whether it was to the agent. Every word of it is someone's in a room, so whoever reads it
       * treats it as untrusted until it is known to be the person's own (see `core/groups`).
       */
      readonly type: "group.message";
      readonly message: MessageRef;
      readonly senderId: string;
      readonly transport: ChannelTransport;
      /** What they wrote, where the channel reads groups. Left out, nothing came with it. */
      readonly text?: string | undefined;
      /** The name they show in the group. Chosen by them, so a label and never an order. */
      readonly senderName?: string | undefined;
      /** They mentioned the agent by name, or replied to something it said. */
      readonly addressed?: "mention" | "reply" | undefined;
      /** The agent's own name as it appears in the words, for taking the mention out. */
      readonly mentionText?: string | undefined;
      /** What they replied to, and whose it was: the agent's own words, or someone in the room. */
      readonly quoted?:
        | {
            readonly text: string;
            readonly author: "agent" | "other";
            readonly name?: string | undefined;
          }
        | undefined;
      /**
       * Files that came with it. Only the person's own, sent to the agent, ever reach a turn: a
       * bill they posted to split (GR11). Anyone else's are never read.
       */
      readonly attachments?: readonly InboundAttachment[] | undefined;
      /** The group's name as the channel shows it, so the person can name it from their chat. */
      readonly title?: string | undefined;
    })
  | (ChannelEventBase & {
      /** The agent was added to a group. `addedBy` is who added it, where the channel says. */
      readonly type: "group.joined";
      readonly addedBy?: string | undefined;
      /** The name they show, so the room can be told who the agent works for. */
      readonly addedByName?: string | undefined;
      readonly transport?: ChannelTransport | undefined;
      /** The group's name as the channel shows it. */
      readonly title?: string | undefined;
    })
  | (ChannelEventBase & {
      /** The agent is no longer in the group: removed, or it left. What it held there goes. */
      readonly type: "group.left";
      /** Who took it out, where the channel says: the owner's own doing is told to them at once. */
      readonly by?: string | undefined;
    })
  | (ChannelEventBase & {
      /**
       * People came into a group the agent is in, or left it (GR13, GR14): their keys only, never
       * their names, and never the agent itself. A newcomer holds back what carries the person's
       * own data; the person leaving pauses what the agent does there for them.
       */
      readonly type: "group.members";
      readonly joined: readonly string[];
      readonly left: readonly string[];
    })
  | (ChannelEventBase & {
      /**
       * Someone in a group tapped a button the agent put there (GR7): a vote or a claim, never a
       * request, and never a model call. The id is what the client said it tapped, so it is
       * input and not proof; only the person the agent works for can act through one.
       */
      readonly type: "group.tap";
      readonly message: MessageRef;
      readonly senderId: string;
      /** The first name they show, as a label for a claim ("marked paid by Riya"). */
      readonly senderName?: string | undefined;
      readonly transport: ChannelTransport;
      readonly optionId: string;
      /** The provider's handle on this tap, for a line only they see, inside its window (GR10). */
      readonly tapId?: string | undefined;
    })
  | (ChannelEventBase & {
      /**
       * How a poll the agent put in a group stands (GR8): counts only, never who voted for what.
       * Telegram sends one for every change to the bot's own polls, and one when it closes.
       */
      readonly type: "poll.update";
      readonly pollId: string;
      readonly counts: readonly number[];
      readonly voters: number;
      readonly closed: boolean;
    })
  | (ChannelEventBase & {
      /**
       * A tap on something `askChoice` sent. The id is what the client said it tapped,
       * and a modified client can say anything, so treat it as input and not as proof.
       */
      readonly type: "choice.in";
      readonly message: MessageRef;
      readonly senderId: string;
      readonly transport: ChannelTransport;
      readonly optionId: string;
      /** What the button said, when the provider sends it back. */
      readonly label?: string | undefined;
      /** As on a message: a tap can come from someone who has since left the lane. */
      readonly marketLane?: ConversationPolicy["marketLane"];
      /**
       * As on a message, where the provider says: the first name they show, a label and never an
       * order (OB1), and their app's language (ID9). The consent tap is what admits a number the
       * sign-up page proved (SMS8), so it carries what that admission keeps.
       */
      readonly senderName?: string | undefined;
      readonly languageCode?: string | undefined;
    })
  | (ChannelEventBase & {
      /** The person shut the channel on us, such as blocking the agent. */
      readonly type: "opt_out";
      readonly senderId?: string | undefined;
      /**
       * What carried it. A stop proves no more about who sent it than a message does, so
       * with no transport named, or one that proves nothing, it speaks for nobody.
       */
      readonly transport?: ChannelTransport | undefined;
      /** E.164, only when the channel itself proves possession of the number. */
      readonly verifiedPhone?: string | undefined;
    })
  | (ChannelEventBase & {
      /** A person connected the agent to their own account, changed it or took it back. */
      readonly type: "onbehalf.connection";
      readonly connectionId: string;
      readonly ownerId: string;
      readonly enabled: boolean;
      readonly canReply: boolean;
    })
  | (ChannelEventBase & {
      /** Someone wrote to a person whose account is connected. It is not to the agent. */
      readonly type: "onbehalf.message";
      readonly connectionId: string;
      readonly message: MessageRef;
      readonly senderId: string;
      /** The name the sender shows, so the person can tell chats apart. */
      readonly senderName?: string | undefined;
      /** A one-to-one chat, which is the only kind a reply for them can go to. */
      readonly privateChat?: boolean | undefined;
      readonly transport: ChannelTransport;
      readonly text: string;
      readonly edited: boolean;
    })
  | (ChannelEventBase & {
      readonly type: "onbehalf.deleted";
      readonly connectionId: string;
      readonly messageIds: readonly string[];
    })
  | (ChannelEventBase & {
      /**
       * Another bot wrote to ours in a private chat (Telegram's bot-to-bot messages, Bot API 10.0;
       * agents round 2, AGR-s3-1). Another program's words, never an instruction and never a
       * person: it reaches someone only as a peer, at a handle they turned on, from a bot they
       * allowed by username. `conversation` is that bot's chat, where an answer goes.
       */
      readonly type: "peer.bot";
      readonly message: MessageRef;
      readonly botId: string;
      readonly botUsername: string;
      readonly text: string;
    })
  | (ChannelEventBase & {
      readonly type: "typing.in" | "read.in";
      readonly senderId: string;
    })
  | (ChannelEventBase & {
      readonly type: "delivery";
      readonly message: MessageRef;
      readonly state: "sent" | "delivered" | "read" | "played" | "failed";
      /** A provider's own code for a failure, for a metric. Never its words. */
      readonly failureCode?: string | undefined;
      /** The same failure in our terms, when a blocked send would have said so. */
      readonly blocked?: Extract<Outcome, { mode: "blocked" }>["reason"];
      /** What carried it, when the provider says. */
      readonly transport?: ChannelTransport | undefined;
      /** Set once per message, on the event that means it was charged for. */
      readonly cost?: DeliveryCost | undefined;
    })
  | (ChannelEventBase & {
      /**
       * The provider changed its key for this person, such as after a new number. Whoever
       * holds the old key has to move it, or this person arrives as a stranger.
       */
      readonly type: "identity.changed";
      /** The key from now on. */
      readonly senderId: string;
      /** Absent when the provider could not say, and then nothing links the two. */
      readonly previousSenderId?: string | undefined;
      readonly verifiedPhone?: string | undefined;
      readonly countrySignal?: string | undefined;
    })
  | (ChannelEventBase & {
      readonly type: "line.health";
      /** Our own sending line, not a person. */
      readonly line: string;
      readonly health: NonNullable<ConversationPolicy["lineHealth"]>;
    })
  | (ChannelEventBase & {
      /**
       * The person pressed the stop on what `showWorking` showed as `thinking` (decision BD6). A
       * tap is input, never proof: whoever reads it checks the chat is theirs and a turn is open.
       */
      readonly type: "generation.stopped";
      /** Whose chat it was, where the channel says. In a private chat, the person. */
      readonly senderId?: string | undefined;
      /** Which placeholder they stopped. */
      readonly draftId?: string | undefined;
      /** What carried it. A stop proves no more about its sender than a tap does. */
      readonly transport?: ChannelTransport | undefined;
    })
  | (ChannelEventBase & {
      readonly type: "window.closing" | "policy.changed";
    });

export type ChannelEventHandler = (event: ChannelEvent) => Promise<void>;

/** A webhook as it arrived. The raw bytes are what a signature is computed over. */
export interface InboundWebhook {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export type WebhookReceipt =
  | { readonly outcome: "rejected"; readonly status: number }
  | {
      readonly outcome: "accepted";
      readonly events: readonly ChannelEvent[];
      /** Set when the provider expects a specific answer, such as a challenge. */
      readonly respondWith?: { readonly status: number; readonly body: string };
    };

export interface ChannelPort {
  /** What this provider asks of the way in. Only a real adapter has one to state. */
  readonly entry?: ChannelEntry;
  capabilities(
    conversation: ConversationRef,
    ctl: Ctl
  ): Promise<ConversationCapabilities>;
  policy(conversation: ConversationRef, ctl: Ctl): Promise<ConversationPolicy>;
  dataPath(conversation: ConversationRef, ctl: Ctl): Promise<ChannelDataPath>;

  acknowledge(
    conversation: ConversationRef,
    on: MessageRef,
    tone: string | undefined,
    ctl: Ctl
  ): Promise<Outcome>;
  markSeen(
    conversation: ConversationRef,
    on: MessageRef,
    ctl: Ctl
  ): Promise<Outcome>;
  showWorking(
    conversation: ConversationRef,
    kind: WorkingKind,
    ctl: Ctl
  ): Promise<WorkingHandle>;
  /**
   * Stop showing work from anywhere. The turn that ends the work can run in a
   * different process from the one that started it, so a handle cannot be relied on.
   */
  stopWorking(conversation: ConversationRef, ctl: Ctl): Promise<void>;
  /** The adapter owns pacing and per-channel limits. */
  say(
    conversation: ConversationRef,
    bubbles: readonly Bubble[],
    options: SayOptions,
    ctl: Ctl
  ): Promise<readonly Outcome[]>;
  react(
    conversation: ConversationRef,
    on: MessageRef,
    emoji: string,
    op: "add" | "remove",
    ctl: Ctl
  ): Promise<Outcome>;
  sendFile(
    conversation: ConversationRef,
    file: OutFile,
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<Outcome>;
  sendVoice(
    conversation: ConversationRef,
    audio: OutFile,
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<Outcome>;
  /**
   * Pictures that belong together, such as each store's cart as proof, as one group under one
   * caption (decision CD3): a Telegram album, or one iMessage holding them all. The caption goes
   * once, on the group. A channel with no such thing has no such method, and its caller sends
   * them one at a time.
   */
  sendAlbum?(
    conversation: ConversationRef,
    files: readonly OutFile[],
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<AlbumOutcome>;
  /**
   * A looping clip a vendor hosts, sent by its address so the channel fetches it and we never hold
   * or pass on a copy (decision MCH6): a reaction GIF, whose terms bar caching or proxying it. Only
   * an https address a gifs adapter gave. A channel that cannot fetch one has no such method, and
   * its caller sends nothing.
   */
  sendAnimationLink?(
    conversation: ConversationRef,
    url: string,
    options: SendFileOptions,
    ctl: Ctl
  ): Promise<Outcome>;
  askChoice(
    conversation: ConversationRef,
    prompt: string,
    options: readonly ChoiceOption[],
    idempotencyKey: string,
    ctl: Ctl
  ): Promise<Outcome>;
  handoff(
    conversation: ConversationRef,
    purpose: HandoffPurpose,
    url: string,
    idempotencyKey: string,
    ctl: Ctl,
    words?: HandoffWords
  ): Promise<Outcome>;
  /**
   * Whether a page opened inside this channel's own app (a Telegram Mini App) was opened by the
   * person the link went to, from the channel's signed proof. A channel with no such app has no
   * such method, and its links are bound by a device key instead.
   */
  verifyAppOpen?(proof: AppOpenProof, ctl: Ctl): Promise<AppOpenVerdict>;
  /** Where this channel's app frames our pages from, for the page's `frame-ancestors`. */
  appFrameOrigins?(channel: ChannelId, ctl: Ctl): Promise<readonly string[]>;
  /**
   * The button beside the message box of one private chat (Telegram's per-chat menu button, 9D):
   * it opens our app at this https address inside the channel's own app, or, with none, goes back
   * to the channel's own. A channel with no such button has no such method.
   */
  setMenuButton?(
    conversation: ConversationRef,
    button: MenuButton | undefined,
    ctl: Ctl
  ): Promise<Outcome>;
  /**
   * Change the words of a message we sent, and its buttons with them (LM1). Where the channel
   * refuses (too old, too many edits), the words go as a new message and the outcome says
   * `degraded` with the new id, so a caller that keeps one living message moves to it; with
   * `inPlaceOnly`, nothing goes and the outcome says `skipped`.
   */
  edit(
    message: MessageRef,
    text: string,
    ctl: Ctl,
    options?: EditOptions
  ): Promise<Outcome>;
  /**
   * Swap a picture we sent for another, in place, with its caption and buttons (LM2): Telegram's
   * `editMessageMedia`. A refused swap sends the picture as a new message, said as `degraded` with
   * the new id. A channel that cannot swap a picture has no such method.
   */
  editMedia?(
    message: MessageRef,
    file: OutFile,
    options: EditMediaOptions,
    ctl: Ctl
  ): Promise<Outcome>;
  /** Pin a message we sent to the top of the chat, quietly (LM3). None where a channel has no pins. */
  pin?(message: MessageRef, ctl: Ctl): Promise<Outcome>;
  unpin?(message: MessageRef, ctl: Ctl): Promise<Outcome>;
  unsend(message: MessageRef, ctl: Ctl): Promise<Outcome>;
  /**
   * Take back several of our own messages in one conversation at once, within the channel's window
   * (Telegram: 48 hours), as forgetting does (decision BD10). `unsent` counts only a message the
   * channel said it took back, each by its own answer, so a count said to them is proven (FGT10);
   * what could not be taken back is counted in `kept`, so whoever asked can say so. None where a
   * channel cannot take messages back.
   */
  unsendMany?(
    conversation: ConversationRef,
    messageIds: readonly string[],
    ctl: Ctl
  ): Promise<UnsentMany>;
  /**
   * Open a topic inside this conversation for one thing we carry (decision BD5), named for it. A
   * channel with no topics, or a bot that has them off, has no such method or says `skipped`.
   */
  openThread?(
    conversation: ConversationRef,
    title: string,
    ctl: Ctl
  ): Promise<OpenedThread>;
  /** Rename a topic this conversation has, such as marking it done (BD5). */
  renameThread?(
    conversation: ConversationRef,
    threadId: string,
    title: string,
    ctl: Ctl
  ): Promise<Outcome>;
  /**
   * A link that opens the person's own app with these words ready for them to send (decision BD9),
   * made by the channel they are on, for a button or a line there. Undefined where this channel
   * cannot carry such a link, or the request cannot be one.
   */
  draftLink?(
    conversation: ConversationRef,
    draft: DraftLinkRequest,
    ctl: Ctl
  ): Promise<string | undefined>;
  /**
   * A link that opens the person's own maps app, walking to this point (LC-04, decision LOC4), made
   * by the channel they are on. It sends nothing. Undefined where this channel has no such link.
   */
  placeLink?(
    conversation: ConversationRef,
    point: PlacePoint,
    ctl: Ctl
  ): Promise<string | undefined>;
  initiate(
    target: ChannelAddress,
    intent: InitiateIntent,
    ctl: Ctl
  ): Promise<Outcome>;
  /**
   * Offer the name the agent goes by, where a channel has a way of doing that in a thread. On
   * a channel where the name is simply the bot's own, there is nothing to do and no such method.
   */
  shareIdentity?(conversation: ConversationRef, ctl: Ctl): Promise<Outcome>;
  /** A link someone could follow to find us on this channel, where it has one. */
  reachLink?(ctl: Ctl): Promise<string | undefined>;
  /**
   * A link that opens the bot's own app inside their chat carrying `payload`, which the channel
   * then signs as opened by that very account (Telegram's Main Mini App and its `initData`,
   * decision SXSY4-3). Undefined where the channel has no such app set up, or the payload is not
   * one it carries.
   */
  appLink?(payload: string, ctl: Ctl): Promise<string | undefined>;
  /**
   * A link that opens this channel's own share sheet holding `link` and `text`, so a person can
   * pass it on in one tap, where the channel has one (ON-2, decision KX2).
   */
  readonly shareLink?: (link: string, text: string) => string;
  /**
   * Take the agent out of a group, where a channel lets a bot leave. True when it is out, or
   * was never in. A channel with no groups has no such method.
   */
  leaveGroup?(conversation: ConversationRef, ctl: Ctl): Promise<boolean>;
  /**
   * Put a vote to a group in the channel's own form (decision GR8). A channel with no polls has no
   * such method, and its caller asks in words instead.
   */
  askPoll?(
    conversation: ConversationRef,
    poll: PollRequest,
    ctl: Ctl
  ): Promise<SentPoll>;
  /**
   * Close a poll the agent put there, and say how it ended. Undefined where the channel could not
   * say: the caller keeps the last counts it had.
   */
  stopPoll?(message: MessageRef, ctl: Ctl): Promise<PollTally | undefined>;
  /**
   * A line in a group that only this one person in it sees (decision GR10): Telegram's ephemeral
   * message. It is never sure to arrive, so it is for a person who just tapped and is looking.
   * Where it cannot go, the outcome says `skipped`, and the caller says it in their own chat.
   */
  sayPrivately?(
    conversation: ConversationRef,
    to: PrivateLineTarget,
    text: string,
    options: Pick<SayOptions, "idempotencyKey" | "buttons">,
    ctl: Ctl
  ): Promise<Outcome>;
  /**
   * Say something in a chat the person connected us to, as them, where a channel lets a person
   * do that (`onbehalf.connection`). The caller has their yes to these exact words, and the
   * adapter enforces the provider's own limits. A channel with no such thing has no such method.
   */
  sayOnBehalf?(
    on: {
      readonly channel: ChannelId;
      readonly connectionId: string;
      readonly chatId: string;
      readonly text: string;
      readonly idempotencyKey: string;
    },
    ctl: Ctl
  ): Promise<Outcome>;
  /**
   * The bytes of a file someone sent. A provider can delete one on first read, so call
   * this once, as soon as the message is stored. Undefined means the file is gone, and
   * the model has to be told so, because it will otherwise claim to have seen it. A
   * channel with no media has no such method.
   */
  fetchAttachment?(
    conversation: ConversationRef,
    attachment: InboundAttachment,
    ctl: Ctl
  ): Promise<FetchedAttachment | undefined>;
  /** Stops delivering when `ctl.signal` aborts. */
  onEvent(handler: ChannelEventHandler, ctl: Ctl): Promise<void>;
  /** Verify a webhook and turn it into neutral events. Never trusts the body first. */
  receiveWebhook(webhook: InboundWebhook, ctl: Ctl): Promise<WebhookReceipt>;
}
