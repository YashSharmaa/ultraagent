import { GET } from "eve/channels";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { createMessagingChannel } from "@agent/lib/messaging/channel";

const path = "/webhooks/whatsapp";

/** Meta sends up to 3 MB. Past that, a webhook is not Meta's. */
const maxWebhookBytes = 3 * 1024 * 1024;

/**
 * Meta checks an address by GET before it sends anything to it. That goes through the
 * same door as the messages, so while this is off the address does not exist.
 */
const verification = GET(path, async (request) => {
  const door = await openDoor(productionComposition, "whatsapp");
  if (!door) return new Response(null, { status: 404 });
  const receipt = await door.receive(
    {
      method: "GET",
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body: new Uint8Array(),
    },
    { market: "door", signal: request.signal }
  );
  if (receipt.outcome === "rejected") {
    return new Response(null, { status: receipt.status });
  }
  return new Response(receipt.respondWith?.body, {
    status: receipt.respondWith?.status ?? 200,
  });
});

/**
 * WhatsApp, on the one messaging channel. Which markets may use it, and what someone
 * outside its lane hears, is the control plane's to say, and the default config says no
 * to everyone.
 */
export default createMessagingChannel({
  channel: "whatsapp",
  path,
  maxWebhookBytes,
  extraRoutes: [verification],
});
