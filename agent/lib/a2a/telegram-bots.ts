/**
 * Other bots on the chat channel, as peers ("P4b"; agents round 2, step s3; decision AGR-s3-1). A
 * bot that writes to ours (Telegram's bot-to-bot messages, Bot API 10.0) reaches one of our people
 * only as an A2A agent does: its first word names the handle they turned on, the gate serves them
 * `a2aInbound` and `telegramBotPeers` as them, they allowed that bot by its username, they have not
 * blocked it, and it is within its rates (per handle, as an agent's, and across every handle). Then
 * its words are screened and become one message in their chat that does nothing by itself, as any
 * agent's request does (`takeRequest`). The bot is told only that it was passed on; anything that
 * does not hold is told nothing, so a bot learns nobody's handle, nor whether it was refused. Their
 * answer goes back to that bot's chat only after their yes to its exact words
 * (`agent-request-answer`, `sendBotAnswer`).
 */
import { agentPeersCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import {
  botOfPeer,
  botPeerOf,
  botUsernameOf,
  readBotMessage,
} from "@core/agent-protocols/telegram-bots";
import { everyBubbleLanded } from "@core/ports/channel";
import type { ChannelEvent } from "@core/ports/channel";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import { sayWithNoRecord } from "../messaging/delivery";
import { logFailure } from "../messaging/trace";
import { personStack } from "../person-stack";
import { handleOwnerOf, takeRequest, withinRates } from "./inbound";

const { a2a, telegramBots } = agentProtocols;

export const botPeersFeature = "telegramBotPeers";

type BotMessage = Extract<ChannelEvent, { readonly type: "peer.bot" }>;

/** How long one bot's ack may take to go. */
const ackMs = 10_000;

/** Every handle together, per bot: a bot that tries many handles is held as one program. */
function botWithinRate(bot: string) {
  return takeRequestSlot(db, {
    door: "tg_bot",
    source: bot,
    windowMs: 3_600_000,
    perSource: telegramBots.perBotPerHour,
    perEveryone: 1_000_000,
    now: Date.now(),
  }).catch(() => false);
}

/** One day's chat with one bot is one exchange, for the cap on our side's turns (AGR-s3-2). */
const exchangeOf = (bot: string, at: Date) =>
  `${bot}:${at.toISOString().slice(0, 10)}`;

/**
 * Takes one bot's message, or nothing. Never throws: whatever fails, the bot is told nothing and
 * the operator's log says why.
 */
export async function takeBotMessage(event: BotMessage): Promise<void> {
  try {
    const bot = botUsernameOf(event.botUsername);
    if (
      bot === undefined ||
      event.conversation.conversationId !== event.botId
    ) {
      return;
    }
    if (!(await botWithinRate(bot))) return;
    const read = readBotMessage(event.text, a2a.requestChars);
    if (read === undefined) return;
    const now = new Date();
    const owner = await handleOwnerOf(read.handle, now);
    if (owner === undefined) return;
    const peer = botPeerOf(bot);
    if (!owner.bots.includes(bot) || owner.blocked.includes(peer)) return;
    const asThem = personStack({
      market: owner.market,
      subject: owner.subjectHash,
    });
    if (!(await asThem.serves(botPeersFeature))) return;
    if (!(await withinRates(owner, peer))) return;
    const taken = await takeRequest(
      owner,
      peer,
      {
        messageId: event.message.messageId,
        contextId: exchangeOf(bot, now),
        text: read.words,
        skill: undefined,
      },
      { channel: "telegram", conversationId: event.conversation.conversationId }
    );
    if (taken.outcome !== "task") return;
    // A bot is no person: the line goes with no record and no notice, through delivery's own
    // send, under the person's subject.
    await sayWithNoRecord({
      market: owner.market,
      conversation: event.conversation,
      text: agentPeersCopy.botTaken,
      key: `a2a-bot-taken:${taken.task.taskId}`,
      ctl: asThem.ctl(AbortSignal.timeout(ackMs)),
    });
  } catch (cause) {
    logFailure("bot peer message", cause);
  }
}

/** Who a person-scoped send is for: their market, and a `ctl` that carries their subject. */
interface Sender {
  readonly market: string;
  readonly ctl: ReturnType<typeof personStack>["ctl"];
}

/**
 * Their answer, after their yes to its exact words, to the bot that asked, in its own chat: sent
 * as them, once (keyed on the request), and only to a request a bot sent. False where it did not go.
 */
export async function sendBotAnswer(
  sender: Sender,
  request: {
    readonly taskId: string;
    readonly peerOrigin: string;
    readonly via?:
      | { readonly channel: "telegram"; readonly conversationId: string }
      | undefined;
  },
  words: string
) {
  if (
    botOfPeer(request.peerOrigin) === undefined ||
    request.via === undefined
  ) {
    return false;
  }
  try {
    const outcomes = await sayWithNoRecord({
      market: sender.market,
      conversation: {
        channel: request.via.channel,
        conversationId: request.via.conversationId,
      },
      text: words,
      key: `a2a-bot-answer:${request.taskId}`,
      ctl: sender.ctl(AbortSignal.timeout(ackMs)),
    });
    return everyBubbleLanded(outcomes);
  } catch (cause) {
    logFailure("bot peer answer", cause);
    return false;
  }
}
