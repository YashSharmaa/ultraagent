/**
 * The person's own Microsoft Teams, on their Microsoft sign-in: their chats read on demand, their
 * teams' channels listed, and a message posted as them in a chat or a channel only after their yes
 * to the exact words, where it goes and which thread (B2TEAMS1). What a message says was written by
 * other people, so it reaches a model through `read.ts` as data and never as an instruction, and
 * nothing in it can name where a post goes: the conversation is one Teams handed over, and the
 * question names it as Teams does. Reading a channel needs the organization's admin, which no link
 * of ours can ask for, so that read says so plainly. A read follows Graph's pages up to a cap it
 * names, the listing shows what waits on them, and a search finds what names them (DCHAT1, DCHAT5,
 * DCHAT6). Offered only to someone with a Microsoft
 * account here, and only once the founders have added the Teams scopes to the Microsoft app.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { ConnectorAbility } from "@core/ports/connector";
import { teamChatKinds } from "@core/ports/team-chat";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { namedApproval } from "@agent/lib/connected/approval";
import { slotApproval } from "@agent/lib/messaging/taint";
import {
  askableTools,
  resolveKnownConnectedTools,
  unaskableAbilities,
} from "@agent/lib/tool-scope";
import {
  cutNote,
  issuedBy,
  shownConversation,
  shownFound,
  shownMembers,
  shownMessage,
} from "@agent/lib/team-chat/shown";
import { registeredTool } from "@agent/lib/registry/define";

const microsoft = "microsoft";

/** The newest a read goes back, unless they ask for longer. */
const defaultHours = 72;

/** Messages one read pages through, at most: the cap a cut answer names. */
const mostMessages = 200;
/** Hits one search pages through, at most. */
const mostFound = 100;
/** Members one read names, at most. */
const membersListed = 100;

/** Teams' ids are long: ours carry the team's and the channel's together. */
const idSchema = z.string().min(1).max(200);

/** What the model is told when Teams turned a read away for a reason no link can fix. */
function closedRead(cause: unknown) {
  if (!(cause instanceof PortError)) return undefined;
  if (cause.code === "connector.admin_required") {
    return {
      read: false,
      note: "Reading a Teams channel's messages or members needs their IT admin's approval, so nothing was read. Tell them that in one line. Posting in a channel and reading their chats still work.",
    };
  }
  if (cause.code === "connector.unsupported") {
    return {
      read: false,
      note: "A Teams chat has no threads. Read the chat itself instead.",
    };
  }
  return undefined;
}

export const teamsConversations = registeredTool("tool/teams-conversations", {
  inputSchema: z.object({
    kinds: z
      .array(z.enum(teamChatKinds))
      .min(1)
      .max(4)
      .default(["channel", "private", "dm", "group"]),
    maxResults: z.number().int().min(1).max(100).default(50),
  }),
  async execute(input, ctx) {
    const conversations = await withConnectedAccount(
      ctx,
      microsoft,
      "team-chat",
      "chat.read",
      (stack, access, ctl) =>
        stack.teamChat.listConversations({ access, ...input }, ctl)
    );
    return asConnectorRead(
      ctx,
      JSON.stringify({ conversations: conversations.map(shownConversation) }),
      { issued: issuedBy(conversations, []) }
    );
  },
});

export const teamsRead = registeredTool("tool/teams-read", {
  inputSchema: z.object({
    conversationId: idSchema,
    threadId: idSchema.optional(),
    hours: z
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .default(defaultHours),
    members: z.boolean().default(false),
    maxResults: z.number().int().min(1).max(mostMessages).default(50),
  }),
  async execute(input, ctx) {
    const since = new Date(Date.now() - input.hours * 3_600_000).toISOString();
    let read;
    let listed;
    try {
      [read, listed] = await withConnectedAccount(
        ctx,
        microsoft,
        "team-chat",
        "chat.read",
        (stack, access, ctl) =>
          Promise.all([
            stack.teamChat.readConversation(
              {
                access,
                conversationId: input.conversationId,
                threadId: input.threadId,
                since: input.threadId === undefined ? since : undefined,
                maxResults: input.maxResults,
              },
              ctl
            ),
            input.members
              ? stack.teamChat.listMembers(
                  {
                    access,
                    conversationId: input.conversationId,
                    maxResults: membersListed,
                  },
                  ctl
                )
              : undefined,
          ])
      );
    } catch (cause) {
      const closed = closedRead(cause);
      if (closed) return closed;
      throw cause;
    }
    const shown = {
      conversation: shownConversation(read.conversation),
      messages: read.messages.map(shownMessage),
      members: listed ? shownMembers(listed.members) : null,
      more: cutNote(read.cut, input.maxResults) ?? null,
      moreMembers: listed ? (cutNote(listed.cut, membersListed) ?? null) : null,
    };
    return asConnectorRead(ctx, JSON.stringify(shown), {
      issued: issuedBy([read.conversation], read.messages),
    });
  },
});

