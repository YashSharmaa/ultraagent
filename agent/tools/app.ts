import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { appViews } from "@core/app/model";
import { db } from "@db";
import { identityOn } from "@db/services/channel-links";
import { sendApp } from "@agent/lib/app/chat";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { whenLinkSaid } from "@agent/lib/web-link";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const openAppWords = toolWords("tool/open-app");

/**
 * The app (wave 9, 9D; decision AP3): one button that opens, inside the chat, what waits on them
 * with every term, their board, their pages to read and edit, their memory, their accounts and
 * channels, and their data with delete and its status. A richer view only: everything in it works
 * in chat too (rule 4). Its link goes straight to their chat, minted and sent in code, so no model
 * sees it.
 */
export const openApp = registeredTool("tool/open-app", {
  availableInSubagents: false,
  inputSchema: z.object({
    view: z.enum(appViews).optional().describe(openAppWords.parameter("view")),
  }),
  endsTurn: whenLinkSaid,
  async execute(input, context) {
    const { auth } = context.session;
    const turn = turnAttributes(auth);
    const principal = auth.current?.principalId ?? auth.initiator?.principalId;
    if (!turn || !principal || turn.inGroup === true) {
      return {
        said: false,
        note: "This only works in a direct conversation with the person themselves.",
      };
    }
    const userId = principal.replace(/^better-auth:/u, "");
    const identity = await identityOn(db, { userId, channel: turn.channel });
    if (!identity) {
      return {
        said: false,
        note: "This only works in a conversation with the person themselves.",
      };
    }
    const sent = await sendApp({
      userId,
      channel: turn.channel,
      externalId: identity.externalId,
      market: turn.market,
      subjectHash: turn.subjectHash,
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      key: `${turn.turnKey}:reply:app`,
      turnKey: turn.turnKey,
      view: input.view,
    });
    switch (sent) {
      case "sent":
        return {
          said: true,
          note: "Their app is with them as a button in this chat. You never see its link. Add nothing.",
        };
      case "off":
      case "no_address":
        return {
          said: true,
          note: "They have been told in fixed words why the app cannot open here, and that everything in it works in chat. Add nothing, and do what they wanted in chat if they asked for something.",
        };
      default:
        return {
          said: false,
          note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
        };
    }
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: { open_app: openApp },
  })
);
