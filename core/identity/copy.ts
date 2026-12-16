/**
 * The fixed words of one person across channels (decisions ID1 to ID9): linking a second chat with
 * a code and a yes, moving to a new account, handing an errand to another chat, the urgent ladder's
 * climbed line, and searching their own messages. A model writes none of it, and wording can change
 * here or in `copy.channels` in the config. `{{channel}}` and `{{home}}` are a channel's name as a
 * person says it, `{{code}}` the code as it is sent, and `{{name}}` the product's.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const channelsCopySchema = z.strictObject({
  imessageName: copyText.default("iMessage"),
  telegramName: copyText.default("Telegram"),
  whatsappName: copyText.default("WhatsApp"),
  /** From the home chat: what to send, and from where. The code works for 15 minutes. */
  pairStartImessage: copyText.default(
    "To link iMessage, send this from your iPhone's Messages to {{number}}:\n{{code}}\nIt works for 15 minutes."
  ),
  pairStartTelegram: copyText.default(
    "To link Telegram, open this on your phone and tap Start: {{link}}\nOr send me {{code}} there. It works for 15 minutes."
  ),
  pairStartAny: copyText.default(
    "To link {{channel}}, send me this there:\n{{code}}\nIt works for 15 minutes."
  ),
  /**
   * The one offer, on Telegram, of iMessage too (IMO1, IMO6): the last line of a reply that asks
   * nothing else, with [Yes] and [No] under it. True as said: a yes gives them the code above,
   * which they send from Messages themselves, and once their yes here links the two, both chats
   * share their memory and their list (ID1 to ID3).
   */
  imessageOffer: copyText.default(
    "By the way, I'm on iMessage too. Want to link it? You'd send me a code from Messages, and both chats would share your memory and your list."
  ),
  pairCopyButton: copyText.default("Copy code"),
  /** Said in the joining chat once its code came in. */
  pairWaitingHome: copyText.default(
    "Almost done: say yes in your {{home}} chat to link them."
  ),
  /** Asked in the home chat. It names the joiner, so a code passed on is caught here. */
  pairQuestion: copyText.default(
    "Link {{channel}} ({{who}}) to this chat? It will share your memory, your list and your connected accounts."
  ),
  pairQuestionMove: copyText.default(
    "Move your {{channel}} to a new account ({{who}})? The old one won't reach me any more. Your memory and your list carry over."
  ),
  pairYesButton: copyText.default("Link them"),
  pairMoveButton: copyText.default("Move it"),
  pairNoButton: copyText.default("No"),
  linkedHome: copyText.default(
    "Linked. {{channel}} now shares your memory and your list."
  ),
  linkedJoiner: copyText.default(
    "Linked to your {{home}} chat. Your memory and your list are here too."
  ),
  movedHome: copyText.default(
    "Done. Your {{channel}} is on the new account now, and the old one is closed."
  ),
  pairDeclinedHome: copyText.default("Okay, I didn't link them."),
  pairDeclinedJoiner: copyText.default(
    "That wasn't confirmed, so nothing was linked."
  ),
  pairWrongCode: copyText.default(
    'That code doesn\'t match, or it ran out. Say "link {{channel}}" in your other chat for a new one.'
  ),
  pairRanOut: copyText.default(
    'That ran out before it was confirmed. Say "link {{channel}}" to start again.'
  ),
  pairAlreadyOne: copyText.default("These two are already linked."),
  pairTooManyTries: copyText.default(
    "That's too many codes that didn't match. Try again in an hour."
  ),
  pairOtherMarket: copyText.default(
    "I can't link these two: they're set up for different countries, and each keeps its data where its country says."
  ),
  pairHoldsOwn: copyText.default(
    'This chat already keeps things of its own with me, so I can\'t link it. Say "delete everything" here first, then send the code again.'
  ),
  pairAlreadyLinked: copyText.default(
    'Your {{channel}} is already linked. To move it to a new account, say "move my {{channel}}".'
  ),
  pairChannelOff: copyText.default(
    "{{channel}} isn't available where you are yet."
  ),
  pairSameChat: copyText.default(
    "That code is for your {{channel}}. Send it from there."
  ),
  /** "move #2 to iMessage": the old chat, then the new one. */
  handOverDone: copyText.default("{{handle}} moved to {{channel}}."),
  handOverArrived: copyText.default(
    "{{handle}} {{label}} carries on here, from {{from}}."
  ),
  handOverNotLinked: copyText.default(
    'Your {{channel}} isn\'t linked yet. Say "link {{channel}}" first.'
  ),
  handOverNone: copyText.default(
    "I can't find {{handle}} among what I'm carrying for you."
  ),
  handOverAlreadyThere: copyText.default("{{handle}} is already there."),
  /** The urgent ladder's one climb, in another of their chats. */
  climbed: copyText.default(
    "Sent to your {{channel}} {{minutes}} min ago, in case you missed it:\n{{text}}"
  ),
});

export type ChannelsCopy = z.infer<typeof channelsCopySchema>;

/** A channel's name as a person says it, from the copy. */
export function channelName(copy: ChannelsCopy, channel: string) {
  if (channel === "imessage") return copy.imessageName;
  if (channel === "telegram") return copy.telegramName;
  if (channel === "whatsapp") return copy.whatsappName;
  return channel;
}

/** Fill `{{key}}` slots. Anything unnamed stays as written. */
export function fillChannelsCopy(
  text: string,
  values: Readonly<Record<string, string>>
) {
  return text.replaceAll(/\{\{(\w+)\}\}/gu, (whole, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? whole) : whole
  );
}
