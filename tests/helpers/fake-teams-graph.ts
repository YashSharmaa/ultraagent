/**
 * Microsoft Graph v1.0's Teams calls as one small work tenant, for the Teams adapter's tests: the
 * signed-in person (`/me`), their chats with members (`/me/chats`, `/chats/{id}`), a chat's
 * messages newest first, their joined teams and each team's channels, and a post in a chat, in a
 * channel or as a reply there. A channel's messages and members answer 403, as they do for an app
 * that holds no admin-granted `ChannelMessage.Read.All` or `ChannelMember.Read.All`. A chat's
 * messages page by `@odata.nextLink` and take `$filter` on `lastModifiedDateTime`; chats carry
 * `lastMessagePreview` and the person's read mark; `/search/query` finds chat messages by their
 * words and the `IsMentioned`, `IsRead` and `sent>=` scope terms. Shapes from Graph's reference pages for each call
 * (retrieved 2026-11-21). Anything the person did not grant, or a token that is not theirs, is
 * refused as Graph refuses it.
 */

import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";

/** One `/search/query` body, as Graph reads it: the fields this fake answers on. */
const searchBodySchema = z.looseObject({
  requests: z
    .array(
      z.looseObject({
        entityTypes: z.array(z.string()).optional(),
        query: z.looseObject({ queryString: z.string().optional() }).optional(),
        from: z.number().optional(),
        size: z.number().optional(),
      })
    )
    .optional(),
});

interface FakeTeamsMember {
  readonly userId: string;
  readonly displayName: string;
}

interface FakeTeamsMessage {
  readonly id: string;
  readonly messageType?: "message" | "systemEventMessage";
  readonly createdDateTime: string;
  readonly from?: { readonly id: string; readonly displayName: string };
  readonly html?: string;
  readonly text?: string;
  readonly deleted?: boolean;
  /** When it was last changed, if after it was written. */
  readonly modifiedDateTime?: string;
  /** The user ids it mentions. */
  readonly mentions?: readonly string[];
  readonly files?: readonly { readonly name: string; readonly url: string }[];
  /** Whether the signed-in person has read it, for `IsRead`. */
  readonly read?: boolean;
}

interface FakeTeamsChat {
  readonly id: string;
  readonly chatType: "oneOnOne" | "group" | "meeting";
  readonly topic?: string;
  readonly members: readonly FakeTeamsMember[];
  readonly messages: readonly FakeTeamsMessage[];
  /** The person's read mark, as `viewpoint.lastMessageReadDateTime`. */
  readonly readUpTo?: string;
}

interface FakeTeamsChannel {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly membershipType?: "standard" | "private" | "shared";
}

interface FakeTeamsTeam {
  readonly id: string;
  readonly displayName: string;
  readonly channels: readonly FakeTeamsChannel[];
}

export interface FakeTeamsTenant {
  readonly token: string;
  readonly me: FakeTeamsMember;
  readonly chats: readonly FakeTeamsChat[];
  readonly teams: readonly FakeTeamsTeam[];
  /** Chats on one page of `/me/chats`, so `@odata.nextLink` is exercised. */
  readonly chatsPerPage?: number;
  /** Messages on one page of a chat's messages, and hits on one search page. */
  readonly messagesPerPage?: number;
  /** Refuse `$expand` of more than one property with a 400, as an older Graph might. */
  readonly oneExpandOnly?: boolean;
}

/** A request the fake saw, for a test to read back. */
export interface FakeTeamsRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: string;
}

const root = "https://graph.microsoft.com/v1.0";

const graphError = (status: number, code: string, headers?: HeadersInit) =>
  Response.json(
    { error: { code, message: "Made-up message the adapter must not keep." } },
    { status, headers }
  );

function bodyOf(message: FakeTeamsMessage) {
  return message.html === undefined
    ? { contentType: "text", content: message.text ?? "" }
    : { contentType: "html", content: message.html };
}

