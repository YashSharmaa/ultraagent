/**
 * Replying to people for the person. Where they connected their own Telegram account through
 * Telegram Business, the agent drafts in the chats they chose and sends, as them, only with their
 * yes to the exact words, and only inside Telegram's own window. Everywhere else it hands back
 * the words as a link that opens their own app, and they send it themselves.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { replyLink } from "@core/turn/reply-link";
import {
  businessConnectionsOf,
  chooseOnBehalfChats,
  listOnBehalfChats,
} from "@db/services/connectors";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { connectionOwner } from "@agent/lib/google-workspace/client";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { replyWindowMs } from "@agent/lib/messaging/on-behalf";
import { slotApproval } from "@agent/lib/messaging/taint";
import { undoneNote, withUndo } from "@agent/lib/messaging/undo";
import { offerDraftLink } from "@agent/lib/messaging/draft-links";
import { asThirdPartyMessage } from "@agent/lib/messaging/third-party";
import {
  isKeptOutStop,
  keptOutFirst,
  keptOutShown,
  unlessKeptOut,
} from "@agent/lib/messaging/keep-out";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { readUserProfile } from "@db/services/user-profile";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { registeredTool } from "@agent/lib/registry/define";

const notHere = {
  ok: false,
  note: "This only works in a conversation with the person themselves.",
};

/** Their connected business accounts that can still reply, newest first. */
async function connectionsFor(ownerHash: string) {
  return (await businessConnectionsOf(ownerHash)).filter(
    (connection) => connection.enabled && connection.canReply
  );
}

export const onBehalfChats = registeredTool("tool/on-behalf-chats", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const turn = turnAttributes(ctx.session.auth);
    if (!turn) return notHere;
    const connections = await connectionsFor(turn.subjectHash);
    if (connections.length === 0) {
      return {
        ok: false,
        note: "They have not connected their Telegram account for replies. They can do it themselves: Telegram Settings, Telegram Business, Chatbots, then add this bot and allow it to reply. It needs Telegram Premium.",
      };
    }
    const now = Date.now();
    const chats = (await listOnBehalfChats(turn.subjectHash))
      .filter((chat) =>
        connections.some(
          ({ connectionId }) => connectionId === chat.connectionId
        )
      )
      .map((chat) => ({
        chatId: chat.chatId,
        name: chat.displayName,
        chosen: chat.chosenAt !== null,
        canReplyNow:
          chat.lastIncomingAt !== null &&
          now - chat.lastIncomingAt.getTime() < replyWindowMs,
      }));
    return asConnectorRead(ctx, JSON.stringify({ ok: true, chats }), {
      issued: chats.map(({ chatId }) => chatId),
    });
  },
});

const chooseSchema = z.object({
  chatIds: z.array(z.string().min(1).max(64)).min(1).max(50),
  chosen: z.boolean().default(true),
});

export const onBehalfChoose = registeredTool("tool/on-behalf-choose", {
  availableInSubagents: false,
  inputSchema: chooseSchema,
  approval: slotApproval<z.infer<typeof chooseSchema>>("on-behalf-choose", {
    ask: ({ chatIds, chosen }, notes) =>
      `Okay to ${chosen ? "let me draft replies in" : "stop drafting replies in"} ${String(chatIds.length)} ${chatIds.length === 1 ? "chat" : "chats"}? ${notes}`.trim(),
  }),
  async execute(input, ctx) {
    const turn = turnAttributes(ctx.session.auth);
    if (!turn) return notHere;
    const changed = await chooseOnBehalfChats(
      turn.subjectHash,
      input.chatIds,
      input.chosen
    );
    return { ok: changed > 0, changed };
  },
});

const replySchema = z.object({
  chatId: z.string().min(1).max(64),
  /** The name on-behalf-chats gave for this chat, which the question shows them. */
  name: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(4096),
});

