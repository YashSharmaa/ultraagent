/**
 * How a turn starts on a chat channel from a route that holds no webhook of it: a sweep, or the mail
 * route's message from someone who wrote by email (EMC1). It goes through the channel's own
 * `receive`, whose words go as words only, never as an answer to anything open (LPA1), and
 * through the registry's door: their words as a person's turn, with the turn's notes, on the
 * ledger for their conversation (PRG257; the registry release's merge, PRG297).
 */
import type { ScheduleToFn } from "eve/schedules";
import imessage from "@agent/channels/imessage";
import simulator from "@agent/channels/simulator";
import telegram from "@agent/channels/telegram";
import whatsapp from "@agent/channels/whatsapp";
import type { ChannelId } from "@core/control-plane/types";
import { personTurn, sendThrough } from "@agent/lib/registry/eve-words";
import type { TurnSender } from "./inbound";

/** Every channel a turn can start on from elsewhere. Each real channel adds itself here. */
const channels = { simulator, imessage, telegram, whatsapp } as const;

export function turnSenderFor(to: ScheduleToFn, channel: ChannelId) {
  if (
    channel !== "simulator" &&
    channel !== "imessage" &&
    channel !== "telegram" &&
    channel !== "whatsapp"
  ) {
    return undefined;
  }
  const destination = channels[channel];
  return (conversationId: string): TurnSender => {
    let restart = false;
    return {
      send: async (text, options) => {
        // Their words and the turn's notes on the ledger for their conversation first, through the
        // registry's door (PRG257, PRG297).
        const ledger = { conversationId };
        await sendThrough(
          to,
          destination,
          { conversationId, restart },
          await personTurn(text, options.context, ledger),
          {
            auth: options.auth,
            idempotencyKey: options.idempotencyKey,
            title: options.title,
          }
        );
      },
      restart: () => {
        restart = true;
        return Promise.resolve();
      },
    };
  };
}
