import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { fakeCloudEnv } from "@tests/helpers/fake-whatsapp-cloud";
import { writeHint } from "./conversation";
import { whatsappCloudDefinition } from "./definition";

const now = Date.parse("2026-11-10T12:00:00Z");

const conversation = {
  channel: "whatsapp" as const,
  conversationId: "DE.13491208655302741918",
  deliveryHint: writeHint({
    lastInboundId: "wamid.IN1",
    lastInboundAt: now - 60_000,
    phoneSignal: "49",
  }),
};

// Ogg's first page with an Opus header in it, one channel, with no audio after it.
const oggOpus = Uint8Array.from([
  ...new TextEncoder().encode("OggS"),
  ...Array.from({ length: 22 }, () => 0),
  1,
  19,
  ...new TextEncoder().encode("OpusHead"),
  1,
  1,
]);

describeAdapterContract("whatsapp-cloud", {
  definition: whatsappCloudDefinition,
  env: fakeCloudEnv,
  expectedHost: "graph.facebook.com",
  market: "eu",
  now,
  respond: (request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/media")) return Response.json({ id: "media-1" });
    if (pathname.endsWith("/settings")) {
      return Response.json({
        storage_configuration: {
          status: "IN_COUNTRY_STORAGE_ENABLED",
          data_localization_region: "DE",
        },
      });
    }
    return request.body.includes('"status":"read"')
      ? Response.json({ success: true })
      : Response.json({
          messaging_product: "whatsapp",
          contacts: [{ input: conversation.conversationId }],
          messages: [{ id: "wamid.OUT1" }],
        });
  },
  exercise: async (port, ctl) => {
    const on = { conversation, messageId: "wamid.IN1" };
    await port.say(
      conversation,
      [{ text: "hello" }],
      { idempotencyKey: "k1" },
      ctl
    );
    await port.acknowledge(conversation, on, "like", ctl);
    await port.react(conversation, on, "🙂", "add", ctl);
    await port.markSeen(conversation, on, ctl);
    await port.showWorking(conversation, "typing", ctl);
    await port.stopWorking(conversation, ctl);
    await port.askChoice(
      conversation,
      "Which one?",
      [
        { id: "a", label: "First" },
        { id: "b", label: "Second" },
      ],
      "k2",
      ctl
    );
    await port.handoff(
      conversation,
      "oauth",
      "https://agent.example/connect",
      "k3",
      ctl
    );
    await port.sendFile(
      conversation,
      {
        name: "note.pdf",
        mediaType: "application/pdf",
        bytes: new TextEncoder().encode("%PDF-"),
      },
      { idempotencyKey: "k4" },
      ctl
    );
    await port.sendVoice(
      conversation,
      { name: "note.ogg", mediaType: "audio/ogg", bytes: oggOpus },
      { idempotencyKey: "k5" },
      ctl
    );
    await port.initiate(
      { channel: "whatsapp", address: conversation.conversationId },
      { purpose: "agent_update", idempotencyKey: "k6", text: "It is done." },
      ctl
    );
    await port.dataPath(conversation, ctl);
  },
  linkPreview: {
    say: (port, ctl, bubbles, linkPreview) =>
      port
        .say(conversation, bubbles, { idempotencyKey: "lp", linkPreview }, ctl)
        .then(() => undefined),
  },
});