function messageOf(message: FakeTeamsMessage) {
  return {
    id: message.id,
    replyToId: null,
    messageType: message.messageType ?? "message",
    createdDateTime: message.createdDateTime,
    deletedDateTime: message.deleted ? message.createdDateTime : null,
    from:
      message.from === undefined
        ? null
        : {
            application: null,
            user: {
              id: message.from.id,
              displayName: message.from.displayName,
            },
          },
    body: bodyOf(message),
    lastModifiedDateTime: message.modifiedDateTime ?? message.createdDateTime,
    mentions: (message.mentions ?? []).map((userId, id) => ({
      id,
      mentionText: "someone",
      mentioned: { user: { id: userId, displayName: "someone" } },
    })),
    attachments: (message.files ?? []).map((file) => ({
      id: file.name,
      contentType: "reference",
      contentUrl: file.url,
      name: file.name,
    })),
  };
}

function newestOf(chat: FakeTeamsChat) {
  return chat.messages
    .filter((message) => (message.messageType ?? "message") === "message")
    .toSorted((a, b) => b.createdDateTime.localeCompare(a.createdDateTime))[0];
}

function chatOf(
  chat: FakeTeamsChat,
  withMembers: boolean,
  withPreview = false
) {
  const shown: JsonObject = {
    id: chat.id,
    topic: chat.topic ?? null,
    chatType: chat.chatType,
    viewpoint: {
      isHidden: false,
      lastMessageReadDateTime: chat.readUpTo ?? "0001-01-01T00:00:00Z",
    },
  };
  const newest = newestOf(chat);
  if (withPreview && newest !== undefined) {
    shown.lastMessagePreview = {
      id: newest.id,
      createdDateTime: newest.createdDateTime,
      isDeleted: newest.deleted === true,
      messageType: "message",
      body: bodyOf(newest),
      from:
        newest.from === undefined
          ? null
          : {
              user: {
                id: newest.from.id,
                displayName: newest.from.displayName,
              },
            },
    };
  }
  // Members come only where `$expand=members` asked for them, as Graph sends them.
  if (withMembers) {
    shown.members = chat.members.map((member) => ({
      "@odata.type": "#microsoft.graph.aadUserConversationMember",
      userId: member.userId,
      displayName: member.displayName,
    }));
  }
  return shown;
}

export class FakeTeamsGraph {
  readonly requests: FakeTeamsRequest[] = [];
  readonly posted: {
    readonly path: string;
    readonly body: unknown;
  }[] = [];
  /** Answers given before anything else, one per request, in order. */
  readonly #queued: (() => Response)[] = [];
  readonly #tenant: FakeTeamsTenant;

  constructor(tenant: FakeTeamsTenant) {
    this.#tenant = tenant;
  }

  /** The next request gets this answer instead, whatever it asked. */
  answerNext(make: () => Response) {
    this.#queued.push(make);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = request.method === "GET" ? "" : await request.text();
    const path = decodeURIComponent(url.pathname.replace(/^\/v1\.0/u, ""));
    this.requests.push({
      method: request.method,
      path,
      query: url.searchParams,
      body,
    });
    if (url.origin !== "https://graph.microsoft.com") {
      return graphError(400, "BadRequest");
    }
    const queued = this.#queued.shift();
    if (queued) return queued();
    if (
      request.headers.get("authorization") !== `Bearer ${this.#tenant.token}`
    ) {
      return graphError(401, "InvalidAuthenticationToken");
    }
    if (request.method === "POST" && path === "/search/query") {
      return this.#search(body);
    }
    return request.method === "POST"
      ? this.#post(path, body)
      : this.#get(path, url.searchParams);
  }

