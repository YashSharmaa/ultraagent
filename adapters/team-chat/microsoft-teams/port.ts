/**
 * Microsoft Teams through Graph v1.0 with the person's own delegated token, read from its
 * reference: `list chats` (with `$expand=members`), `get chat`, `list messages in a chat`, `list
 * joinedTeams`, `list channels`, `get channel`, `send chatMessage in a chat or channel` and `reply
 * to a message in a channel` (retrieved 2026-11-21), and `list members of a chat`, `list members of
 * a channel` and the Microsoft Search API's `query` on `chatMessage` (retrieved 2026-11-21: with
 * `Chat.Read` it finds the person's own chats' messages, and takes the scope terms `IsMentioned`,
 * `IsRead` and `sent`). Teams is for work and school accounts only.
 *
 * A chat's messages since a time are asked with `$filter` on `lastModifiedDateTime`, the one date
 * the list takes a lower bound on, and kept on our side by when each was written; pages are followed
 * by `@odata.nextLink` up to what was asked. Chats come newest message first with its preview and
 * the person's own read mark, so what waits on them can be told from the listing (DCHAT5).
 *
 * Ids are ours and say what they are: `chat:<chat id>` and `channel:<team id>:<channel id>`.
 * A chat's messages come newest first and are turned round, `since` is kept on our side, a system
 * event (a member added, a call ended) and a deleted message are left out, and HTML becomes plain
 * text. A channel's messages need `ChannelMessage.Read.All`, which only an admin can grant and we
 * never ask for, so a 403 there is the closed `connector.admin_required`.
 *
 * A post is text only (`contentType: text`), so its words cannot become a mention, a card or a
 * link Teams builds: what was approved is what lands. It is never sent again, by this adapter or
 * by the pacing around it, because Graph has no key to dedupe a chat message on. A chat has no
 * threads to reply in, so a thread on a chat is refused before any request.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllJson } from "@core/ports/read-body";
import {
  boundedAll,
  vendorCallDefaults,
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  TeamChatConversation,
  TeamChatCut,
  TeamChatFound,
  TeamChatKind,
  TeamChatMessage,
  TeamChatPort,
} from "@core/ports/team-chat";

const apiRoot = "https://graph.microsoft.com/v1.0";
const callLimitMs = 10_000;
/** Graph's largest page for chats and for a chat's messages. */
const pageMost = 50;
/** Teams whose channels one listing reads, at most. */
const teamsPerList = 20;
/** Names a group chat with no topic is called by, at most. */
const namesInAGroup = 3;
/** Hits one search page asks for, at most. */
const hitsPerPage = 50;
/**
 * Pages one search follows, at most (DLX2): every hit is checked on our side for its place and
 * time, so a narrow search across a busy tenant would otherwise page on without end.
 */
const searchPagesMost = 5;

const chatPrefix = "chat:";
const channelPrefix = "channel:";
/** A team's id is a GUID, so the first colon after it starts the channel's. */
const teamIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Place =
  | { readonly kind: "chat"; readonly chatId: string }
  | {
      readonly kind: "channel";
      readonly teamId: string;
      readonly channelId: string;
    };

/**
 * Microsoft Graph's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Microsoft Graph's answer was more than one read takes.",
} as const;

/** An answer that broke off as it was read (RLY62): nothing of it is read. */
const brokeOff = {
  code: "connector.unreadable",
  message: "Microsoft Graph's answer broke off.",
} as const;

/** A post's answer that broke off: it may have landed, and it is never sent again. */
const postBrokeOff = {
  code: "connector.outcome_unknown",
  message: "Microsoft Graph's answer to a post broke off: it may have landed.",
} as const;

/** One of our ids, or a closed refusal: nothing else is sent to Graph. */
function placeOf(id: string): Place {
  if (id.startsWith(chatPrefix) && id.length > chatPrefix.length) {
    return { kind: "chat", chatId: id.slice(chatPrefix.length) };
  }
  if (id.startsWith(channelPrefix)) {
    const rest = id.slice(channelPrefix.length);
    const at = rest.indexOf(":");
    const teamId = rest.slice(0, at);
    const channelId = rest.slice(at + 1);
    if (at > 0 && teamIdPattern.test(teamId) && channelId !== "") {
      return { kind: "channel", teamId, channelId };
    }
  }
  throw new PortError("connector.not_found", "Nothing by that id.");
}

