/**
 * Where Gmail's push comes in, through a Cloud Pub/Sub push subscription (decisions GPU1, GPU2). The
 * subscription signs each push with an OIDC token for this route's exact URL, as its service
 * account; nothing is read before that token is proven against Google's published keys, and
 * anything unproven is refused (fails closed). A proven push is acked at once and its work runs
 * after the answer (`waitUntil`), never inline: Pub/Sub wants its answer within seconds, and the
 * ping says only that a mailbox changed. The door is closed (404) where no market has `mailPush` on
 * or the push is not wired. A ping is a few hundred bytes, so a body past the cap is refused unread.
 * See `agent/lib/mail-push/ping.ts`.
 */
import { defineChannel, POST } from "eve/channels";
import { productionComposition } from "@compose/production";
import { mailPush } from "@config/settings";
import { takePing } from "@agent/lib/mail-push/ping";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";

async function bodyOf(request: Request) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > mailPush.bodyCapBytes) return undefined;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > mailPush.bodyCapBytes ? undefined : bytes;
}

export default defineChannel({
  routes: [
    POST("/webhooks/mail-push/google", async (request, { waitUntil }) => {
      const body = await bodyOf(request).catch(() => undefined);
      if (!body) return new Response(null, { status: 413 });
      try {
        const door = await productionComposition.openMailPushDoor();
        if (!door) return new Response(null, { status: 404 });
        const receipt = await door.receive(
          {
            method: request.method,
            url: request.url,
            headers: Object.fromEntries(request.headers.entries()),
            body,
          },
          { market: "door", signal: AbortSignal.timeout(5000) }
        );
        traceMetric("mail_push.ping", 1, {
          outcome: receipt.outcome === "accepted" ? "accepted" : receipt.reason,
        });
        if (receipt.outcome === "rejected") {
          return new Response(null, { status: receipt.status });
        }
        waitUntil(
          takePing(receipt.ping).catch((cause: unknown) => {
            logFailure("mail push", cause);
          })
        );
        // Pub/Sub takes any 2xx as its ack.
        return new Response(null, { status: 204 });
      } catch (cause) {
        logFailure("mail push", cause);
        return new Response(null, { status: 503 });
      }
    }),
  ],
});
