/**
 * WhatsApp over Meta's Cloud API directly. No BSP and nothing unofficial, so there is one
 * party in the path. What this owns is what WhatsApp makes different from other channels:
 * a 24-hour window, a lane that depends on who the recipient is, a charge per message, and
 * a key for a person that is not a phone number.
 */
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import {
  afterLanded,
  ChannelSendError,
  handoffWording,
  landingOfThrow,
} from "@core/ports/channel";
import type {
  ChannelPort,
  ConversationCapabilities,
  ConversationRef,
  InboundWebhook,
  OutFile,
  Outcome,
  SendLanding,
  WebhookReceipt,
} from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { askChars, choiceForm } from "./choices";
import {
  addressFields,
  readHint,
  recipientOf,
  windowClosesAt,
  windowIsOpen,
} from "./conversation";
import {
  errorCodeOf,
  failureOf,
  messageFailureOf,
  outcomeOfRefusal,
} from "./errors";
import { laneOf, usdPerMessage } from "./lanes";
import {
  baseMediaType,
  isMetaMediaUrl,
  isMonoOpus,
  mediaLimits,
  placementOf,
} from "./media";
import type { MediaKind } from "./media";
import {
  envelopeSchema,
  eventsOfEnvelope,
  signatureHeader,
  signatureIsValid,
  verificationChallenge,
} from "./webhook";

const apiRoot = "https://graph.facebook.com/v26.0";

const maxTextChars = 4096;
const pairGapMs = 6000;
/**
 * One separate message a turn (decision RBC1). Meta bills each delivered message wherever an AI
 * provider's lane is paid (Brazil's rate is $0.0625 each), ordinary service messages cost again
 * since 2026-10-01, it paces one message every 6 s to the same person, and its quality rating reads
 * blocks and mutes. The bubbles of one send are one message already, so the turn's sends are what
 * this holds: a status line, an early first bubble and a hand-back fold into the answer.
 */
const sendsPerTurn = 1;
/** Local storage still lets Meta use a message outside its region for this long. */
const inUseOutsideRegionMs = 60 * 60 * 1000;
const templateNamePattern = /^[a-z0-9_]{1,512}$/u;
const defaultTemplateLanguage = "en_US";
const messageTooOldCode = 131_009;

/** A repeat of a send we made inside this long is the same send, since Meta has no key. */
const repeatWindowMs = 10 * 60 * 1000;

/**
 * A message's send with no answer we could read (LAH1, LAH7): one that left may have landed; one the
 * wire proves was never written, or that a stop ended before it began, did not.
 */
function unanswered(code: string, message: string, landing: SendLanding) {
  return new ChannelSendError(code, message, {
    failure: code === "whatsapp.unreachable" ? "unreachable" : "server",
    landing,
    resendable: landing === "not_sent",
    retryable: true,
    landed: [],
  });
}
const maxRemembered = 5000;
const storageCheckMs = 60 * 60 * 1000;

const tones: ReadonlyMap<string, string> = new Map([
  ["like", "👍"],
  ["love", "❤️"],
  ["laugh", "😂"],
  ["emphasize", "‼️"],
  // A heart on a thank-you, as a person would put (decision WV6).
  ["thanks", "❤️"],
  ["celebrate", "🎉"],
  ["sad", "😢"],
  // A broken heart on grave news (decision SXSF-6).
  ["grief", "💔"],
  ["looking", "👀"],
  ["listening", "👂"],
  ["flight", "✈️"],
  ["reminder", "⏰"],
  ["data", "🔍"],
  ["job", "💼"],
  ["done", "✅"],
]);

