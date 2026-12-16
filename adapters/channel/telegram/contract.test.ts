import type { JsonValue } from "@core/control-plane/types";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { telegramDefinition } from "./definition";

const sentMessage = {
  ok: true,
  result: {
    message_id: 11,
    date: 1_793_800_000,
    chat: { id: 1, type: "private" },
  },
};

function reply(body: JsonValue) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** Each intent in its own chat, so the one second between messages adds up to nothing. */
const chat = (conversationId: string) => ({
  channel: "telegram" as const,
  conversationId,
});

describeAdapterContract("telegram", {
  definition: telegramDefinition,
  env: {
    TELEGRAM_BOT_TOKEN: "123456:contract-test-token",
    TELEGRAM_WEBHOOK_SECRET_TOKEN: "contract-test-secret",
  },
  expectedHost: "api.telegram.org",
  respond: ({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.startsWith("/file/")) return new Response("file bytes");
    if (pathname.endsWith("/getFile")) {
      return reply({
        ok: true,
        result: { file_id: "f", file_path: "photos/file_1.jpg" },
      });
    }
    return reply(
      /\/(?:send(?:Message|Photo|Document|Video|Voice)|editMessageText)$/u.test(
        pathname
      )
        ? sentMessage
        : { ok: true, result: true }
    );
  },
  exercise: async (port, ctl) => {
    const file = {
      name: "report.pdf",
      mediaType: "application/pdf",
      bytes: new Uint8Array([1, 2, 3]),
    };
    const on = { conversation: chat("1"), messageId: "5" };
    await port.say(
      chat("1"),
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    await port.acknowledge(chat("1"), on, "like", ctl);
    await port.react(chat("1"), on, "🔥", "add", ctl);
    await port.markSeen(chat("1"), on, ctl);
    const working = await port.showWorking(chat("2"), "typing", ctl);
    await working.stop();
    await port.stopWorking(chat("2"), ctl);
    await port.sendFile(chat("3"), file, { idempotencyKey: "f" }, ctl);
    await port.sendVoice(
      chat("4"),
      { ...file, name: "note.ogg", mediaType: "audio/ogg" },
      { idempotencyKey: "v" },
      ctl
    );
    await port.askChoice(
      chat("5"),
      "Which?",
      [{ id: "a", label: "A" }],
      "c",
      ctl
    );
    await port.handoff(chat("6"), "oauth", "https://example.com/x", "h", ctl);
    await port.edit({ conversation: chat("7"), messageId: "5" }, "new", ctl);
    await port.unsend({ conversation: chat("8"), messageId: "5" }, ctl);
    await port.initiate(
      { channel: "telegram", address: "9" },
      { purpose: "test", idempotencyKey: "i", text: "hello" },
      ctl
    );
    await port.fetchAttachment?.(
      chat("10"),
      { kind: "image", mediaType: "image/jpeg", reference: "f" },
      ctl
    );
  },
  linkPreview: {
    say: (port, ctl, bubbles, linkPreview) =>
      port
        .say(chat("11"), bubbles, { idempotencyKey: "lp", linkPreview }, ctl)
        .then(() => undefined),
  },
});
