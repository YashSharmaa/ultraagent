/** The adapter with real wiring against the fake Cloud API, on a clock a test can move. */
import type { ConversationRef, InboundMessage } from "@core/ports/channel";
import type { ChannelEvent, WebhookReceipt } from "@core/ports/channel";
import type { AdapterDeps } from "@core/ports/common";
import { fakeCloudEnv } from "@tests/helpers/fake-whatsapp-cloud";
import { writeHint } from "../conversation";
import { createWhatsappCloudPort } from "../port";

export const testNow = Date.parse("2026-11-10T12:00:00Z");
export const hourMs = 60 * 60 * 1000;
export const ctl = { market: "eu", signal: new AbortController().signal };

/** A German number's id: on Meta's list, and with nothing in it to look up. */
export const germanId = "DE.13491208655302741918";

export function testClock(start = testNow) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    },
  };
}

export function portOn(
  fetchFor: typeof fetch,
  options: {
    readonly now?: () => number;
    readonly env?: AdapterDeps["env"];
  } = {}
) {
  return createWhatsappCloudPort({
    env: options.env ?? fakeCloudEnv,
    fetch: fetchFor,
    now: options.now ?? (() => testNow),
    routeFor: () => {
      throw new Error("A channel reads no model route.");
    },
  });
}

/** A thread as a webhook left it: someone wrote this long ago, in this message. */
export function threadWith(
  id: string,
  options: {
    readonly lastInboundAt?: number;
    readonly lastInboundId?: string;
    readonly phoneSignal?: string;
  } = {}
): ConversationRef {
  return {
    channel: "whatsapp",
    conversationId: id,
    deliveryHint: writeHint({
      lastInboundId: options.lastInboundId ?? "wamid.IN1",
      lastInboundAt: options.lastInboundAt ?? testNow - 60_000,
      phoneSignal: options.phoneSignal,
    }),
  };
}

export function eventsOf(receipt: WebhookReceipt): readonly ChannelEvent[] {
  if (receipt.outcome !== "accepted") {
    throw new Error(`The webhook was refused with ${String(receipt.status)}.`);
  }
  return receipt.events;
}

export function onlyInbound(receipt: WebhookReceipt): InboundMessage {
  const [event, ...rest] = eventsOf(receipt);
  if (rest.length > 0 || event?.type !== "message.in") {
    throw new Error("Expected one inbound message.");
  }
  return event;
}

/** A Unix timestamp as Meta writes one. */
export const metaTime = (at: number) => String(Math.floor(at / 1000));

/** Ogg's first page with an Opus header in it, as an encoder writes one. */
export function oggOpusFile(
  options: { readonly channels?: number; readonly totalBytes?: number } = {}
) {
  const head = Uint8Array.from([
    ...new TextEncoder().encode("OggS"),
    ...Array.from({ length: 22 }, () => 0),
    1,
    19,
    ...new TextEncoder().encode("OpusHead"),
    1,
    options.channels ?? 1,
  ]);
  const file = new Uint8Array(Math.max(head.length, options.totalBytes ?? 0));
  file.set(head);
  return file;
}
