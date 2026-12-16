/**
 * Handing the app over in chat (wave 9, 9D; decisions AP1 and AP3): `/app` at the door with no
 * model, and the `open_app` tool. On Telegram, a button that opens it inside the chat on a one-time
 * link, and the chat's own menu button set at the same moment; on a channel with no app of its own
 * (iMessage), the one-time link in words, which asks for a code from that chat before it opens.
 * Where the market has it off, or no address of ours opens on a phone, one line says so, and that
 * everything in it works in chat too (rule 4).
 */
import { productionComposition } from "@compose/production";
import { appViewSchema, openingParameter } from "@core/app/model";
import type { AppView } from "@core/app/model";
import type { ChannelId } from "@core/control-plane/types";
import type { ConversationRef, InboundMessage } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { mintAppLink } from "@db/services/app";
import { publicOrigin } from "@shared/environment/origin";
import { sendOwed } from "../messaging/delivery";
import { logFailure } from "../messaging/trace";
import { ensureMenuButton } from "./menu";
import { appOn, planeNow } from "./session";

/** `/app`, or `/app approvals`: the whole message, and nothing else. */
const appCommand = /^\/app(?:@\w+)?(?:\s+([a-z]{3,12}))?\s*$/iu;

/** The view `/app` named, when the message was `/app` and nothing else. */
function appAsked(
  text: string
): { readonly view: AppView | undefined } | undefined {
  const found = appCommand.exec(text.trim());
  if (!found) return undefined;
  const view = appViewSchema.safeParse(found[1]?.toLowerCase());
  return { view: view.success ? view.data : undefined };
}

export type AppSent = "sent" | "off" | "no_address" | "failed";

/**
 * The app, to their own chat and nowhere else. The link is minted here and sent here, so no model
 * ever reads it: one that had could be talked into repeating it.
 */
export async function sendApp(input: {
  readonly userId: string;
  readonly channel: ChannelId;
  readonly externalId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly key: string;
  readonly turnKey?: string | undefined;
  readonly view?: AppView | undefined;
  readonly item?: string | undefined;
}): Promise<AppSent> {
  const plane = await planeNow();
  const words = plane.copy.app;
  const say = async (text: string) =>
    sendOwed({
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subjectHash,
      turnKey: input.turnKey,
      key: input.key,
      body: "[answered from the record: app]",
      bubbles: [fillName(plane, text)],
    });
  if (!appOn(plane, input.market)) {
    await say(words.off);
    return "off";
  }
  const origin = publicOrigin();
  if (origin === undefined) {
    await say(words.noAddress);
    return "no_address";
  }
  const { token, minutes } = await mintAppLink(db, {
    userId: input.userId,
    channel: input.channel,
    externalId: input.externalId,
    market: input.market,
    opening:
      input.view === undefined
        ? "home"
        : openingParameter(input.view, input.item),
    now: Date.now(),
  });
  const url = `${origin}/app/o/${token}`;
  const capabilities = await productionComposition
    .stackFor(input.market)
    .channel.capabilities(input.conversation, {
      market: input.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: input.subjectHash,
    })
    .catch(() => undefined);
  // Inside Telegram's own app only in a private chat; anywhere else, the link and its code.
  const inApp = capabilities?.buttons.app === "native";
  const sent = await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subjectHash,
    turnKey: input.turnKey,
    key: input.key,
    body: "[answered from the record: app]",
    bubbles: [
      fillName(
        plane,
        inApp
          ? words.chatPrompt
          : words.chatLink
              .replaceAll("{{url}}", url)
              .replaceAll("{{minutes}}", String(minutes))
      ),
    ],
    buttons: inApp
      ? [
          [
            {
              kind: "app",
              label: fillName(plane, words.chatButton),
              value: url,
            },
          ],
        ]
      : undefined,
  });
  if (inApp && input.channel === "telegram") {
    await ensureMenuButton({
      id: input.conversationId,
      providerConversationId: input.conversation.conversationId,
      deliveryHint: input.conversation.deliveryHint ?? null,
      userId: input.userId,
      market: input.market,
    }).catch((cause: unknown) => {
      logFailure("app menu", cause);
    });
  }
  return sent === "landed" || sent === "deferred" ? "sent" : "failed";
}

/**
 * `/app` at the door, with no model and nothing stored but the link's hash (decision AP3): the
 * answer the door runs, or undefined when the message is anything else.
 */
export function answerAppCommand(input: {
  readonly message: InboundMessage;
  readonly userId: string;
  readonly externalId: string;
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
}) {
  const asked = appAsked(input.message.text);
  if (!asked) return undefined;
  return async () => {
    await sendApp({
      userId: input.userId,
      channel: input.message.conversation.channel,
      externalId: input.externalId,
      market: input.market,
      subjectHash: input.subject,
      conversationId: input.conversationId,
      conversation: input.message.conversation,
      key: `app:${input.message.eventId}`,
      view: asked.view,
    });
  };
}