const segment = (value: string) => encodeURIComponent(value);

const memberSchema = z.looseObject({
  userId: z.string().nullish(),
  displayName: z.string().nullish(),
});

const previewSchema = z
  .looseObject({
    createdDateTime: z.string().nullish(),
    isDeleted: z.boolean().nullish(),
    messageType: z.string().nullish(),
    from: z
      .looseObject({
        user: z.looseObject({ id: z.string().nullish() }).nullish(),
      })
      .nullish(),
  })
  .nullish();

const chatSchema = z.looseObject({
  id: z.string(),
  topic: z.string().nullish(),
  chatType: z.string().nullish(),
  members: z.array(memberSchema).nullish(),
  lastMessagePreview: previewSchema,
  viewpoint: z
    .looseObject({ lastMessageReadDateTime: z.string().nullish() })
    .nullish(),
});

const chatsSchema = z.looseObject({
  value: z.array(chatSchema).default([]),
  "@odata.nextLink": z.string().nullish(),
});

const meSchema = z.looseObject({
  id: z.string(),
  displayName: z.string().nullish(),
});

const teamSchema = z.looseObject({
  id: z.string(),
  displayName: z.string().nullish(),
});

const teamsSchema = z.looseObject({
  value: z.array(teamSchema).default([]),
});

const channelSchema = z.looseObject({
  id: z.string(),
  displayName: z.string().nullish(),
  description: z.string().nullish(),
  membershipType: z.string().nullish(),
});

const channelsSchema = z.looseObject({
  value: z.array(channelSchema).default([]),
});

const identitySchema = z
  .looseObject({
    id: z.string().nullish(),
    displayName: z.string().nullish(),
  })
  .nullish();

const messageSchema = z.looseObject({
  id: z.string(),
  replyToId: z.string().nullish(),
  messageType: z.string().nullish(),
  createdDateTime: z.string().nullish(),
  deletedDateTime: z.string().nullish(),
  from: z
    .looseObject({ user: identitySchema, application: identitySchema })
    .nullish(),
  body: z
    .looseObject({
      contentType: z.string().nullish(),
      content: z.string().nullish(),
    })
    .nullish(),
  mentions: z
    .array(
      z.looseObject({
        mentioned: z.looseObject({ user: identitySchema }).nullish(),
      })
    )
    .nullish(),
  attachments: z
    .array(
      z.looseObject({
        contentType: z.string().nullish(),
        name: z.string().nullish(),
        contentUrl: z.string().nullish(),
      })
    )
    .nullish(),
});

const messagesSchema = z.looseObject({
  value: z.array(messageSchema).default([]),
  "@odata.nextLink": z.string().nullish(),
});

const membersSchema = z.looseObject({
  value: z.array(memberSchema).default([]),
  "@odata.nextLink": z.string().nullish(),
});

const hitSchema = z.looseObject({
  summary: z.string().nullish(),
  resource: z
    .looseObject({
      id: z.string().nullish(),
      createdDateTime: z.string().nullish(),
      chatId: z.string().nullish(),
      channelIdentity: z
        .looseObject({
          teamId: z.string().nullish(),
          channelId: z.string().nullish(),
        })
        .nullish(),
      from: z
        .looseObject({
          emailAddress: z.looseObject({ name: z.string().nullish() }).nullish(),
        })
        .nullish(),
      webUrl: z.string().nullish(),
      webLink: z.string().nullish(),
    })
    .nullish(),
});

const searchSchema = z.looseObject({
  value: z
    .array(
      z.looseObject({
        hitsContainers: z
          .array(
            z.looseObject({
              hits: z.array(hitSchema).nullish(),
              moreResultsAvailable: z.boolean().nullish(),
            })
          )
          .nullish(),
      })
    )
    .default([]),
});

const postedSchema = z.looseObject({ id: z.string() });

/**
 * A failed answer in closed codes. A 401 is worth one refresh; a 403 is a scope they have not
 * granted, or, on a channel's messages, the admin's consent nobody can give by a link; a 429 and
 * a 5xx carry Graph's reason and its `Retry-After`, and no word of its body (GRL3).
 */
