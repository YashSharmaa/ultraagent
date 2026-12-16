/**
 * The two monitor commands answered with no model. "my monitors" (or /monitors) lists what is being
 * watched, and "stop all monitors" stops all of it, at once, whatever any model would make of it
 * (decision MN8). Whole messages in English, as a stop is (T2); anything else reaches the model,
 * which has `monitors-list` and `monitors-update`. Answered here with a reply of its own, like
 * `passProactiveWords`, and a forwarded message never commands anything.
 */
import type { InboundMessage } from "@core/ports/channel";
import { monitorCommandOf, listText, stoppedText } from "@core/monitors/words";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { listMonitors, stopAllMonitors } from "@db/services/monitors";
import { sendOwed } from "../messaging/delivery";
import { monitorCopyOf } from "./switch";

export async function passMonitorWords(input: {
  readonly message: InboundMessage;
  readonly subject: string;
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
}) {
  const { message } = input;
  if (message.forwarded === true) return undefined;
  const command = monitorCommandOf(message.text);
  if (command === undefined) return undefined;
  const scope = accessScopeForUser(`better-auth:${input.userId}`);
  const { plane } = await productionComposition.source.effective();
  const copy = monitorCopyOf(plane);
  const text =
    command === "list"
      ? listText(await listMonitors(db, scope), copy)
      : stoppedText(
          await stopAllMonitors(db, { scope, now: Date.now() }),
          copy
        );
  return async () => {
    await sendOwed({
      conversationId: input.conversationId,
      conversation: message.conversation,
      market: input.market,
      subjectHash: input.subject,
      key: `monitor-word:${message.eventId}`,
      body: text,
      bubbles: [text],
    });
  };
}
