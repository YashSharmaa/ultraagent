/**
 * What reached a person's phone, as the fake Bot API saw it, for a lane that reads it as they did
 * (SXR3I-62): every call that put a new message there, and the words each carried, a message's
 * text, a picture's or a file's caption, or an album's first caption. Since CBK3 and V333-5 a
 * job's answer goes as the caption of its card, its photo or its page, so a lane that read
 * sendMessage alone never saw it: e2e-memory's judge read the "On it" line where the restaurant
 * pick was. One reader for the lanes, so none drifts back to sendMessage alone.
 */
import { z } from "zod";
import { jsonValueSchema } from "../../core/control-plane/types.ts";
import type { JsonValue } from "../../core/control-plane/types.ts";
import type { FakeTelegramCall } from "../../tests/helpers/fake-telegram.ts";

/** The Bot API calls that put a new message on a phone, as the fake counts them. */
export const messageMethods: ReadonlySet<string> = new Set([
  "sendPoll",
  "sendMessage",
  "sendPhoto",
  "sendDocument",
  "sendVideo",
  "sendVoice",
  "sendAudio",
  "sendAnimation",
  "sendSticker",
  "sendVideoNote",
  "sendMediaGroup",
  "sendLocation",
]);

const ownWords = z.string().optional().catch(undefined);
const albumSchema = z.array(z.looseObject({ caption: ownWords }));
/** A chat id as a form writes it or as a JSON body carries it. */
const chatIdSchema = z
  .union([z.string(), z.number()])
  .transform(String)
  .catch("");

/** An album's captions, its items sent as their JSON in a form or as themselves in a JSON body. */
function albumCaptions(media: JsonValue | undefined) {
  const written = z.string().safeParse(media);
  let items = media;
  if (written.success) {
    try {
      items = jsonValueSchema.parse(JSON.parse(written.data));
    } catch {
      return [];
    }
  }
  const album = albumSchema.safeParse(items);
  return album.success ? album.data.map(({ caption }) => caption) : [];
}

/** A message's words: its text, a file's caption, or an album's first caption. "" with none. */
export function wordsOf(call: FakeTelegramCall) {
  const own =
    ownWords.parse(call.params.text) ?? ownWords.parse(call.params.caption);
  if (own !== undefined || call.method !== "sendMediaGroup") return own ?? "";
  return (
    albumCaptions(call.params.media).find(
      (caption) => caption !== undefined && caption !== ""
    ) ?? ""
  );
}

/** Every message the bot put on this chat's phone, oldest first: a call Telegram refused put none. */
function messagesTo(
  calls: readonly FakeTelegramCall[],
  chatId: number | string
) {
  return calls.filter(
    (call) =>
      messageMethods.has(call.method) &&
      call.refused !== true &&
      chatIdSchema.parse(call.params.chat_id) === String(chatId)
  );
}

/** What they read, one entry a message, in the order the messages went. */
export function wordsTo(
  calls: readonly FakeTelegramCall[],
  chatId: number | string
) {
  return messagesTo(calls, chatId).map(wordsOf);
}