async function errorOf(response: Response, now: number, adminOnly: boolean) {
  const failure = await vendorFailureOf(response, now);
  const limit = vendorLimitError(failure, "Microsoft Graph");
  if (limit) return limit;
  if (failure.status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (failure.status === 403) {
    return adminOnly
      ? new PortError(
          "connector.admin_required",
          "Reading a Teams channel needs the organization's admin to approve it."
        )
      : new PortError(
          "connector.forbidden",
          "The account has not allowed this."
        );
  }
  if (failure.status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  if (failure.status === 400) {
    return new PortError(
      "connector.bad_request",
      "Microsoft Graph did not take this request."
    );
  }
  return new PortError(
    "connector.status",
    `Microsoft Graph answered ${String(failure.status)}.`
  );
}

/**
 * One read, tried again on a limit or Graph's own fault (GRL2), from an address we built: a GET,
 * or a search's POST, which changes nothing and is as safe to send again.
 */
async function read<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  url: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  adminOnly = false,
  search?: SearchRequest
): Promise<T> {
  // A next page goes only to Graph's own v1.0 root, whatever an answer named.
  if (!url.startsWith(`${apiRoot}/`)) {
    throw new PortError("connector.unreadable", "Graph named another host.");
  }
  return withVendorRetries(
    async () => {
      const headers = new Headers({
        accept: "application/json",
        authorization: `Bearer ${access.accessToken}`,
      });
      if (search !== undefined) {
        headers.set("content-type", "application/json");
      }
      const response = await deps
        .fetch(url, {
          method: search === undefined ? "GET" : "POST",
          headers,
          body: search === undefined ? undefined : JSON.stringify(search),
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Microsoft Graph did not answer.",
            { cause, retryable: true }
          );
        });
      if (!response.ok) {
        throw await errorOf(response, deps.now(), adminOnly);
      }
      const parsed = schema.safeParse(
        // Read whole or not at all, never past the cap (RLY9, RLY53).
        await readAllJson(
          response,
          answerCapOf(deps.vendorCalls),
          tooLargeAnswer,
          ctl.noteAnswerBytes,
          brokeOff
        )
      );
      if (!parsed.success) {
        throw new PortError(
          "connector.unreadable",
          "Graph's answer did not parse."
        );
      }
      return parsed.data;
    },
    { ctl, now: deps.now, safety: "safe", policy: deps.vendorCalls }
  );
}

