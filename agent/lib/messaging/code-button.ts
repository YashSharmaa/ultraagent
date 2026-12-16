/**
 * The code page's button that sends the code from their own chat (decision RH11), and whether the
 * page will show it. One condition for every page and every line about it (decision CK12): the
 * person's own chat is on Telegram, and the bot's link answers within 3 s. The Google and other
 * providers' code page (`agent/channels/connect.ts`), the apps' code page
 * (`agent/lib/apps/connection/connect.ts`), the link's last line and the step-left reply all ask
 * here, so no line names a button the page does not show.
 */
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { db } from "@db";
import { startPayloadOf } from "@db/services/confirmations";
import { chatOfUser } from "@db/services/messaging";
import { appOn, planeNow } from "../app/session";

/** The door of a channel whose chats have the button; undefined for any other. */
async function buttonDoor(channel: string | undefined) {
  if (channel !== "telegram") return undefined;
  return openDoor(productionComposition, "telegram").catch(() => undefined);
}

/** The bot's own link, where a chat on this channel has the button; undefined otherwise. */
async function botLinkFor(channel: string | undefined) {
  const door = await buttonDoor(channel);
  return door
    ?.reachLink?.({ market: "door", signal: AbortSignal.timeout(3000) })
    .catch(() => undefined);
}

/**
 * Whether the button may open the bot's own app: the market of the chat it opens has the app on
 * (`features.miniApp`, AP1, with the founders' overlay), as the finish it leads to asks
 * (`mayOpen` in `finishConnectFromApp`, SXSY4-6). No market, or a switch that cannot be read, keeps
 * the start link.
 */
async function appOpensIn(market: string | undefined) {
  if (market === undefined) return false;
  try {
    return appOn(await planeNow(), market);
  } catch {
    return false;
  }
}

/**
 * On Telegram, a link that takes the code to their chat with the bot, so the last step is a tap and
 * nothing is typed. Where the bot has its own app (BotFather's Main Mini App) and `market`, the
 * market of that chat, has the app on (SXSY4-6), it opens that app in their chat with the code, and
 * Telegram's signed opening finishes it there with nothing sent in the chat as theirs (decision
 * SXSY4-3, `agent/lib/app/finish-connect.ts`); otherwise it sends the code itself as
 * `/start LINK-123456` (RH11), taken back once read (SXSY4-4). Only the chat the link was sent to
 * can finish with either, as with a typed code.
 */
export async function sendCodeLink(
  channel: string | undefined,
  code: string,
  market: string | undefined
) {
  const door = await buttonDoor(channel);
  if (door === undefined) return undefined;
  const ctl = { market: "door", signal: AbortSignal.timeout(3000) };
  const payload = startPayloadOf(code);
  const label = controlPlane.copy.connect.confirmSend;
  // Telegram is asked about the bot's app only where the market would let it finish there.
  const inApp = (await appOpensIn(market))
    ? await door.appLink?.(payload, ctl).catch(() => undefined)
    : undefined;
  if (inApp !== undefined) return { href: inApp, label };
  const bot = await door.reachLink?.(ctl).catch(() => undefined);
  return bot === undefined
    ? undefined
    : { href: `${bot}?start=${payload}`, label };
}

/** Whether a code page for this person would show the button: their own chat's, as the page reads it. */
export async function codeButtonFor(userId: string) {
  const chat = await chatOfUser(db, userId).catch(() => undefined);
  return (await botLinkFor(chat?.channel)) !== undefined;
}