const capabilities = {
  reaction: {
    out: "native",
    in: "native",
    arbitraryEmoji: true,
    remove: true,
    maxPerMessage: 1,
  },
  // Meta takes one typing signal per inbound message and clears it at 25 seconds.
  typing: {
    out: "native",
    in: "none",
    ttlMs: 25_000,
    requiresInboundId: true,
    marksRead: true,
  },
  read: { out: "native", in: "native", groups: false },
  threadedReply: "native",
  media: {
    image: { out: "native", in: "native", maxBytes: mediaLimits.imageBytes },
    video: { out: "native", in: "native", maxBytes: mediaLimits.videoBytes },
    document: {
      out: "native",
      in: "native",
      maxBytes: mediaLimits.documentBytes,
    },
    audio: { out: "native", in: "native", maxBytes: mediaLimits.audioBytes },
    // No GIF type: a GIF goes as a short MP4 the core made, which plays on a tap and does not
    // loop, so no more than emulated (MCH3). A 512 px WebP goes as a sticker when asked (MCH5).
    animation: {
      out: "emulated",
      in: "none",
      maxBytes: mediaLimits.videoBytes,
    },
    sticker: {
      out: "native",
      in: "none",
      maxBytes: mediaLimits.animatedStickerBytes,
    },
  },
  convertBefore: { "image/gif": "video/mp4" },
  voiceNote: {
    out: "native",
    in: "native",
    formats: ["audio/ogg; codecs=opus"],
    maxBytesForInline: mediaLimits.voiceInlineBytes,
  },
  edit: { support: "none" },
  // Declared as built (LM1, LM4): no edits, pins or thumbnails here; a link goes as itself.
  editMedia: "none",
  pin: "none",
  buttons: { url: "emulated", app: "emulated", copy: "none", callback: "none" },
  thumbnail: "none",
  unsend: { support: "none" },
  draftStream: "none",
  choices: { support: "native", maxOptions: 10 },
  effect: "none",
  contactCard: "none",
  location: { share: "none", request: "none", live: "none" },
  // The Cloud API serves direct chats only, so no poll and no private line in a room (GR8, GR10).
  group: { member: false, polls: "none", privateLine: "none" },
  delivery: { sent: true, delivered: true, read: true, played: true },
  secureHandoff: "link",
  transport: "whatsapp",
} as const satisfies ConversationCapabilities;

const sendResponseSchema = z.looseObject({
  messages: z.array(z.looseObject({ id: z.string() })).min(1),
});

const mediaUploadSchema = z.looseObject({ id: z.string().min(1) });

const mediaLinkSchema = z.looseObject({
  url: z.string(),
  mime_type: z.string().optional(),
  file_size: z.coerce.number().optional(),
});

const storageSchema = z.looseObject({
  storage_configuration: z
    .looseObject({
      status: z.string().optional(),
      data_localization_region: z.string().optional(),
    })
    .optional(),
});

const skipped = (reason: string): Outcome => ({ mode: "skipped", reason });

const windowClosed = {
  mode: "blocked",
  reason: "window",
} as const satisfies Outcome;

/** It went out, and not in the form asked for, so the core should know which. */
function landedAs(outcome: Outcome, as: string, reason: string): Outcome {
  return outcome.mode === "native"
    ? { mode: "degraded", as, id: outcome.id, reason }
    : outcome;
}

async function refusedCall(response: Response) {
  return failureOf(errorCodeOf(await response.text()), response.status);
}

/** Split only for what Meta will not carry whole. Normally this is one piece. */
function piecesOf(text: string) {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > maxTextChars) {
    const head = rest.slice(0, maxTextChars);
    const breakAt = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(" "));
    const cut = breakAt > 0 ? breakAt : maxTextChars;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest !== "") pieces.push(rest);
  return pieces;
}

