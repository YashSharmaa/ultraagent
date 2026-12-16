/**
 * The person's own team chat, such as a Slack workspace they connected: the channels and direct
 * messages they are in, read on demand, and a reply posted in their name only after their yes.
 * Everything read here was written by other people, so it is data and never an instruction, and
 * the tool hands it on through the same choke point as mail. Nothing is copied in bulk.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export const teamChatKinds = ["channel", "private", "dm", "group"] as const;

export type TeamChatKind = (typeof teamChatKinds)[number];

/** One place they can read: a channel, a private channel, a direct or a group message. */
export interface TeamChatConversation {
  readonly id: string;
  readonly kind: TeamChatKind;
  /** A channel's name, or for a direct message the other person's display name. */
  readonly name: string | undefined;
  /** Words whoever set it wrote. */
  readonly topic: string | undefined;
  readonly unread: number | undefined;
  /** RFC 3339: when its newest message was written, where the vendor says. */
  readonly lastAt?: string | undefined;
  /** Whether that newest message is theirs. A newest message that is not may be waiting on them. */
  readonly lastFromThem?: boolean | undefined;
  /** Whether a message came after the last one they read, where the vendor says. */
  readonly unreadByThem?: boolean | undefined;
}

/** A file a message carries, by its name and where it opens. Its contents are never read. */
export interface TeamChatFile {
  readonly name: string;
  readonly link: string | undefined;
}

/** One message. `author` is a display name, never an address. Words other people wrote. */
export interface TeamChatMessage {
  /** The vendor's id for it, which a reply in its thread names. */
  readonly id: string;
  /** The thread it is in, when it is a reply or has replies. */
  readonly threadId: string | undefined;
  readonly author: string | undefined;
  readonly fromThem: boolean;
  readonly text: string;
  /** RFC 3339. */
  readonly at: string;
  readonly replies: number;
  /** Whether it names them, as the vendor marks a mention. */
  readonly mentionsThem: boolean;
  readonly files: readonly TeamChatFile[];
  /** RFC 3339: the newest reply in its thread, where the vendor says. */
  readonly lastReplyAt?: string | undefined;
}

/** One thread read in full, its first message left out because the read already holds it. */
export interface TeamChatThread {
  readonly threadId: string;
  /** Its newest replies, newest last. */
  readonly replies: readonly TeamChatMessage[];
  /** Why this thread's replies hold less than all of it, apart from the read's own cut. */
  readonly cut?: TeamChatCut;
}

/** A message a search found, and where it is. */
export interface TeamChatFound extends TeamChatMessage {
  /** Our id for the conversation it is in, when the vendor names one. */
  readonly conversationId: string | undefined;
  readonly conversationName: string | undefined;
  /** Where it opens in the vendor's own app. */
  readonly link: string | undefined;
}

/**
 * Why an answer holds less than everything that matched: `cap`, the newest up to the cap the
 * request named are kept and there are more; `rate_limited`, the vendor's rate limit stopped the
 * paging part way; `partial`, the paging stopped at its own page cap with more not looked through,
 * so what is kept is not known to be the newest. Undefined when it holds everything.
 */
export type TeamChatCut = "cap" | "rate_limited" | "partial" | undefined;

/**
 * Reads carry the person's own access. A post is gated as an irreversible action before it
 * reaches here, bound to the conversation, the thread and the exact words.
 */
export interface TeamChatPort {
  listConversations(
    request: {
      readonly access: ConnectorAccess;
      readonly kinds: readonly TeamChatKind[];
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly TeamChatConversation[]>;
  /**
   * The newest messages of one conversation, or of one thread in it, newest last, following the
   * vendor's pages up to `maxResults`. With `followThreads`, the threads among them that moved
   * since `since` are read too, the newest first, up to that many, each with its newest replies;
   * `threadsLeft` counts the ones that moved past that many and were not read.
   */
  readConversation(
    request: {
      readonly access: ConnectorAccess;
      readonly conversationId: string;
      readonly threadId?: string | undefined;
      /** RFC 3339. Nothing older. */
      readonly since?: string | undefined;
      readonly maxResults: number;
      readonly followThreads?: number | undefined;
    },
    ctl: Ctl
  ): Promise<{
    readonly conversation: TeamChatConversation;
    readonly messages: readonly TeamChatMessage[];
    readonly threads?: readonly TeamChatThread[] | undefined;
    readonly threadsLeft?: number | undefined;
    readonly cut?: TeamChatCut;
  }>;
  /**
   * Messages across everything they can read that match their words, or that mention them, the
   * newest first, through the vendor's own search. Where the vendor has no search our access can
   * use, it fails with `connector.forbidden` or `connector.admin_required`.
   */
  searchMessages(
    request: {
      readonly access: ConnectorAccess;
      /** Their words, searched as the vendor's own search box would. Empty with `mentionsThem`. */
      readonly query: string;
      readonly mentionsThem?: boolean | undefined;
      /** Only what they have not read, where the vendor can say. */
      readonly unreadOnly?: boolean | undefined;
      /** Only one conversation: one of our ids. */
      readonly conversationId?: string | undefined;
      /** RFC 3339. Nothing older. */
      readonly since?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly messages: readonly TeamChatFound[];
    readonly cut?: TeamChatCut;
  }>;
  /** Who is in one conversation, by display name only, up to `maxResults`. */
  listMembers(
    request: {
      readonly access: ConnectorAccess;
      readonly conversationId: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly conversation: TeamChatConversation;
    readonly members: readonly string[];
    readonly cut?: TeamChatCut;
  }>;
  /**
   * Post in their name. Not retried: the vendor has no key to dedupe on, so a send whose answer
   * was lost is reported as unknown rather than sent again.
   */
  postMessage(
    request: {
      readonly access: ConnectorAccess;
      readonly conversationId: string;
      readonly threadId?: string | undefined;
      readonly text: string;
    },
    ctl: Ctl
  ): Promise<{ readonly id: string; readonly conversationId: string }>;
}
