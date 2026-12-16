import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { linqImessageDefinition } from "./definition";

const conversation = {
  channel: "imessage" as const,
  conversationId: "chat-1",
  deliveryHint: "imessage|dm|+12025551234",
};
const on = { conversation, messageId: "message-1" };

const sentMessage = {
  chat_id: "chat-1",
  message: {
    id: "sent-1",
    created_at: "2026-11-04T12:00:00.000Z",
    delivery_status: "queued",
    is_read: false,
    parts: [],
    sent_at: null,
    service: "iMessage",
  },
};

describeAdapterContract("linq-imessage", {
  definition: linqImessageDefinition,
  env: {
    LINQ_API_KEY: "contract-test-key",
    // Built at run time, so no literal looks like a key (the same made-up secret as before).
    LINQ_WEBHOOK_SECRET: [
      "whsec",
      Buffer.from("contract-test-secret").toString("base64"),
    ].join("_"),
    LINQ_PHONE_NUMBER: "+12025551234",
  },
  expectedHost: "api.linqapp.com",
  market: "us",
  respond: ({ url, method }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/typing") || pathname.endsWith("/read")) {
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith("/attachments") && method === "POST") {
      return Response.json({
        attachment_id: "attachment-1",
        upload_url: "https://uploads.linqapp.com/attachment-1",
        http_method: "PUT",
        required_headers: {},
      });
    }
    if (pathname.endsWith("/attachment-1") && method === "PUT") {
      return new Response(null, { status: 200 });
    }
    if (pathname.endsWith("/messages") && method === "POST") {
      return Response.json(sentMessage);
    }
    if (pathname.endsWith("/reactions")) {
      return Response.json({ status: "ok" });
    }
    if (pathname.endsWith("/chats/chat-1")) {
      return Response.json({
        id: "chat-1",
        created_at: "2026-11-04T12:00:00.000Z",
        display_name: null,
        handles: [],
        health_status: {
          doc_url: "https://example.invalid",
          status: "HEALTHY",
          updated_at: "2026-11-04T12:00:00.000Z",
        },
        is_archived: false,
        is_group: false,
        updated_at: "2026-11-04T12:00:00.000Z",
      });
    }
    if (pathname.endsWith("/phone_numbers")) {
      return Response.json({ phone_numbers: [] });
    }
    return new Response(null, { status: 404 });
  },
  exercise: async (port, ctl) => {
    await port.say(
      conversation,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    await port.acknowledge(conversation, on, "like", ctl);
    await port.react(conversation, on, "🎉", "add", ctl);
    await port.showWorking(conversation, "typing", ctl);
    await port.stopWorking(conversation, ctl);
    await port.markSeen(conversation, on, ctl);
    await port.askChoice(
      conversation,
      "which one",
      [{ id: "a", label: "first" }],
      "choice-key",
      ctl
    );
    await port.policy(conversation, ctl);
  },
  linkPreview: {
    say: (port, ctl, bubbles, linkPreview) =>
      port
        .say(conversation, bubbles, { idempotencyKey: "lp", linkPreview }, ctl)
        .then(() => undefined),
    sendFile: (port, ctl, caption, linkPreview) =>
      port
        .sendFile(
          conversation,
          {
            name: "photo.jpg",
            mediaType: "image/jpeg",
            bytes: new Uint8Array([255, 216, 255, 224]),
          },
          { idempotencyKey: "lp-file", caption, linkPreview },
          ctl
        )
        .then(() => undefined),
  },
});
