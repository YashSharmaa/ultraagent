import { createMessagingChannel } from "@agent/lib/messaging/channel";

/**
 * iMessage, on the one messaging channel. Everything a person experiences is shared with
 * the other channels, and Linq's own API stays behind the adapter.
 */
export default createMessagingChannel({
  channel: "imessage",
  path: "/webhooks/imessage",
});
