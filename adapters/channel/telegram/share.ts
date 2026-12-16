/**
 * Telegram's own share sheet, holding a link and a line about it (ON-2, decisions KB2 and KX2). A
 * `t.me` address is Telegram's, so it is built here behind the channel port, never in agent code.
 */
export function telegramShareLink(link: string, text: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
}
