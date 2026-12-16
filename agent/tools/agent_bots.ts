/**
 * Which bots on the chat channel may reach the person ("P4b"; agents round 2, step s3; decision
 * AGR-s3-1). Opt-in, one bot at a time by its username: none until they name one, and none while
 * their address for other agents is off, since the list goes with it. A bot they allowed reaches
 * them only by naming that address, within its rate, screened, as one message in their chat that
 * does nothing by itself; `agent-request-answer` answers it after their yes to the exact words.
 * A change asks first. Only on the person's own turn in their own chat, never in a group or for a
 * worker, asked of the gate as them (`peerTurnOwner`, AGB-gate-5), and offered only where
 * `telegramBotPeers` is on (`withSwitchOn`), so a launch market's turn keeps its room (AGR-s2-5).
 */
import { z } from "zod";
import { agentProtocols } from "@config/settings";
import { personAddressOf } from "@core/agent-protocols/a2a";
import { peerFacingInput } from "@core/agent-protocols/context-split";
import { botUsernameOf } from "@core/agent-protocols/telegram-bots";
import { db } from "@db";
import { allowBot, handleOf } from "@db/services/agent-peers";
import { publicOrigin } from "@shared/environment/origin";
import { botPeersFeature } from "@agent/lib/a2a/telegram-bots";
import { peerTurnOwner } from "@agent/lib/a2a/turn";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { toolWords } from "@agent/lib/registry/define";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";

const botsWords = toolWords("tool/agent-bots");

const inputSchema = z.object(
  peerFacingInput("agent-bots", {
    allow: z.string().max(40).optional().describe(botsWords.parameter("allow")),
    remove: z
      .string()
      .max(40)
      .optional()
      .describe(botsWords.parameter("remove")),
  })
);
type Input = z.infer<typeof inputSchema>;

const changes = (input: Input) =>
  input.allow !== undefined || input.remove !== undefined;

const named = (raw: string | undefined) =>
  raw === undefined ? undefined : (botUsernameOf(raw) ?? raw);

export const agentBots = registeredTool("tool/agent-bots", {
  availableInSubagents: false,
  inputSchema,
  approval: {
    request: ({ toolInput }) =>
      toolInput !== undefined && changes(toolInput)
        ? "user-approval"
        : "not-applicable",
    prompt: ({ input }) =>
      [
        input.allow === undefined
          ? ""
          : `Okay to let the bot @${named(input.allow) ?? ""} send you requests? What it sends comes here first and does nothing unless you say so.`,
        input.remove === undefined
          ? ""
          : `Okay to stop the bot @${named(input.remove) ?? ""} reaching you?`,
      ]
        .filter((part) => part !== "")
        .join("\n\n"),
  },
  async execute(input, context) {
    const owner = await peerTurnOwner(context, botPeersFeature);
    if (!owner) {
      return {
        changed: false,
        note: "This only works for the person themselves.",
      };
    }
    const now = new Date();
    const allow = named(input.allow);
    const remove = named(input.remove);
    if (
      (allow !== undefined && botUsernameOf(allow) === undefined) ||
      (remove !== undefined && botUsernameOf(remove) === undefined)
    ) {
      return {
        changed: false,
        note: "That is not a bot's username: it ends in “bot”, like @example_bot. Nothing changed.",
      };
    }
    // At most two changes, in the order asked: an allow, then a removal.
    const allowed =
      allow !== undefined &&
      (await allowBot(db, {
        userId: owner.userId,
        bot: allow,
        allowed: true,
        now,
      }));
    const removed =
      remove !== undefined &&
      (await allowBot(db, {
        userId: owner.userId,
        bot: remove,
        allowed: false,
        now,
      }));
    const changed = allowed || removed;
    const found = await handleOf(db, owner.userId, now);
    const origin = publicOrigin();
    if (!found || origin === undefined) {
      return {
        on: false,
        changed,
        note: "Their address for other AI agents is off, so no bot can reach them. Turn it on with agent-handle first, which asks.",
      };
    }
    return {
      on: true,
      changed,
      bots: found.bots.map((bot) => `@${bot}`),
      address: personAddressOf(origin, found.handle),
      how: `An allowed bot writes to this chat's bot with their address first, then its words. At most ${String(agentProtocols.telegramBots.perBotPerHour)} messages an hour from one bot.`,
    };
  },
});

/** Offered where their market has `telegramBotPeers` on (`withSwitchOn`; AGR-s3-1). */
export default defineDynamic(async (context) => {
  const found = buyerOf(context.session.auth);
  const tools = { "agent-bots": agentBots };
  return resolveModeTools(context, {
    interactive:
      found === undefined ? tools : withSwitchOn(found.turn.market, tools),
  });
});
