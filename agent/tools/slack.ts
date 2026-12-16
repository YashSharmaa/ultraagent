/**
 * The person's own Slack: what is in a channel or a direct message, read on demand, and a reply
 * posted as them only after their yes to the exact words, where it goes and which thread. What a
 * message says was written by other people, so it reaches a model through `read.ts` as data and
 * never as an instruction, and nothing in it can name where a post goes: the conversation is one
 * Slack handed over, and the question names it as Slack does. A read follows Slack's pages up to a
 * cap it names, a catch-up reads the threads that moved, and a search finds what names them
 * (DCHAT1 to DCHAT4). Off unless the market turns on `slackConnector`.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { teamChatKinds } from "@core/ports/team-chat";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { namedApproval } from "@agent/lib/connected/approval";
import { slotApproval } from "@agent/lib/messaging/taint";
import {
  connectedProviders,
  holdsAnyOf,
  offersProvider,
  resolveConnectedTools,
} from "@agent/lib/tool-scope";
import {
  cutNote,
  issuedBy,
  shownConversation,
  shownFound,
  shownMembers,
  shownMessage,
  shownThread,
  threadsLeftNote,
} from "@agent/lib/team-chat/shown";
import { registeredTool } from "@agent/lib/registry/define";

const slack = "slack";

/** The newest a read goes back, unless they ask for longer. */
const defaultHours = 72;
/** Messages one read pages through, at most: the cap a cut answer names. */
const mostMessages = 200;
/** Matches one search pages through, at most. */
const mostFound = 100;
/** Threads one catch-up reads in full, at most. */
const threadsFollowed = 10;
/** Members one read names, at most. */
const membersListed = 100;

export const slackConversations = registeredTool("tool/slack-conversations", {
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
      slack,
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

export const slackRead = registeredTool("tool/slack-read", {
  inputSchema: z.object({
    conversationId: z.string().min(1).max(40),
    threadId: z.string().min(1).max(40).optional(),
    hours: z
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .default(defaultHours),
    threads: z.boolean().default(false),
    members: z.boolean().default(false),
    maxResults: z.number().int().min(1).max(mostMessages).default(50),
  }),
  async execute(input, ctx) {
    const since = new Date(Date.now() - input.hours * 3_600_000).toISOString();
    const [read, listed] = await withConnectedAccount(
      ctx,
      slack,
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
              followThreads: input.threads ? threadsFollowed : undefined,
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
    const threads = read.threads ?? [];
    const shown = {
      conversation: shownConversation(read.conversation),
      messages: read.messages.map(shownMessage),
      threads: threads.map(shownThread),
      moreThreads: threadsLeftNote(read.threadsLeft) ?? null,
      members: listed ? shownMembers(listed.members) : null,
      more: cutNote(read.cut, input.maxResults) ?? null,
      moreMembers: listed ? (cutNote(listed.cut, membersListed) ?? null) : null,
    };
    return asConnectorRead(ctx, JSON.stringify(shown), {
      issued: issuedBy(
        [read.conversation],
        [...read.messages, ...threads.flatMap(({ replies }) => replies)]
      ),
    });
  },
});

export const slackSearch = registeredTool("tool/slack-search", {
  inputSchema: z
    .object({
      query: z.string().max(200).default(""),
      mentionsMe: z.boolean().default(false),
      conversationId: z.string().min(1).max(40).optional(),
      hours: z
        .number()
        .int()
        .min(1)
        .max(24 * 365)
        .optional(),
      maxResults: z.number().int().min(1).max(mostFound).default(30),
    })
    .refine((input) => input.query.trim() !== "" || input.mentionsMe, {
      message: "Give words to search for, or mentionsMe.",
    }),
  async execute(input, ctx) {
    const found = await withConnectedAccount(
      ctx,
      slack,
      "team-chat",
      "chat.read",
      (stack, access, ctl) =>
        stack.teamChat.searchMessages(
          {
            access,
            query: input.query,
            mentionsThem: input.mentionsMe,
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
  conversationId: z.string().min(1).max(40),
  threadId: z.string().min(1).max(40).optional(),
  text: z.string().min(1).max(4_000),
});

type PostInput = z.infer<typeof postSchema>;

/** How the question says where it goes, from what Slack says that conversation is. */
function placeOf(name: string | undefined, kind: string | undefined) {
  if (!name) return "that Slack conversation";
  if (kind === "dm") return `your Slack messages with ${name}`;
  if (kind === "group") return `the Slack group message ${name}`;
  return `#${name} on Slack`;
}

export const slackPost = registeredTool("tool/slack-post", {
  availableInSubagents: false,
  inputSchema: postSchema,
  approval: namedApproval<PostInput>(
    postSchema,
    slotApproval<PostInput & { readonly where?: string | undefined }>(
      "slack-post",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to post this ${input.threadId ? "as a thread reply " : ""}in ${input.where ?? "that Slack conversation"}, as you?`,
            input.text,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      const read = await withConnectedAccount(
        context,
        slack,
        "team-chat",
        "chat.read",
        (stack, access, ctl) =>
          stack.teamChat.readConversation(
            // Its name and kind alone: no history call, which Slack allows once a minute.
            { access, conversationId: input.conversationId, maxResults: 0 },
            ctl
          )
      );
      return placeOf(read.conversation.name, read.conversation.kind);
    }
  ),
  async execute(input, ctx) {
    const posted = await withConnectedAccount(
      ctx,
      slack,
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

/**
 * In a chat, only for someone with Slack here (TOOL-OFFER.b). slack-search, a further tool beside
 * the reads, rides only once their rows were read and name Slack (B2L4, DL1).
 */
export default defineDynamic(async (context) => {
  const known = await holdsAnyOf(context, `connected:${slack}`, async () => {
    const connected = await connectedProviders(context);
    return connected !== undefined && offersProvider(connected, [slack]);
  });
  return resolveConnectedTools(context, [slack], {
    interactive: known
      ? {
          "slack-conversations": slackConversations,
          "slack-post": slackPost,
          "slack-read": slackRead,
          "slack-search": slackSearch,
        }
      : {
          "slack-conversations": slackConversations,
          "slack-post": slackPost,
          "slack-read": slackRead,
        },
    "scheduled-worker": {
      "slack-conversations": slackConversations,
      "slack-read": slackRead,
      "slack-search": slackSearch,
    },
    // A connector job's worker reads their Slack and posts nothing (OWN12).
    "task-worker": {
      "slack-conversations": slackConversations,
      "slack-read": slackRead,
      "slack-search": slackSearch,
    },
  });
});