export const teamsSearch = registeredTool("tool/teams-search", {
  inputSchema: z
    .object({
      query: z.string().max(200).default(""),
      mentionsMe: z.boolean().default(false),
      unreadOnly: z.boolean().default(false),
      conversationId: idSchema.optional(),
      hours: z
        .number()
        .int()
        .min(1)
        .max(24 * 365)
        .optional(),
      maxResults: z.number().int().min(1).max(mostFound).default(30),
    })
    .refine(
      (input) =>
        input.query.trim() !== "" || input.mentionsMe || input.unreadOnly,
      { message: "Give words to search for, mentionsMe or unreadOnly." }
    ),
  async execute(input, ctx) {
    const found = await withConnectedAccount(
      ctx,
      microsoft,
      "team-chat",
      "chat.read",
      (stack, access, ctl) =>
        stack.teamChat.searchMessages(
          {
            access,
            query: input.query,
            mentionsThem: input.mentionsMe,
            unreadOnly: input.unreadOnly,
            conversationId: input.conversationId,
            since:
              input.hours === undefined
                ? undefined
                : new Date(Date.now() - input.hours * 3_600_000).toISOString(),
            maxResults: input.maxResults,
          },
          ctl
        )
    );
    const shown = {
      messages: found.messages.map(shownFound),
      more: cutNote(found.cut, input.maxResults) ?? null,
    };
    return asConnectorRead(ctx, JSON.stringify(shown), {
      issued: issuedBy(
        found.messages.flatMap(({ conversationId }) =>
          conversationId === undefined ? [] : [{ id: conversationId }]
        ),
        found.messages
      ),
    });
  },
});

const postSchema = z.object({
  conversationId: idSchema,
  threadId: idSchema.optional(),
  text: z.string().min(1).max(4_000),
});

type PostInput = z.infer<typeof postSchema>;

/** How the question says where it goes, from what Teams says that conversation is. */
function teamsPlaceOf(name: string | undefined, kind: string | undefined) {
  if (!name) return "that Teams conversation";
  if (kind === "dm") return `your Teams chat with ${name}`;
  if (kind === "group") return `the Teams group chat ${name}`;
  // A channel is named with its team, "General in Sales", as Teams shows it.
  return `#${name} on Teams`;
}

export const teamsPost = registeredTool("tool/teams-post", {
  availableInSubagents: false,
  inputSchema: postSchema,
  approval: namedApproval<PostInput>(
    postSchema,
    slotApproval<PostInput & { readonly where?: string | undefined }>(
      "teams-post",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to post this ${input.threadId ? "as a thread reply " : ""}in ${input.where ?? "that Teams conversation"}, as you?`,
            input.text,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      // Its name and kind alone, as Teams gives them: no message is read for a question.
      const read = await withConnectedAccount(
        context,
        microsoft,
        "team-chat",
        "chat.read",
        (stack, access, ctl) =>
          stack.teamChat.readConversation(
            { access, conversationId: input.conversationId, maxResults: 0 },
            ctl
          )
      );
      return teamsPlaceOf(read.conversation.name, read.conversation.kind);
    }
  ),
  async execute(input, ctx) {
    const posted = await withConnectedAccount(
      ctx,
      microsoft,
      "team-chat",
      "chat.post",
      (stack, access, ctl) =>
        stack.teamChat.postMessage(
          {
            access,
            conversationId: input.conversationId,
            threadId: input.threadId,
            text: input.text,
          },
          ctl
        )
    );
    return { posted: true, messageId: posted.id };
  },
});

const abilityOf = {
  "teams-conversations": "chat.read",
  "teams-post": "chat.post",
  "teams-read": "chat.read",
  "teams-search": "chat.read",
} satisfies Readonly<Record<string, ConnectorAbility>>;

/**
 * Off for everyone while the Teams scopes cannot be asked for, since every call would only say so,
 * and back by itself once the founders add them (TOOL-OFFER.a); in a chat, only with a Microsoft
 * account here, read and not assumed (TOOL-OFFER.b, B2L4). The baseline request carries none of
 * their words.
 */
export default defineDynamic(async (context) => {
  const unaskable = await unaskableAbilities(context, microsoft);
  return resolveKnownConnectedTools(context, [microsoft], {
    interactive: askableTools(
      {
        "teams-conversations": teamsConversations,
        "teams-post": teamsPost,
        "teams-read": teamsRead,
        "teams-search": teamsSearch,
      },
      abilityOf,
      unaskable
    ),
    "scheduled-worker": askableTools(
      {
        "teams-conversations": teamsConversations,
        "teams-read": teamsRead,
        "teams-search": teamsSearch,
      },
      abilityOf,
      unaskable
    ),
    // A connector job's worker reads their Teams chats and posts nothing, as Slack's does (OWN62).
    "task-worker": askableTools(
      {
        "teams-conversations": teamsConversations,
        "teams-read": teamsRead,
        "teams-search": teamsSearch,
      },
      abilityOf,
      unaskable
    ),
  });
});