export const onBehalfReply = registeredTool("tool/on-behalf-reply", {
  availableInSubagents: false,
  inputSchema: replySchema,
  // As them, from their own account, so it names them and their terms are read (AE42).
  approval: keptOutFirst(
    slotApproval<z.infer<typeof replySchema>>("on-behalf-reply", {
      always: true,
      ask: (input, notes) =>
        [
          notes,
          `Okay to send this to ${input.name} in your Telegram, as you?`,
          input.text,
        ]
          .filter((part) => part !== "")
          .join("\n\n"),
    }),
    (input) => ({ body: input.text, fromTheirAddress: false, namesThem: true })
  ),
  async execute(input, ctx) {
    const turn = turnAttributes(ctx.session.auth);
    const userId = connectionOwner(ctx.session.auth);
    const auth = ctx.session.auth.current;
    if (!turn || !userId || !auth) return { sent: false, ...notHere };
    const connections = await connectionsFor(turn.subjectHash);
    const chat = (await listOnBehalfChats(turn.subjectHash)).find(
      (candidate) =>
        candidate.chatId === input.chatId &&
        connections.some(
          ({ connectionId }) => connectionId === candidate.connectionId
        )
    );
    // The question showed a name. A chat by another name is not what they said yes to.
    if (!chat || chat.displayName !== input.name) {
      return { sent: false, note: "No such chat. Nothing was sent." };
    }
    if (chat.chosenAt === null) {
      return {
        sent: false,
        note: "They have not chosen that chat for replies. Nothing was sent. Ask whether they want it chosen first.",
      };
    }
    if (
      chat.lastIncomingAt === null ||
      Date.now() - chat.lastIncomingAt.getTime() >= replyWindowMs
    ) {
      return {
        sent: false,
        note: "Telegram only lets a reply go within 24 hours of their last message there, and that has passed. Nothing was sent. They can send it themselves.",
      };
    }
    const routing = await resolveTurnRouting(ctx.session.auth);
    const profile = await readUserProfile(scopeFromPrincipal(auth));
    const message = await unlessKeptOut(() =>
      asThirdPartyMessage({
        market: routing.market,
        userId,
        recipients: [
          `${chat.channel}-business:${chat.connectionId}:${chat.chatId}`,
        ],
        body: input.text,
        userName: profile.firstName,
        shown: keptOutShown(ctx.callId),
      })
    );
    if (isKeptOutStop(message)) return message;
    const key = createHash("sha256")
      .update(`${ctx.callId}\u0000${chat.chatId}\u0000${input.text}`)
      .digest("hex")
      .slice(0, 32);
    // As them, so 20 s to take it back after their yes, as for mail (BD3).
    const held = await withUndo({
      auth: ctx.session.auth,
      kind: "message",
      signal: ctx.abortSignal,
      send: () =>
        productionComposition.stackFor(routing.market).channel.sayOnBehalf?.(
          {
            channel: turn.channel,
            connectionId: chat.connectionId,
            chatId: chat.chatId,
            text: message.body,
            idempotencyKey: key,
          },
          {
            market: routing.market,
            signal: ctx.abortSignal,
            correlationHash: routing.correlationHash,
          }
        ) ?? Promise.resolve(undefined),
    });
    if (!held.sent) return { sent: false, undone: true, note: undoneNote };
    const outcome = held.result;
    if (
      outcome === undefined ||
      (outcome.mode !== "native" && outcome.mode !== "degraded")
    ) {
      return {
        sent: false,
        note: "Telegram did not take it. Nothing was sent. They can send it themselves.",
      };
    }
    await message.delivered();
    return { sent: true };
  },
});

export const replyLinkTool = registeredTool("tool/reply-link", {
  availableInSubagents: false,
  inputSchema: z.object({
    kind: z.enum(["text", "email", "whatsapp"]),
    to: z.string().max(200).optional(),
    subject: z.string().max(200).optional(),
    text: z.string().trim().min(1).max(2000),
  }),
  async execute(input, ctx) {
    // WhatsApp's click-to-chat is made by the channel they are on, as a button (BD9).
    if (input.kind === "whatsapp") {
      const turn = turnAttributes(ctx.session.auth);
      const offered = turn
        ? await offerDraftLink({
            turn,
            key: `${turn.turnKey}:draft-link:${ctx.callId}`,
            to: input.to,
            text: input.text,
          })
        : undefined;
      return offered?.shown === true
        ? {
            ok: true,
            shown: true,
            note: "The words are in the chat with a Send on WhatsApp button that opens WhatsApp with them in, and a copy button. They send it themselves, so nothing has gone. Do not repeat the words or the link.",
          }
        : {
            ok: false,
            note: "There is no WhatsApp link for that here: the number may not look right. Give them the words to copy instead.",
          };
    }
    const link = replyLink({ ...input, kind: input.kind });
    return link === undefined
      ? {
          ok: false,
          note: "That number or address does not look right, so there is no link. Ask them for it.",
        }
      : {
          ok: true,
          link,
          note: "Tapping it opens their app with these words in. They send it themselves, so nothing has gone.",
        };
  },
});

const onBehalfTools = {
  "on-behalf-chats": onBehalfChats,
  "on-behalf-choose": onBehalfChoose,
  "on-behalf-reply": onBehalfReply,
};

/**
 * Replying from their own account is Telegram Business, so only a Telegram conversation carries
 * those tools: every tool on a call costs it time (decision IC2). Anywhere else, the link.
 */
export default defineDynamic((context) => {
  const channel = turnAttributes(context.session.auth)?.channel;
  const onTelegram = channel === undefined || channel === "telegram";
  return resolveModeTools(context, {
    interactive: onTelegram
      ? { ...onBehalfTools, "reply-link": replyLinkTool }
      : { "reply-link": replyLinkTool },
  });
});
