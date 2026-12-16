/**
 * Other bots on the chat channel, as peers (agents round 2, step s3,
 * "P4b"; decision AGR-s3-1). Telegram's Bot API 10.0 (2026-05-08) lets a bot send a message to
 * another bot by its username once both turned bot-to-bot on. A bot is treated as an A2A peer: it
 * reaches one of our people only by naming the handle they turned on, only where that person
 * allowed that bot by its username, within its rate, screened, and what it says becomes one
 * message in their chat that does nothing by itself; it is answered only after their yes to the
 * exact words. Pure: the reading of a bot's message and the names a bot goes by here.
 */
import { handlePattern } from "./a2a";
import { protocolPaths } from "./discovery";

/** A bot's username as Telegram allows it: 5 to 32 letters, digits or underscores, ending in "bot". */
const usernamePattern = /^[a-z][a-z0-9_]{1,29}bot$/u;

/**
 * A bot's username, lower-cased (Telegram's usernames ignore case), from what a person or Telegram
 * names it by, with or without its `@` or a `t.me/` link. Nothing for anything else.
 */
export function botUsernameOf(raw: string): string | undefined {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/^(?:https?:\/\/)?(?:www\.)?t\.me\//u, "")
    .replace(/^@/u, "");
  return text.length >= 5 && text.length <= 32 && usernamePattern.test(text)
    ? text
    : undefined;
}

/**
 * The peer a bot is, as an A2A request's sender is kept (`peerOrigin`): `tg-bot://<username>`, so
 * a block, a rate and an exchange's turns are keyed on it as on an agent's origin, and its host is
 * its username.
 */
export const botPeerOf = (username: string) => `tg-bot://${username}`;

/** The bot's username where a kept sender is one, or nothing for an agent's https origin. */
export function botOfPeer(peerOrigin: string): string | undefined {
  if (!peerOrigin.startsWith("tg-bot://")) return undefined;
  return botUsernameOf(peerOrigin.slice("tg-bot://".length));
}

/** How a person's chat names a sender: a bot by its `@username`, an agent by its web address's host. */
export function peerLabelOf(peerOrigin: string) {
  const bot = botOfPeer(peerOrigin);
  if (bot !== undefined) return `@${bot} (a bot on Telegram)`;
  try {
    return new URL(peerOrigin).host;
  } catch {
    return "an unknown sender";
  }
}

/**
 * Whether the name a person's yes gave is the sender of a request: a bot by its username (any case,
 * with or without `@`), an agent by its host. A yes to one sender never answers another.
 */
export function namesPeer(
  given: string,
  peerOrigin: string,
  domainOf: (raw: string) => string | undefined
) {
  const bot = botOfPeer(peerOrigin);
  // A bot as its chat names it ("@name (a bot on Telegram)") or by its username alone.
  if (bot !== undefined) {
    return botUsernameOf(given.trim().split(/\s/u)[0] ?? "") === bot;
  }
  try {
    return domainOf(given) === new URL(peerOrigin).host;
  } catch {
    return false;
  }
}

/** A bot's message, read: the handle it names and its words. */
export interface BotMessage {
  readonly handle: string;
  readonly words: string;
}

/**
 * Reads what a bot sent: the first word is the person's handle, or their whole A2A address (which
 * ends in it), and the rest is its words, at most `maxChars`. Anything else (no handle, no words,
 * too long) is nothing, and nothing is answered: a bot learns nothing of who is here.
 */
export function readBotMessage(
  text: string,
  maxChars: number
): BotMessage | undefined {
  const trimmed = text.trim();
  const space = trimmed.search(/\s/u);
  if (space <= 0) return undefined;
  const first = trimmed.slice(0, space);
  const words = trimmed.slice(space).trim();
  if (words === "" || words.length > maxChars) return undefined;
  const prefix = `${protocolPaths.a2a}/u/`;
  const at = first.lastIndexOf(prefix);
  const handle =
    at === -1
      ? first
      : /^https:\/\/[^/]+$/u.test(first.slice(0, at))
        ? first.slice(at + prefix.length)
        : "";
  return handlePattern.test(handle) ? { handle, words } : undefined;
}