  #chat(id: string | undefined) {
    return this.#tenant.chats.find((chat) => chat.id === id);
  }

  #team(id: string | undefined) {
    return this.#tenant.teams.find((team) => team.id === id);
  }

  #get(path: string, query: URLSearchParams): Response {
    const parts = path.split("/").filter((part) => part !== "");
    const expand = query.get("$expand") ?? "";
    const withMembers = expand.includes("members");
    const withPreview = expand.includes("lastMessagePreview");
    if (this.#tenant.oneExpandOnly && expand.includes(",")) {
      return graphError(400, "BadRequest");
    }
    if (path === "/me") {
      return Response.json({
        id: this.#tenant.me.userId,
        displayName: this.#tenant.me.displayName,
      });
    }
    if (path === "/me/chats") {
      const page = this.#tenant.chatsPerPage ?? 50;
      const top = Math.min(Number(query.get("$top") ?? "50"), page);
      const skip = Number(query.get("$skiptoken") ?? "0");
      const ordered = (query.get("$orderby") ?? "").startsWith(
        "lastMessagePreview/createdDateTime"
      )
        ? this.#tenant.chats.toSorted((a, b) =>
            (newestOf(b)?.createdDateTime ?? "").localeCompare(
              newestOf(a)?.createdDateTime ?? ""
            )
          )
        : this.#tenant.chats;
      const chats = ordered.slice(skip, skip + top);
      const more = skip + top < this.#tenant.chats.length;
      const next = new URL(`${root}/me/chats`);
      for (const [name, value] of query) {
        if (name !== "$skiptoken") next.searchParams.set(name, value);
      }
      next.searchParams.set("$skiptoken", String(skip + top));
      const listed: JsonObject = {
        value: chats.map((chat) => chatOf(chat, withMembers, withPreview)),
      };
      if (more) listed["@odata.nextLink"] = next.toString();
      return Response.json(listed);
    }
    if (path === "/me/joinedTeams") {
      return Response.json({
        value: this.#tenant.teams.map(({ id, displayName }) => ({
          id,
          displayName,
        })),
      });
    }
    if (parts[0] === "chats") {
      const chat = this.#chat(parts[1]);
      if (!chat) return graphError(404, "NotFound");
      if (parts.length === 2) return Response.json(chatOf(chat, withMembers));
      if (parts[2] === "members" && parts.length === 3) {
        return Response.json({
          value: chat.members.map((member) => ({
            "@odata.type": "#microsoft.graph.aadUserConversationMember",
            userId: member.userId,
            displayName: member.displayName,
            email: `${member.userId}@made-up.example`,
          })),
        });
      }
      if (parts[2] === "messages" && parts.length === 3) {
        return this.#messages(chat, query);
      }
    }
    if (parts[0] === "teams") {
      const team = this.#team(parts[1]);
      if (!team) return graphError(404, "NotFound");
      if (parts.length === 2) {
        return Response.json({ id: team.id, displayName: team.displayName });
      }
      if (parts[2] === "channels" && parts.length === 3) {
        return Response.json({ value: team.channels });
      }
      const channel = team.channels.find(({ id }) => id === parts[3]);
      if (!channel) return graphError(404, "NotFound");
      if (parts.length === 4) return Response.json(channel);
      // A channel's messages and members need permissions only an admin grants.
      if (parts[4] === "messages" || parts[4] === "members") {
        return graphError(403, "Forbidden");
      }
    }
    return graphError(404, "NotFound");
  }

  /**
   * A chat's messages as Graph lists them: newest first by the date `$orderby` names, a lower bound
   * only on `lastModifiedDateTime`, and a page with a next link.
   */
  #messages(chat: FakeTeamsChat, query: URLSearchParams): Response {
    const byModified = (query.get("$orderby") ?? "").startsWith(
      "lastModifiedDateTime"
    );
    const filter = query.get("$filter") ?? "";
    const bound = /^lastModifiedDateTime gt (\S+)$/u.exec(filter)?.[1];
    if (filter !== "" && (!byModified || bound === undefined)) {
      return graphError(400, "BadRequest");
    }
    const dateOf = (message: FakeTeamsMessage) =>
      byModified
        ? (message.modifiedDateTime ?? message.createdDateTime)
        : message.createdDateTime;
    const listed = chat.messages
      .filter((message) => bound === undefined || dateOf(message) > bound)
      .toSorted((a, b) => dateOf(b).localeCompare(dateOf(a)));
    const top = Math.min(
      Number(query.get("$top") ?? "20"),
      this.#tenant.messagesPerPage ?? 50
    );
    const skip = Number(query.get("$skiptoken") ?? "0");
    const page: JsonObject = {
      value: listed.slice(skip, skip + top).map(messageOf),
    };
    if (skip + top < listed.length) {
      const next = new URL(`${root}/chats/${chat.id}/messages`);
      for (const [name, value] of query) {
        if (name !== "$skiptoken") next.searchParams.set(name, value);
      }
      next.searchParams.set("$skiptoken", String(skip + top));
      page["@odata.nextLink"] = next.toString();
    }
    return Response.json(page);
  }

  /** `/search/query` on `chatMessage`: words, `IsMentioned`, `IsRead` and `sent>=`, newest first. */
  #search(body: string): Response {
    const parsed = searchBodySchema.safeParse(
      z.json().safeParse(JSON.parse(body)).data
    );
    const request = parsed.data?.requests?.[0];
    if (request?.entityTypes?.join() !== "chatMessage") {
      return graphError(400, "BadRequest");
    }
    const terms = (request.query?.queryString ?? "").split(" ");
    const words = terms.filter(
      (term) => term !== "" && !/^(IsMentioned|IsRead):|^sent>=/u.test(term)
    );
    const sent = terms
      .find((term) => term.startsWith("sent>="))
      ?.slice("sent>=".length);
    const me = this.#tenant.me.userId;
    const hits = this.#tenant.chats
      .flatMap((chat) =>
        chat.messages
          .filter((message) => (message.messageType ?? "message") === "message")
          .map((message) => ({ chat, message }))
      )
      .filter(({ message }) => {
        const text = (message.text ?? message.html ?? "").toLowerCase();
        return (
          words.every((word) => text.includes(word.toLowerCase())) &&
          (!terms.includes("IsMentioned:true") ||
            (message.mentions ?? []).includes(me)) &&
          (!terms.includes("IsRead:false") || message.read === false) &&
          (sent === undefined || message.createdDateTime.slice(0, 10) >= sent)
        );
      })
      .toSorted((a, b) =>
        b.message.createdDateTime.localeCompare(a.message.createdDateTime)
      );
    const from = request.from ?? 0;
    const size = Math.min(
      request.size ?? 25,
      this.#tenant.messagesPerPage ?? 50
    );
    const page = hits.slice(from, from + size);
    return Response.json({
      value: [
        {
          searchTerms: words,
          hitsContainers: [
            {
              hits: page.map(({ chat, message }, index) => ({
                hitId: `hit-${message.id}`,
                rank: from + index + 1,
                summary: `<c0>${message.text ?? ""}</c0>`,
                resource: {
                  "@odata.type": "microsoft.graph.chatMessage",
                  id: message.id,
                  createdDateTime: message.createdDateTime,
                  chatId: chat.id,
                  channelIdentity: {},
                  webUrl: `https://teams.microsoft.com/l/message/${chat.id}/${message.id}`,
                  from: {
                    emailAddress: {
                      name: message.from?.displayName ?? null,
                      address: `${message.from?.id ?? "x"}@made-up.example`,
                    },
                  },
                },
              })),
              total: page.length,
              moreResultsAvailable: from + size < hits.length,
            },
          ],
        },
      ],
    });
  }

  #post(path: string, body: string): Response {
    const parts = path.split("/").filter((part) => part !== "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return graphError(400, "BadRequest");
    }
    const inChat =
      parts[0] === "chats" &&
      this.#chat(parts[1]) !== undefined &&
      parts[2] === "messages" &&
      parts.length === 3;
    const team = parts[0] === "teams" ? this.#team(parts[1]) : undefined;
    const inChannel =
      team !== undefined &&
      parts[2] === "channels" &&
      team.channels.some(({ id }) => id === parts[3]) &&
      parts[4] === "messages" &&
      (parts.length === 5 || (parts.length === 7 && parts[6] === "replies"));
    if (!inChat && !inChannel) return graphError(404, "NotFound");
    this.posted.push({ path, body: parsed });
    return Response.json(
      { id: String(1_700_000_000_000 + this.posted.length) },
      { status: 201 }
    );
  }
}
