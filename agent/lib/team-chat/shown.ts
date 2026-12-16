/**
 * What a team chat read hands the model, the same for Slack and Teams: every word other people
 * wrote cut to length and screened as connector text, a file by its name and link only, and a cut
 * answer saying so with the cap it stopped at, so "all" is never claimed of a part (DCHAT1). The
 * ids it hands over are what a later post may name.
 */
import { connectorTextShown } from "@core/safety/connector-text";
import type {
  TeamChatConversation,
  TeamChatCut,
  TeamChatFound,
  TeamChatMessage,
  TeamChatThread,
} from "@core/ports/team-chat";

/** Characters of one message the model sees, at most. */
const messageChars = 4_000;
/** Characters of a topic or a file's name, at most. */
const nameChars = 300;

export function shownConversation(conversation: TeamChatConversation) {
  return {
    id: conversation.id,
    kind: conversation.kind,
    name: conversation.name
      ? connectorTextShown(conversation.name, nameChars)
      : null,
    topic: conversation.topic
      ? connectorTextShown(conversation.topic, nameChars)
      : null,
    unread: conversation.unread ?? null,
    lastAt: conversation.lastAt ?? null,
    lastFromThem: conversation.lastFromThem ?? null,
    unreadByThem: conversation.unreadByThem ?? null,
  };
}

export function shownMessage(message: TeamChatMessage) {
  return {
    id: message.id,
    threadId: message.threadId ?? null,
    author: message.author
      ? connectorTextShown(message.author, nameChars)
      : null,
    fromThem: message.fromThem,
    mentionsThem: message.mentionsThem,
    at: message.at,
    text: connectorTextShown(message.text, messageChars),
    replies: message.replies,
    lastReplyAt: message.lastReplyAt ?? null,
    files: message.files.map((file) => ({
      name: connectorTextShown(file.name, nameChars),
      link: file.link ?? null,
    })),
  };
}

export function shownFound(message: TeamChatFound) {
  return {
    ...shownMessage(message),
    conversationId: message.conversationId ?? null,
    conversationName: message.conversationName
      ? connectorTextShown(message.conversationName, nameChars)
      : null,
    link: message.link ?? null,
  };
}

/** A thread's newest replies, with its own cut named by how many it holds (DLX3). */
export function shownThread(thread: TeamChatThread) {
  return {
    threadId: thread.threadId,
    replies: thread.replies.map(shownMessage),
    more: cutNote(thread.cut, thread.replies.length) ?? null,
  };
}

/** Who is in a conversation, by the names they gave themselves: words outsiders wrote (DLX5). */
export function shownMembers(members: readonly string[]) {
  return members.map((name) => connectorTextShown(name, nameChars));
}

/** What the model says about the threads that moved past those a catch-up reads (DLX3). */
export function threadsLeftNote(left: number | undefined) {
  if (left === undefined || left <= 0) return undefined;
  return left === 1
    ? "1 more thread moved and is not read here. Say so, with that number."
    : `${String(left)} more threads moved and are not read here. Say so, with that number.`;
}

/** What the model says when an answer holds less than everything, or nothing about it. */
export function cutNote(cut: TeamChatCut, cap: number) {
  if (cut === "cap") {
    return `Only the newest ${String(cap)} are here: there are more. Say so, with that number.`;
  }
  if (cut === "rate_limited") {
    return "The app reached its rate limit part way, so this is only part of it. Say so, and that asking again in a minute reads on.";
  }
  if (cut === "partial") {
    return "Only part of it was looked through: there may be more. Say so.";
  }
  return undefined;
}

/** The ids a read handed over, so a post may name them. */
export function issuedBy(
  conversations: readonly { readonly id: string }[],
  messages: readonly Pick<TeamChatMessage, "id" | "threadId">[]
) {
  return [
    ...conversations.map(({ id }) => id),
    ...messages.flatMap(({ id, threadId }) =>
      threadId ? [id, threadId] : [id]
    ),
  ];
}