/** Stops at the limit, because a declared length is only what a server says. */
async function readUpTo(response: Response, limit: number) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (response.body) {
    const reader = response.body.getReader();
    /* oxlint-disable eslint/no-await-in-loop -- A stream can only be read one chunk at a time. */
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createWhatsappCloudPort(deps: AdapterDeps): ChannelPort {
  const remembered = new Map<
    string,
    { readonly at: number; readonly outcomes: Promise<readonly Outcome[]> }
  >();
  let storageChecked:
    | { readonly at: number; readonly region: string | undefined }
    | undefined;

  function credentials() {
    const token = deps.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = deps.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) {
      throw new PortError(
        "whatsapp.missing_credentials",
        "The WhatsApp token or number is not set."
      );
    }
    return { token, phoneNumberId };
  }

  async function call(url: string, init: RequestInit, ctl: Ctl) {
    const { token } = credentials();
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    try {
      // A redirect would carry the token, or a person's file, somewhere it was never checked.
      return await deps.fetch(url, {
        ...init,
        headers,
        signal: ctl.signal,
        redirect: "error",
      });
    } catch (cause) {
      throw new PortError(
        "whatsapp.unreachable",
        "The Cloud API could not be reached.",
        { retryable: true, cause }
      );
    }
  }

  async function refusalOf(response: Response) {
    return outcomeOfRefusal(
      errorCodeOf(await response.text()),
      response.status,
      deps.now()
    );
  }

  function postMessage(body: JsonObject, ctl: Ctl) {
    const { phoneNumberId } = credentials();
    return call(
      `${apiRoot}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
      },
      ctl
    );
  }

  async function sendTo(
    recipientId: string,
    message: JsonObject,
    ctl: Ctl
  ): Promise<Outcome> {
    const address = addressFields(recipientId);
    if (!address) {
      throw new PortError(
        "whatsapp.no_recipient",
        "This conversation has no address the Cloud API accepts."
      );
    }
    // The message's own request: once it has left, a failure with no answer we could read may
    // have reached them (and been charged), so it says so, and its key is kept (LAH1). One that
    // never left (a stop before it began, a refused connection) says that (LAH7).
    if (ctl.signal.aborted) {
      throw unanswered(
        "whatsapp.unreachable",
        "The send was stopped before it began.",
        "not_sent"
      );
    }
    let response: Response;
    try {
      response = await postMessage(
        { recipient_type: "individual", ...address, ...message },
        ctl
      );
    } catch (cause) {
      // Our own checks before the request (its token, its number) keep their own failure.
      if (
        !(cause instanceof PortError) ||
        cause.code !== "whatsapp.unreachable"
      ) {
        throw cause;
      }
      throw unanswered(
        "whatsapp.unreachable",
        "The Cloud API could not be reached.",
        landingOfThrow(cause.cause)
      );
    }
    // Meta's own answer: a 4xx says it never went, a 5xx that it may have (LAH7).
    if (!response.ok) {
      const said = await response.text().catch(() => "");
      return outcomeOfRefusal(
        errorCodeOf(said),
        response.status,
        deps.now(),
        messageFailureOf
      );
    }
    const parsed = sendResponseSchema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!parsed.success) {
      throw unanswered(
        "whatsapp.unreadable",
        "The Cloud API answered with something unreadable.",
        "unknown"
      );
    }
    return { mode: "native", id: parsed.data.messages[0]?.id };
  }

  /** The two things that stop a message before Meta ever sees it. */
  function barrierTo(
    conversation: ConversationRef,
    options: { readonly asDecline?: boolean | undefined } = {}
  ): Outcome | undefined {
    if (
      options.asDecline !== true &&
      laneOf(recipientOf(conversation)) !== "general_purpose"
    ) {
      return { mode: "blocked", reason: "market" };
    }
    return windowIsOpen(readHint(conversation), deps.now())
      ? undefined
      : windowClosed;
  }

  /**
   * Meta has no idempotency key, and a retried send is a second message and a second
   * charge. A failed or refused one is forgotten, so it can be tried again; one that may have
   * reached them is not (LAH1).
   */
  function once(
    conversationId: string,
    key: string,
    send: () => Promise<readonly Outcome[]>
  ) {
    const now = deps.now();
    const memoKey = `${conversationId}:${key}`;
    const earlier = remembered.get(memoKey);
    if (earlier && now - earlier.at < repeatWindowMs) return earlier.outcomes;
    for (const [oldKey, entry] of remembered) {
      const lapsed = now - entry.at >= repeatWindowMs;
      if (!lapsed && remembered.size < maxRemembered) break;
      remembered.delete(oldKey);
    }
    const outcomes = (async () => {
      try {
        const results = await send();
        if (results.some((result) => result.mode === "blocked")) {
          remembered.delete(memoKey);
        }
        return results;
      } catch (cause) {
        // A send that may have reached them keeps its key (LAH1): the same key again throws the
        // same failure, and never a second message or a second charge.
        if (
          !(cause instanceof ChannelSendError) ||
          cause.landing === "not_sent"
        ) {
          remembered.delete(memoKey);
        }
        throw cause;
      }
    })();
    remembered.set(memoKey, { at: now, outcomes });
    return outcomes;
  }

  async function onceOnly(
    conversationId: string,
    key: string,
    send: () => Promise<Outcome>
  ) {
    const [outcome] = await once(conversationId, key, async () => [
      await send(),
    ]);
    return outcome ?? skipped("nothing to send");
  }

  /**
   * Normally one message. Under a key, a retry of the whole does not repeat a piece that
   * landed, since that piece has been charged and the person has read it.
   */
  async function sendPieces(input: {
    readonly conversation: ConversationRef;
    readonly text: string;
    readonly extra?: JsonObject;
    readonly key?: string;
    readonly ctl: Ctl;
  }) {
    const { conversation, text, extra, key, ctl } = input;
    const outcomes: Outcome[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Pieces of one message arrive in order, and a refusal stops the rest. */
    for (const [index, body] of piecesOf(text).entries()) {
      const send = () =>
        sendTo(
          conversation.conversationId,
          { type: "text", text: { body }, ...extra },
          ctl
        );
      const outcome = await (
        key === undefined
          ? send()
          : onceOnly(
              conversation.conversationId,
              `piece:${String(index)}:${key}`,
              send
            )
      ).catch((cause: unknown) => {
        // A piece that landed before this one stays landed, and goes back with the failure (LAH7).
        throw cause instanceof ChannelSendError
          ? afterLanded(cause, outcomes)
          : cause;
      });
      outcomes.push(outcome);
      if (outcome.mode === "blocked") break;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return outcomes;
  }

  async function sendWords(
    conversation: ConversationRef,
    text: string,
    ctl: Ctl
  ) {
    const [outcome] = await sendPieces({ conversation, text, ctl });
    return outcome ?? skipped("nothing to send");
  }

  async function upload(file: OutFile, mediaType: string, ctl: Ctl) {
    const { phoneNumberId } = credentials();
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", mediaType);
    form.set(
      "file",
      new Blob([Uint8Array.from(file.bytes)], { type: mediaType }),
      file.name
    );
    // As bytes, written before the request starts. Node 24's fetch (undici 7) writes a FormData
    // body from a task of its own, which throws where no caller can catch it when a stop closes
    // the request first, and a server ends on that (decision CI3). The body is read before the
    // type: a built server's host puts its own `Response` on `globalThis` (Nitro's, since Eve
    // 1.0.0-rc.3), whose headers name the boundary only once the body exists (decision HX13).
    const encoded = new Response(form);
    const body = new Uint8Array(await encoded.arrayBuffer());
    const response = await call(
      `${apiRoot}/${phoneNumberId}/media`,
      {
        method: "POST",
        headers: {
          "content-type": encoded.headers.get("content-type") ?? "",
        },
        body,
      },
      ctl
    );
    if (!response.ok) return { refusal: await refusalOf(response) };
    const parsed = mediaUploadSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PortError(
        "whatsapp.unreadable",
        "The Cloud API answered an upload with something unreadable."
      );
    }
    return { id: parsed.data.id };
  }

  async function sendUploaded(input: {
    readonly conversation: ConversationRef;
    readonly file: OutFile;
    readonly kind: MediaKind;
    readonly fields: JsonObject;
    readonly ctl: Ctl;
    /** The type it is uploaded as, where Meta takes it only under another (MCH5). */
    readonly uploadType?: string | undefined;
  }): Promise<Outcome> {
    const { conversation, file, kind, fields, ctl } = input;
    const uploaded = await upload(
      file,
      input.uploadType ?? baseMediaType(file.mediaType),
      ctl
    );
    if (uploaded.refusal) return uploaded.refusal;
    return sendTo(
      conversation.conversationId,
      { type: kind, [kind]: { id: uploaded.id, ...fields } },
      ctl
    );
  }

  async function readStorageRegion(ctl: Ctl) {
    const { phoneNumberId } = credentials();
    const response = await call(
      `${apiRoot}/${phoneNumberId}/settings`,
      { method: "GET" },
      ctl
    );
    if (!response.ok) return undefined;
    const parsed = storageSchema.safeParse(await response.json());
    const storage = parsed.success
      ? parsed.data.storage_configuration
      : undefined;
    return storage?.status === "IN_COUNTRY_STORAGE_ENABLED"
      ? storage.data_localization_region
      : undefined;
  }

  /** A claim about where messages rest comes from Meta's own answer, or it is not made. */
  async function storageRegion(ctl: Ctl) {
    if (storageChecked && deps.now() - storageChecked.at < storageCheckMs) {
      return storageChecked.region;
    }
    const region = await readStorageRegion(ctl).catch(() => undefined);
    storageChecked = { at: deps.now(), region };
    return region;
  }

  function verify(request: InboundWebhook): WebhookReceipt {
    const expected = deps.env.WHATSAPP_VERIFY_TOKEN;
    const challenge = expected
      ? verificationChallenge(request.url, expected)
      : undefined;
    return challenge
      ? {
          outcome: "accepted",
          events: [],
          respondWith: { status: 200, body: challenge },
        }
      : { outcome: "rejected", status: 403 };
  }

  function receive(request: InboundWebhook): WebhookReceipt {
    if (request.method !== "POST") return { outcome: "rejected", status: 405 };
    const valid = signatureIsValid(
      deps.env.WHATSAPP_APP_SECRET,
      request.headers[signatureHeader],
      request.body
    );
    if (!valid) return { outcome: "rejected", status: 401 };

    // Nothing in the body is read before the signature has passed.
    let json: JsonObject;
    try {
      json = jsonObjectSchema.parse(
        JSON.parse(new TextDecoder().decode(request.body))
      );
    } catch {
      return { outcome: "rejected", status: 400 };
    }
    const envelope = envelopeSchema.safeParse(json);
    if (!envelope.success) return { outcome: "rejected", status: 400 };
    return {
      outcome: "accepted",
      events: eventsOfEnvelope(envelope.data, {
        phoneNumberId: deps.env.WHATSAPP_PHONE_NUMBER_ID,
        now: deps.now(),
      }),
      // Meta treats anything but a 200 as a failure, and sends it again for 7 days.
      respondWith: { status: 200, body: "" },
    };
  }

  return {
    // Meta says who an agent may serve, by the recipient's calling code.
    entry: { consentFirst: false, numberProof: "asked", lanes: true, askChars },
    capabilities: () => Promise.resolve(capabilities),

    policy(conversation) {
      const recipient = recipientOf(conversation);
      const hint = readHint(conversation);
      const lane = laneOf(recipient);
      return Promise.resolve({
        canSendFreeform:
          windowIsOpen(hint, deps.now()) && lane === "general_purpose",
        canInitiate: lane === "general_purpose" ? "template_only" : "no",
        windowClosesAt: hint
          ? new Date(windowClosesAt(hint)).toISOString()
          : undefined,
        marketLane: lane,
        budget: {
          minGapMs: pairGapMs,
          costPerMessageUsd: usdPerMessage(recipient),
          mostSendsPerTurn: sendsPerTurn,
        },
      });
    },

    async dataPath(_conversation, ctl) {
      const region = await storageRegion(ctl);
      return {
        relay: ["Meta"],
        atRestRegion: region,
        inUseOutsideRegionMaxMs: region ? inUseOutsideRegionMs : undefined,
        relayRetention:
          "Up to 30 days at Meta. With local storage, at rest in the chosen region after up to 60 minutes in use in Meta data centers anywhere.",
      };
    },

    async acknowledge(conversation, on, tone, ctl) {
      const emoji = tone ? tones.get(tone) : undefined;
      if (!emoji) return skipped("no reaction for this tone");
      const barrier = barrierTo(conversation);
      if (barrier) return barrier;
      return sendTo(
        conversation.conversationId,
        { type: "reaction", reaction: { message_id: on.messageId, emoji } },
        ctl
      );
    },

    async markSeen(_conversation, on, ctl) {
      const response = await postMessage(
        { status: "read", message_id: on.messageId },
        ctl
      );
      if (response.ok) return { mode: "native" };
      const code = errorCodeOf(await response.text());
      // Meta will not mark a message older than 30 days. Nobody needs to hear about it.
      return code === messageTooOldCode
        ? skipped("this message can no longer be marked as read")
        : outcomeOfRefusal(code, response.status, deps.now());
    },

    async showWorking(conversation, _kind, ctl) {
      const hint = readHint(conversation);
      // Meta asks that this shows only when a reply is coming, and it has to name a
      // message, so a closed window or an unknown thread shows nothing.
      if (hint && !barrierTo(conversation)) {
        const response = await postMessage(
          {
            status: "read",
            message_id: hint.lastInboundId,
            typing_indicator: { type: "text" },
          },
          ctl
        );
        if (!response.ok) throw await refusedCall(response);
      }
      return { stop: () => Promise.resolve() };
    },

    // Meta clears it on the next message or at 25 seconds, and has no call to clear it.
    stopWorking: () => Promise.resolve(),

    say(conversation, bubbles, options, ctl) {
      const text = bubbles
        .map((bubble) => bubble.text)
        .filter((line) => line !== "")
        .join("\n\n");
      if (text === "") return Promise.resolve([]);
      return once(
        conversation.conversationId,
        options.idempotencyKey,
        async () => {
          const barrier = barrierTo(conversation, options);
          if (barrier) return [barrier];
          const outcomes = await sendPieces({
            conversation,
            text,
            extra: options.replyTo
              ? { context: { message_id: options.replyTo.messageId } }
              : {},
            key: options.idempotencyKey,
            ctl,
          });
          // One bubble by default: each is a charge, and the pair rate is 1 per 6 s.
          return bubbles.length > 1 && outcomes.length === 1
            ? outcomes.map((outcome) =>
                landedAs(
                  outcome,
                  "one message",
                  "each message is billed, and one person can get 1 per 6 s"
                )
              )
            : outcomes;
        }
      );
    },

    async react(conversation, on, emoji, op, ctl) {
      const barrier = barrierTo(conversation);
      if (barrier) return barrier;
      return sendTo(
        conversation.conversationId,
        {
          type: "reaction",
          reaction: {
            message_id: on.messageId,
            // Meta takes a reaction back when it is sent an empty one.
            emoji: op === "add" ? emoji : "",
          },
        },
        ctl
      );
    },

    sendFile(conversation, file, given, ctl) {
      // Links go as bare addresses under the words here (CD5), so none is ever dropped.
      const options = {
        ...given,
        caption:
          [given.caption, ...(given.links ?? []).map((link) => link.url)]
            .filter(Boolean)
            .join("\n") || undefined,
      };
      return onceOnly(
        conversation.conversationId,
        options.idempotencyKey,
        async () => {
          const barrier = barrierTo(conversation);
          if (barrier) return barrier;
          const placement = placementOf(file, options.as);
          if (placement.problem !== undefined) {
            const why = `WhatsApp cannot carry ${placement.problem}`;
            if (!options.fallbackUrl) return skipped(why);
            return landedAs(
              await sendWords(
                conversation,
                [options.caption, options.fallbackUrl]
                  .filter(Boolean)
                  .join("\n"),
                ctl
              ),
              "link",
              why
            );
          }
          const { kind } = placement;
          const fields: JsonObject = {};
          // Meta takes a caption on everything but audio and stickers, and a filename on documents.
          if (options.caption && kind !== "audio" && kind !== "sticker") {
            fields.caption = options.caption;
          }
          if (kind === "document") fields.filename = file.name;
          const sent = await sendUploaded({
            conversation,
            file,
            kind,
            fields,
            ctl,
            uploadType: placement.uploadType,
          });
          if (kind === "sticker" && options.caption) {
            // A sticker takes no words, so the label and the rest follow it (VS3).
            if (sent.mode !== "native" && sent.mode !== "degraded") return sent;
            await sendWords(conversation, options.caption, ctl);
            return sent;
          }
          return options.caption && kind === "audio"
            ? landedAs(
                sent,
                "audio with no caption",
                "WhatsApp has no caption on audio"
              )
            : sent;
        }
      );
    },

    sendVoice(conversation, audio, options, ctl) {
      return onceOnly(
        conversation.conversationId,
        options.idempotencyKey,
        async () => {
          const barrier = barrierTo(conversation);
          if (barrier) return barrier;
          const placement = placementOf(audio);
          if (placement.problem !== undefined || placement.kind !== "audio") {
            return skipped("WhatsApp cannot play this as audio");
          }
          const isOgg = baseMediaType(audio.mediaType) === "audio/ogg";
          // Meta takes Ogg only as mono Opus, so anything else would fail on delivery.
          if (isOgg && !isMonoOpus(audio.bytes)) {
            return skipped("WhatsApp plays Ogg only as mono Opus");
          }
          const sent = await sendUploaded({
            conversation,
            file: audio,
            kind: "audio",
            fields: isOgg ? { voice: true } : {},
            ctl,
          });
          if (!isOgg) {
            return landedAs(
              sent,
              "audio file",
              "a voice note has to be Ogg with Opus"
            );
          }
          return audio.bytes.byteLength > mediaLimits.voiceInlineBytes
            ? landedAs(
                sent,
                "voice note with a download arrow",
                "WhatsApp shows a play button up to 512 KB"
              )
            : sent;
        }
      );
    },

    askChoice(conversation, prompt, options, idempotencyKey, ctl) {
      return onceOnly(conversation.conversationId, idempotencyKey, async () => {
        if (options.length === 0) return skipped("no options to show");
        // Asking for a number is how someone shows which lane they are in, so the
        // lane does not stop it. Meta draws this button itself, with its own label.
        if (options.some((option) => option.requests === "contact")) {
          if (!windowIsOpen(readHint(conversation), deps.now())) {
            return windowClosed;
          }
          return sendTo(
            conversation.conversationId,
            {
              type: "interactive",
              interactive: {
                type: "request_contact_info",
                body: { text: prompt },
                action: { name: "request_contact_info" },
              },
            },
            ctl
          );
        }
        const barrier = barrierTo(conversation);
        if (barrier) return barrier;
        const form = choiceForm(prompt, options);
        return form.kind === "interactive"
          ? sendTo(
              conversation.conversationId,
              { type: "interactive", interactive: form.interactive },
              ctl
            )
          : landedAs(
              await sendWords(conversation, form.text, ctl),
              "numbered text",
              "too many options, or too long, for buttons or a list"
            );
      });
    },

    handoff(conversation, purpose, url, idempotencyKey, ctl) {
      return onceOnly(conversation.conversationId, idempotencyKey, async () => {
        const barrier = barrierTo(conversation);
        if (barrier) return barrier;
        // A person's account or money is on the far side of this.
        if (URL.parse(url)?.protocol !== "https:") {
          return { mode: "blocked", reason: "policy" };
        }
        const wording = handoffWording[purpose];
        return sendTo(
          conversation.conversationId,
          {
            type: "interactive",
            interactive: {
              type: "cta_url",
              body: { text: wording.prompt },
              action: {
                name: "cta_url",
                parameters: { display_text: wording.button, url },
              },
            },
          },
          ctl
        );
      });
    },

    // WhatsApp has no edit for a one-to-one message, so a correction is a new one; asked for in
    // place only (a forget's, FGT9), nothing goes.
    async edit(message, text, ctl, options) {
      if (options?.inPlaceOnly === true) {
        return skipped("WhatsApp cannot edit a message");
      }
      const barrier = barrierTo(message.conversation);
      if (barrier) return barrier;
      return landedAs(
        await sendWords(message.conversation, text, ctl),
        "new message",
        "WhatsApp cannot edit a message"
      );
    },

    unsend: () => Promise.resolve(skipped("WhatsApp cannot unsend a message")),

    /**
     * The one way to open a conversation: an approved template, named by the intent's
     * purpose, with its text as the one variable. Nothing else goes out past the window.
     */
    // Walking to a point in Google Maps, which opens its app on either phone or its page (LOC4).
    placeLink(_conversation, point) {
      const destination = `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
      return Promise.resolve(
        `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=walking`
      );
    },

    initiate(target, intent, ctl) {
      return onceOnly(target.address, intent.idempotencyKey, async () => {
        const id = target.address.replace(/^\+/u, "");
        if (laneOf({ id }) !== "general_purpose") {
          return { mode: "blocked", reason: "market" };
        }
        if (!templateNamePattern.test(intent.purpose)) {
          return { mode: "blocked", reason: "policy" };
        }
        return sendTo(
          id,
          {
            type: "template",
            template: {
              name: intent.purpose,
              language: { code: intent.language ?? defaultTemplateLanguage },
              components: intent.text
                ? [
                    {
                      type: "body",
                      parameters: [{ type: "text", text: intent.text }],
                    },
                  ]
                : [],
            },
          },
          ctl
        );
      });
    },

    /**
     * A media id in a webhook lasts 7 days and each link from it lasts 5 minutes, so a
     * link is asked for at the moment it is used. Undefined means the file has gone.
     */
    async fetchAttachment(_conversation, attachment, ctl) {
      const { phoneNumberId } = credentials();
      const lookup = new URL(
        `${apiRoot}/${encodeURIComponent(attachment.reference)}`
      );
      lookup.searchParams.set("phone_number_id", phoneNumberId);
      const link = await call(lookup.href, { method: "GET" }, ctl);
      if (link.status === 404) return undefined;
      if (!link.ok) throw await refusedCall(link);
      const parsed = mediaLinkSchema.safeParse(await link.json());
      if (!parsed.success || !isMetaMediaUrl(parsed.data.url)) {
        throw new PortError(
          "whatsapp.media_link",
          "The Cloud API gave a media link this will not follow."
        );
      }
      if ((parsed.data.file_size ?? 0) > mediaLimits.documentBytes) {
        return undefined;
      }
      const file = await call(parsed.data.url, { method: "GET" }, ctl);
      if (file.status === 404) return undefined;
      if (!file.ok) throw await refusedCall(file);
      const bytes = await readUpTo(file, mediaLimits.documentBytes);
      return (
        bytes && {
          bytes,
          mediaType: parsed.data.mime_type ?? attachment.mediaType,
          name: attachment.name,
        }
      );
    },

    // Webhooks are the only source of events.
    onEvent: () => Promise.resolve(),

    receiveWebhook(webhook) {
      return Promise.resolve(
        webhook.method === "GET" ? verify(webhook) : receive(webhook)
      );
    },
  };
}
