/**
 * Where mail to the agent's own address comes in (decisions AM1 to AM8). The vendor posts here
 * when a mail arrives, and nothing is read before its signature passes. A webhook is metadata
 * only, so a big one is something else: anything over 64 KB is refused unread. See
 * `agent/lib/agent-mail/inbound.ts`. A mail the person wrote themselves becomes a turn in their own
 * chat (EMC1), started through the chat channel's own way in and run behind this route's answer.
 */
import { defineChannel, POST } from "eve/channels";
import { acceptAgentMailWebhook } from "@agent/lib/agent-mail/inbound";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnSenderFor } from "@agent/lib/messaging/turn-sender";

const webhookLimitBytes = 64 * 1024;

async function bodyOf(request: Request) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > webhookLimitBytes) return undefined;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > webhookLimitBytes ? undefined : bytes;
}

export default defineChannel({
  routes: [
    POST("/webhooks/agent-mail", async (request, { to, waitUntil }) => {
      const body = await bodyOf(request).catch(() => undefined);
      if (!body) return new Response(null, { status: 413 });
      try {
        const { status } = await acceptAgentMailWebhook(
          {
            method: request.method,
            url: request.url,
            headers: Object.fromEntries(request.headers.entries()),
            body,
          },
          {
            senderFor: (channel) => turnSenderFor(to, channel),
            waitUntil: (work) => {
              waitUntil(work);
            },
          }
        );
        return new Response(null, { status });
      } catch (cause) {
        logFailure("agent mail webhook", cause);
        return new Response(null, { status: 503 });
      }
    }),
  ],
});
