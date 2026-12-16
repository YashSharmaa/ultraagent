/**
 * A messaging app that is really a small HTTP server on this machine. It behaves
 * like a real provider where it matters: webhooks are signed, sends go over HTTP and
 * can fail, and nothing is shared with the client but what is on the wire.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type {
  Bubble,
  ChannelPort,
  ConversationCapabilities,
  ConversationRef,
  InboundWebhook,
  Outcome,
  WebhookReceipt,
  WorkingKind,
} from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";

export const signatureHeader = "x-simulator-signature";
export const timestampHeader = "x-simulator-timestamp";

/** Old enough to absorb a clock skew, short enough to make a replay useless. */
const signatureToleranceMs = 5 * 60 * 1000;

const inboundSchema = z.strictObject({
  eventId: z.string().min(1).max(256),
  conversationId: z.string().min(1).max(256),
  messageId: z.string().min(1).max(256),
  senderId: z.string().min(1).max(256),
  text: z.string().max(20_000),
  callbackUrl: z.url(),
  occurredAt: z.iso.datetime(),
  // Stand-ins for what a real channel proves or states about a sender.
  verifiedPhone: z.string().optional(),
  timezone: z.string().optional(),
  transport: z.enum(["simulator", "sms"]).default("simulator"),
});

/**
 * The client lives on this machine. A callback anywhere else is an SSRF attempt, but for the one
 * `host:port` an operator names in SIMULATOR_CALLBACK_HOST: a stack rehearsal's harness, which a
 * replica in another container cannot reach on its own loopback (decision HS6). Outside production
 * that call goes through the trace proxy like every other; the adapter never runs in production.
 */
function isClientUrl(value: string, named: string | undefined) {
  try {
    const { hostname, host, protocol, username, password } = new URL(value);
    if (protocol !== "http:") return false;
    if (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "[::1]"
    ) {
      return true;
    }
    return (
      named !== undefined &&
      named.trim() !== "" &&
      host === named.trim() &&
      username === "" &&
      password === ""
    );
  } catch {
    return false;
  }
}

export function signPayload(
  secret: string,
  timestamp: string,
  body: Uint8Array
) {
  return createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex");
}

function signatureMatches(expected: string, given: string) {
  const left = Buffer.from(expected);
  const right = Buffer.from(given);
  return left.length === right.length && timingSafeEqual(left, right);
}

const capabilities: Readonly<ConversationCapabilities> = Object.freeze({
  reaction: {
    out: "native",
    in: "none",
    arbitraryEmoji: true,
    remove: true,
    maxPerMessage: 1,
  },
  typing: { out: "native", in: "none" },
  read: { out: "native", in: "none", groups: false },
  threadedReply: "none",
  media: {
    image: { out: "none", in: "none" },
    video: { out: "none", in: "none" },
    document: { out: "none", in: "none" },
    audio: { out: "none", in: "none" },
  },
  voiceNote: { out: "none", in: "none" },
  edit: { support: "none" },
  editMedia: "none",
  pin: "none",
  buttons: { url: "none", app: "none", copy: "none", callback: "none" },
  thumbnail: "none",
  unsend: { support: "none" },
  draftStream: "none",
  choices: { support: "emulated" },
  effect: "none",
  contactCard: "none",
  location: { share: "none", request: "none", live: "none" },
  group: { member: false },
  delivery: { sent: true, delivered: false, read: false, played: false },
  secureHandoff: "link",
  transport: "simulator",
} satisfies ConversationCapabilities);

const tapbacks: ReadonlyMap<string, string> = new Map([
  ["like", "👍"],
  ["love", "❤️"],
  ["laugh", "😂"],
  ["emphasize", "‼️"],
  ["thanks", "❤️"],
  ["celebrate", "🎉"],
  ["sad", "😢"],
  ["grief", "💔"],
  ["looking", "👀"],
  ["listening", "👂"],
  ["flight", "✈️"],
  ["reminder", "⏰"],
  ["data", "🔍"],
  ["job", "💼"],
  ["done", "✅"],
]);

const skipped = (reason: string): Outcome => ({ mode: "skipped", reason });

/** What goes to the client. A closed set, because it is the whole of this "wire". */
type ClientEvent =
  | {
      readonly type: "reaction";
      readonly messageId: string;
      readonly emoji: string;
      readonly tone?: string | undefined;
      readonly op: "add" | "remove";
    }
  | { readonly type: "seen"; readonly messageId: string }
  | {
      readonly type: "typing";
      readonly state: "on" | "off";
      readonly kind?: WorkingKind;
    }
  | {
      readonly type: "bubble";
      readonly id: string;
      readonly idempotencyKey: string;
      readonly index: number;
      readonly text: string;
    };