/** One POST, sent once. Whatever happens to it, it is not sent again. */
async function postOnce(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  text: string,
  ctl: Ctl
) {
  const response = await deps
    .fetch(`${apiRoot}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ body: { contentType: "text", content: text } }),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      // A post whose answer was lost may have landed, so it is not sent again.
      throw new PortError(
        "connector.outcome_unknown",
        "Microsoft Graph did not answer.",
        { cause, retryable: false }
      );
    });
  if (!response.ok) {
    const error = await errorOf(response, deps.now(), false);
    // Never again from here, a limit included: the person asks again if they want it.
    throw error instanceof VendorStatusError
      ? new VendorStatusError(error.code, error.message, {
          status: error.status,
          reason: error.reason,
          retryAfterMs: error.retryAfterMs,
          retryable: false,
        })
      : new PortError(error.code, error.message, { retryable: false });
  }
  // A post's answer that broke off: it may have landed, and it is never sent again (RLY62).
  const parsed = postedSchema.safeParse(
    await readAllJson(
      response,
      answerCapOf(deps.vendorCalls),
      tooLargeAnswer,
      ctl.noteAnswerBytes,
      postBrokeOff
    )
  );
  if (!parsed.success) {
    throw new PortError(
      "connector.outcome_unknown",
      "Graph's answer to a post did not parse."
    );
  }
  return parsed.data;
}

/** The first of these that says anything. */
function firstSaid(...values: readonly (string | null | undefined)[]) {
  return (
    values.find(
      (value) => value !== undefined && value !== null && value.trim() !== ""
    ) ?? undefined
  );
}

const entities: ReadonlyMap<string, string> = new Map([
  ["nbsp", " "],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

function decoded(text: string) {
  return (
    text
      .replace(/&#(\d{1,7});/gu, (_all, code: string) =>
        String.fromCodePoint(Math.min(Number(code), 0x10_ffff))
      )
      .replace(/&#x([0-9a-f]{1,6});/giu, (_all, code: string) =>
        String.fromCodePoint(Math.min(Number.parseInt(code, 16), 0x10_ffff))
      )
      .replace(
        /&(nbsp|lt|gt|quot|apos);/gu,
        (_all, name: string) => entities.get(name) ?? ""
      )
      // Last, so "&amp;lt;" stays the words "&lt;".
      .replaceAll("&amp;", "&")
  );
}

/** Teams' HTML as plain words: a link as its label and address, a mention as the name, no tags. */
export function teamsPlainText(html: string) {
  const text = html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(
      /<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/giu,
      (_all, href: string, label: string) => {
        const shown = decoded(label.replace(/<[^>]+>/gu, "")).trim();
        const address = decoded(href).trim();
        return shown === "" || shown === address
          ? address
          : `${shown} (${address})`;
      }
    )
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/giu, "\n")
    .replace(/<[^>]+>/gu, "");
  return decoded(text)
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/gu, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}

function kindOfChat(chatType: string | null | undefined): TeamChatKind {
  return chatType === "oneOnOne" ? "dm" : "group";
}

/** The body of one Microsoft Search `query` call on Teams messages. */
interface SearchRequest {
  readonly requests: readonly {
    readonly entityTypes: readonly ["chatMessage"];
    readonly query: { readonly queryString: string };
    readonly from: number;
    readonly size: number;
  }[];
}

/** Graph's date for a `$filter`, or a search's `sent>=`, from an RFC 3339 time. */
function isoOf(at: string | undefined) {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** A shared file by its name and link: its contents are never fetched. */
function filesOf(message: z.infer<typeof messageSchema>) {
  return (message.attachments ?? []).flatMap((attachment) => {
    const name = firstSaid(attachment.name);
    return attachment.contentType === "reference" && name !== undefined
      ? [{ name, link: firstSaid(attachment.contentUrl) }]
      : [];
  });
}

/** Our id for where a search hit is, or undefined where Graph names no place we can address. */
function placeIdOf(
  resource: NonNullable<z.infer<typeof hitSchema>["resource"]>
) {
  const teamId = resource.channelIdentity?.teamId;
  const channelId = resource.channelIdentity?.channelId;
  if (teamId && channelId && teamIdPattern.test(teamId)) {
    return `${channelPrefix}${teamId}:${channelId}`;
  }
  return resource.chatId ? `${chatPrefix}${resource.chatId}` : undefined;
}

export function createMicrosoftTeamsPort(deps: AdapterDeps): TeamChatPort {
  const me = (access: ConnectorAccess, ctl: Ctl) =>
    read(deps, access, `${apiRoot}/me?$select=id,displayName`, ctl, meSchema);

  const chatOf = (
    chat: z.infer<typeof chatSchema>,
    myId: string | undefined
  ): TeamChatConversation => {
    const others = (chat.members ?? []).filter(
      (member) => myId === undefined || member.userId !== myId
    );
    const named = others.flatMap(
      (member) => firstSaid(member.displayName) ?? []
    );
    const preview = chat.lastMessagePreview;
    const lastAt =
      preview && preview.isDeleted !== true && preview.messageType === "message"
        ? firstSaid(preview.createdDateTime)
        : undefined;
    const lastFromThem =
      lastAt === undefined
        ? undefined
        : myId !== undefined && preview?.from?.user?.id === myId;
    const readUpTo = firstSaid(chat.viewpoint?.lastMessageReadDateTime);
    return {
      id: `${chatPrefix}${chat.id}`,
      kind: kindOfChat(chat.chatType),
      name:
        firstSaid(chat.topic) ??
        (named.length === 0
          ? undefined
          : named.slice(0, namesInAGroup).join(", ")),
      topic: undefined,
      unread: undefined,
      lastAt,
      lastFromThem,
      // Graph's own reading: a newest message after their read mark is one they have not read.
      unreadByThem:
        lastAt === undefined || readUpTo === undefined || lastFromThem === true
          ? undefined
          : Date.parse(lastAt) > Date.parse(readUpTo),
    };
  };

  const channelOf = (
    teamId: string,
    teamName: string | undefined,
    channel: z.infer<typeof channelSchema>
  ): TeamChatConversation => {
    const name = firstSaid(channel.displayName);
    return {
      id: `${channelPrefix}${teamId}:${channel.id}`,
      kind: channel.membershipType === "private" ? "private" : "channel",
      // "General in Sales": the question names a channel with its team, as Teams shows it.
      name:
        name === undefined
          ? undefined
          : teamName === undefined
            ? name
            : `${name} in ${teamName}`,
      topic: firstSaid(channel.description),
      unread: undefined,
    };
  };

  /** Follows Graph's next links until `most` that `keep` takes are in hand. */
  const pagesOf = async <T>(
    access: ConnectorAccess,
    first: string,
    most: number,
    ctl: Ctl,
    schema: z.ZodType<{
      readonly value: readonly T[];
      readonly "@odata.nextLink"?: string | null | undefined;
    }>,
    adminOnly = false,
    keep: (item: T) => boolean = () => true
  ) => {
    const found: T[] = [];
    let next: string | undefined = first;
    while (next !== undefined && found.length < most) {
      const page: {
        readonly value: readonly T[];
        readonly "@odata.nextLink"?: string | null | undefined;
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each page names the next.
      } = await read(deps, access, next, ctl, schema, adminOnly);
      found.push(...page.value.filter(keep));
      next = page["@odata.nextLink"] ?? undefined;
    }
    const cut: TeamChatCut =
      next !== undefined || found.length > most ? "cap" : undefined;
    return { found: found.slice(0, most), cut };
  };

  /**
   * Their chats, newest message first with its preview, following pages up to `most`. Where Graph
   * will not take both expansions at once, the listing it took before is asked instead.
   */
  const listChats = async (
    access: ConnectorAccess,
    most: number,
    myId: string,
    ctl: Ctl
  ) => {
    const top = String(Math.min(most, pageMost));
    const listed = await pagesOf(
      access,
      `${apiRoot}/me/chats?$expand=members,lastMessagePreview&$orderby=lastMessagePreview/createdDateTime desc&$top=${top}`,
      most,
      ctl,
      chatsSchema
    ).catch((cause: unknown) => {
      if (
        cause instanceof PortError &&
        cause.code === "connector.bad_request"
      ) {
        return pagesOf(
          access,
          `${apiRoot}/me/chats?$expand=members&$top=${top}`,
          most,
          ctl,
          chatsSchema
        );
      }
      throw cause;
    });
    return listed.found.map((chat) => chatOf(chat, myId));
  };

  /** Their teams' channels, a few teams at a time, up to `most`. */
  const listChannels = async (
    access: ConnectorAccess,
    most: number,
    kinds: readonly TeamChatKind[],
    ctl: Ctl
  ) => {
    if (most <= 0) return [];
    const teams = await read(
      deps,
      access,
      `${apiRoot}/me/joinedTeams?$select=id,displayName`,
      ctl,
      teamsSchema
    );
    const perTeam = await boundedAll(
      teams.value.slice(0, teamsPerList),
      (deps.vendorCalls ?? vendorCallDefaults).inFlight,
      async (team) => {
        const channels = await read(
          deps,
          access,
          `${apiRoot}/teams/${segment(team.id)}/channels?$select=id,displayName,description,membershipType`,
          ctl,
          channelsSchema
        );
        return channels.value.map((channel) =>
          channelOf(team.id, firstSaid(team.displayName), channel)
        );
      }
    );
    return perTeam
      .flat()
      .filter((channel) => kinds.includes(channel.kind))
      .slice(0, most);
  };

  /** What a place is, as Graph names it, for a read or a question. */
  const details = async (
    access: ConnectorAccess,
    place: Place,
    ctl: Ctl
  ): Promise<{ conversation: TeamChatConversation; myId: string }> => {
    if (place.kind === "chat") {
      const [self, chat] = await Promise.all([
        me(access, ctl),
        read(
          deps,
          access,
          `${apiRoot}/chats/${segment(place.chatId)}?$expand=members`,
          ctl,
          chatSchema
        ),
      ]);
      return { conversation: chatOf(chat, self.id), myId: self.id };
    }
    const [self, team, channel] = await Promise.all([
      me(access, ctl),
      read(
        deps,
        access,
        `${apiRoot}/teams/${segment(place.teamId)}?$select=id,displayName`,
        ctl,
        teamSchema
      ),
      read(
        deps,
        access,
        `${apiRoot}/teams/${segment(place.teamId)}/channels/${segment(place.channelId)}`,
        ctl,
        channelSchema
      ),
    ]);
    return {
      conversation: channelOf(
        place.teamId,
        firstSaid(team.displayName),
        channel
      ),
      myId: self.id,
    };
  };

  /**
   * A chat's messages since a time, newest first, or a channel's or one thread's: the list takes a
   * lower bound only on `lastModifiedDateTime`, so an older message edited since comes too and is
   * left out by when it was written.
   */
  const messagesAt = (
    access: ConnectorAccess,
    place: Place,
    threadId: string | undefined,
    since: string | undefined,
    maxResults: number,
    ctl: Ctl
  ) => {
    const top = String(Math.min(maxResults, pageMost));
    const after = since === undefined ? undefined : Date.parse(since);
    // A member added, a call ended or a deleted message says nothing anyone wrote, and a message
    // written before `since` came only because it was edited since.
    const spoken = (message: z.infer<typeof messageSchema>) =>
      message.messageType === "message" &&
      (message.deletedDateTime ?? null) === null &&
      (after === undefined ||
        Date.parse(message.createdDateTime ?? "") >= after);
    if (place.kind === "chat") {
      const from = isoOf(since);
      const order =
        from === undefined
          ? "$orderby=createdDateTime desc"
          : `$orderby=lastModifiedDateTime desc&$filter=lastModifiedDateTime gt ${from}`;
      return pagesOf(
        access,
        `${apiRoot}/chats/${segment(place.chatId)}/messages?$top=${top}&${order}`,
        maxResults,
        ctl,
        messagesSchema,
        false,
        spoken
      );
    }
    const channel = `${apiRoot}/teams/${segment(place.teamId)}/channels/${segment(place.channelId)}/messages`;
    return pagesOf(
      access,
      threadId === undefined
        ? `${channel}?$top=${top}`
        : `${channel}/${segment(threadId)}/replies?$top=${top}`,
      maxResults,
      ctl,
      messagesSchema,
      true,
      spoken
    );
  };

  const messageOf = (
    message: z.infer<typeof messageSchema>,
    place: Place,
    threadId: string | undefined,
    myId: string
  ): TeamChatMessage => ({
    id: message.id,
    threadId:
      place.kind === "chat"
        ? undefined
        : (threadId ?? message.replyToId ?? message.id),
    author: firstSaid(
      message.from?.user?.displayName,
      message.from?.application?.displayName
    ),
    fromThem:
      message.from?.user?.id !== undefined && message.from.user.id === myId,
    text:
      message.body?.contentType?.toLowerCase() === "html"
        ? teamsPlainText(message.body.content ?? "")
        : (message.body?.content ?? ""),
    at: message.createdDateTime ?? "",
    replies: 0,
    mentionsThem: (message.mentions ?? []).some(
      (mention) => mention.mentioned?.user?.id === myId
    ),
    files: filesOf(message),
  });

  return {
    async listConversations({ access, kinds, maxResults }, ctl) {
      const wantsChats = kinds.includes("dm") || kinds.includes("group");
      const wantsChannels =
        kinds.includes("channel") || kinds.includes("private");
      const self = await me(access, ctl);
      // Both wanted: chats take half, and channels whatever the chats left.
      const chats = wantsChats
        ? (
            await listChats(
              access,
              wantsChannels ? Math.ceil(maxResults / 2) : maxResults,
              self.id,
              ctl
            )
          ).filter((chat) => kinds.includes(chat.kind))
        : [];
      const channels = wantsChannels
        ? await listChannels(access, maxResults - chats.length, kinds, ctl)
        : [];
      return [...chats, ...channels].slice(0, maxResults);
    },
    async readConversation(
      { access, conversationId, threadId, since, maxResults },
      ctl
    ) {
      const place = placeOf(conversationId);
      if (place.kind === "chat" && threadId !== undefined) {
        throw new PortError(
          "connector.unsupported",
          "A Teams chat has no threads."
        );
      }
      if (maxResults <= 0) {
        const { conversation } = await details(access, place, ctl);
        return { conversation, messages: [] };
      }
      const [{ conversation, myId }, listed] = await Promise.all([
        details(access, place, ctl),
        messagesAt(access, place, threadId, since, maxResults, ctl),
      ]);
      const messages = listed.found
        .map((message) => messageOf(message, place, threadId, myId))
        // Graph answers newest first: newest last, as every chat reads.
        .toSorted((a, b) => a.at.localeCompare(b.at))
        .slice(-maxResults);
      return { conversation, messages, cut: listed.cut };
    },
    async searchMessages(
      {
        access,
        query,
        mentionsThem,
        unreadOnly,
        conversationId,
        since,
        maxResults,
      },
      ctl
    ) {
      const only =
        conversationId === undefined ? undefined : placeOf(conversationId);
      const from = isoOf(since);
      // Graph's own scope terms for a Teams message: a mention of them, unread, a day.
      const words = [
        query.trim(),
        mentionsThem ? "IsMentioned:true" : "",
        unreadOnly ? "IsRead:false" : "",
        from === undefined ? "" : `sent>=${from.slice(0, 10)}`,
      ]
        .filter((part) => part !== "")
        .join(" ");
      if (words === "") {
        throw new PortError("connector.not_found", "Nothing to search for.");
      }
      const self = await me(access, ctl);
      const after = from === undefined ? undefined : Date.parse(from);
      // Checked on our side for its place or time: ask full pages, so few pages see the most.
      const filtered = only !== undefined || after !== undefined;
      const hits: z.infer<typeof hitSchema>[] = [];
      let cut: TeamChatCut;
      for (let start = 0, page = 1; hits.length < maxResults; page += 1) {
        const size = filtered
          ? hitsPerPage
          : Math.min(hitsPerPage, maxResults - hits.length);
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        const answer = await read(
          deps,
          access,
          `${apiRoot}/search/query`,
          ctl,
          searchSchema,
          false,
          {
            requests: [
              {
                entityTypes: ["chatMessage"],
                query: { queryString: words },
                from: start,
                size,
              },
            ],
          }
        );
        const container = answer.value[0]?.hitsContainers?.[0];
        const found = container?.hits ?? [];
        hits.push(
          ...found.filter((hit) => {
            const resource = hit.resource;
            if (!resource) return false;
            if (
              after !== undefined &&
              Date.parse(resource.createdDateTime ?? "") < after
            ) {
              return false;
            }
            return only === undefined || placeIdOf(resource) === conversationId;
          })
        );
        start += found.length;
        if (hits.length > maxResults) {
          cut = "cap";
          break;
        }
        if (container?.moreResultsAvailable !== true || found.length === 0) {
          break;
        }
        if (hits.length >= maxResults) cut = "cap";
        else if (page >= searchPagesMost) {
          cut = "partial";
          break;
        }
      }
      const myName = firstSaid(self.displayName);
      const messages = hits.slice(0, maxResults).map((hit): TeamChatFound => {
        const resource = hit.resource ?? {};
        // A hit names its sender by name and address; the address is never kept.
        const author = firstSaid(resource.from?.emailAddress?.name);
        return {
          id: resource.id ?? "",
          threadId: undefined,
          author,
          // Search names no user id, so this is by display name.
          fromThem: author !== undefined && author === myName,
          text: teamsPlainText(hit.summary ?? ""),
          at: resource.createdDateTime ?? "",
          replies: 0,
          mentionsThem: mentionsThem === true,
          files: [],
          conversationId: placeIdOf(resource),
          conversationName: undefined,
          link: firstSaid(resource.webUrl) ?? undefined,
        };
      });
      return { messages, cut };
    },
    async listMembers({ access, conversationId, maxResults }, ctl) {
      const place = placeOf(conversationId);
      const [{ conversation }, listed] = await Promise.all([
        details(access, place, ctl),
        pagesOf(
          access,
          place.kind === "chat"
            ? `${apiRoot}/chats/${segment(place.chatId)}/members`
            : `${apiRoot}/teams/${segment(place.teamId)}/channels/${segment(place.channelId)}/members`,
          maxResults,
          ctl,
          membersSchema,
          // A channel's members need `ChannelMember.Read.All`, which only an admin grants.
          place.kind === "channel"
        ),
      ]);
      return {
        conversation,
        members: listed.found.flatMap(
          (member) => firstSaid(member.displayName) ?? []
        ),
        cut: listed.cut,
      };
    },
    async postMessage({ access, conversationId, threadId, text }, ctl) {
      const place = placeOf(conversationId);
      if (place.kind === "chat") {
        if (threadId !== undefined) {
          throw new PortError(
            "connector.unsupported",
            "A Teams chat has no threads to reply in."
          );
        }
        const posted = await postOnce(
          deps,
          access,
          `/chats/${segment(place.chatId)}/messages`,
          text,
          ctl
        );
        return { id: posted.id, conversationId };
      }
      const channel = `/teams/${segment(place.teamId)}/channels/${segment(place.channelId)}/messages`;
      const posted = await postOnce(
        deps,
        access,
        threadId === undefined
          ? channel
          : `${channel}/${segment(threadId)}/replies`,
        text,
        ctl
      );
      return { id: posted.id, conversationId };
    },
  };
}