export function createSimulatorPort(deps: AdapterDeps): ChannelPort {
  const isClientCallback = (value: string) =>
    isClientUrl(value, deps.env.SIMULATOR_CALLBACK_HOST);
  async function post(
    conversation: ConversationRef,
    event: ClientEvent,
    ctl: Ctl
  ) {
    const url = conversation.deliveryHint;
    if (!url || !isClientCallback(url)) {
      throw new PortError(
        "simulator.no_callback",
        "This simulator conversation has no local client to reach."
      );
    }
    let response: Response;
    try {
      response = await deps.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: ctl.signal,
        body: JSON.stringify({
          conversationId: conversation.conversationId,
          at: deps.now(),
          ...event,
        }),
      });
    } catch (cause) {
      throw new PortError(
        "simulator.client_unreachable",
        "The simulator client could not be reached.",
        { cause }
      );
    }
    if (!response.ok) {
      throw new PortError(
        "simulator.client_error",
        `The simulator client answered ${String(response.status)}.`
      );
    }
    return response;
  }

  return {
    capabilities: () => Promise.resolve(capabilities),
    policy: () =>
      Promise.resolve({
        canSendFreeform: true,
        canInitiate: "no",
        budget: {},
      }),
    dataPath: () =>
      Promise.resolve({
        relay: [],
        relayRetention: "None. The client is on this machine.",
      }),

    async acknowledge(conversation, on, tone, ctl) {
      const emoji = tone ? tapbacks.get(tone) : undefined;
      if (!emoji) return skipped("no reaction for this tone");
      await post(
        conversation,
        {
          type: "reaction",
          messageId: on.messageId,
          emoji,
          tone,
          op: "add",
        },
        ctl
      );
      return { mode: "native" };
    },

    async markSeen(conversation, on, ctl) {
      await post(conversation, { type: "seen", messageId: on.messageId }, ctl);
      return { mode: "native" };
    },

    async showWorking(conversation, kind, ctl) {
      await post(conversation, { type: "typing", state: "on", kind }, ctl);
      return {
        stop: async () => {
          await post(conversation, { type: "typing", state: "off" }, ctl);
        },
      };
    },

    async stopWorking(conversation, ctl) {
      await post(conversation, { type: "typing", state: "off" }, ctl);
    },

    async say(conversation, bubbles: readonly Bubble[], options, ctl) {
      const outcomes: Outcome[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- Bubbles arrive in order, one at a time, like a real channel. */
      for (const [index, bubble] of bubbles.entries()) {
        const id = `${options.idempotencyKey}:${String(index)}`;
        await post(
          conversation,
          {
            type: "bubble",
            id,
            idempotencyKey: id,
            index,
            text: bubble.text,
          },
          ctl
        );
        outcomes.push({ mode: "native", id });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return outcomes;
    },

    async react(conversation, on, emoji, op, ctl) {
      await post(
        conversation,
        {
          type: "reaction",
          messageId: on.messageId,
          emoji,
          op,
        },
        ctl
      );
      return { mode: "native" };
    },

    sendFile: () => Promise.resolve(skipped("the simulator has no media")),
    sendVoice: () => Promise.resolve(skipped("the simulator has no media")),

    async askChoice(conversation, prompt, options, idempotencyKey, ctl) {
      await post(
        conversation,
        {
          type: "bubble",
          id: idempotencyKey,
          idempotencyKey,
          index: 0,
          text: [
            prompt,
            ...options.map(
              (option, index) => `${String(index + 1)}. ${option.label}`
            ),
          ].join("\n"),
        },
        ctl
      );
      return { mode: "degraded", as: "numbered text", reason: "no buttons" };
    },

    async handoff(conversation, purpose, url, idempotencyKey, ctl) {
      await post(
        conversation,
        {
          type: "bubble",
          id: idempotencyKey,
          idempotencyKey,
          index: 0,
          text: `${purpose}: ${url}`,
        },
        ctl
      );
      return { mode: "degraded", as: "link", reason: "no secure handoff" };
    },

    edit: () => Promise.resolve(skipped("the simulator cannot edit")),
    unsend: () => Promise.resolve(skipped("the simulator cannot unsend")),
    initiate: () =>
      Promise.resolve({ mode: "blocked", reason: "policy" } as const),

    // Webhooks are the only source of events.
    onEvent: () => Promise.resolve(),

    receiveWebhook(webhook: InboundWebhook): Promise<WebhookReceipt> {
      return Promise.resolve(receive(webhook));

      function receive(request: InboundWebhook): WebhookReceipt {
        const secret = deps.env.SIMULATOR_WEBHOOK_SECRET;
        const timestamp = request.headers[timestampHeader];
        const signature = request.headers[signatureHeader];
        if (!secret || !timestamp || !signature) {
          return { outcome: "rejected", status: 401 };
        }
        const age = Math.abs(deps.now() - Number(timestamp));
        if (!Number.isFinite(age) || age > signatureToleranceMs) {
          return { outcome: "rejected", status: 401 };
        }
        const expected = signPayload(secret, timestamp, request.body);
        if (!signatureMatches(expected, signature)) {
          return { outcome: "rejected", status: 401 };
        }

        // Nothing in the body is read before the signature has passed.
        let json: unknown;
        try {
          json = JSON.parse(new TextDecoder().decode(request.body));
        } catch {
          return { outcome: "rejected", status: 400 };
        }
        const parsed = inboundSchema.safeParse(json);
        if (!parsed.success || !isClientCallback(parsed.data.callbackUrl)) {
          return { outcome: "rejected", status: 400 };
        }

        const inbound = parsed.data;
        const conversation: ConversationRef = {
          channel: "simulator",
          conversationId: inbound.conversationId,
          deliveryHint: inbound.callbackUrl,
        };
        return {
          outcome: "accepted",
          events: [
            {
              type: "message.in",
              conversation,
              eventId: inbound.eventId,
              occurredAt: inbound.occurredAt,
              message: { conversation, messageId: inbound.messageId },
              senderId: inbound.senderId,
              transport: inbound.transport,
              text: inbound.text,
              attachments: [],
              verifiedPhone: inbound.verifiedPhone,
              timezone: inbound.timezone,
            },
          ],
        };
      }
    },
  };
}
