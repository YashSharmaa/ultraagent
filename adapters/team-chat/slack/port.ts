/**
 * Slack's Web API with the person's own user token, read from its reference: `auth.test`,
 * `users.conversations`, `conversations.info`, `conversations.history`, `conversations.replies`,
 * `conversations.members`, `users.info` and `chat.postMessage` (retrieved 2026-11-08), and
 * `search.messages` (retrieved 2026-11-21: a user token with `search:read`, Tier 2, 100 a page).
 * Slack answers HTTP 200 with `ok: false` for most failures, so the body decides what a call came
 * to.
 *
 * Paging is followed with Slack's cursor up to what was asked. A history or replies page asks for
 * 15 at most (B2TEAMS8); where Slack holds this app to one such call a minute, the paging stops at
 * the first long wait and the answer says it was cut by the limit (DCHAT2).
 *
 * Words go out with `&`, `<` and `>` escaped, so a reply can never become a mention of everyone,
 * a channel-wide ping or a disguised link: what was approved is what lands. A post is never
 * retried, because Slack has no key to dedupe on.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  AnswerTooLargeError,
  answerCapOf,
  readAllJson,
} from "@core/ports/read-body";
import {
  boundedAll,
  retryAfterMsOf,
  vendorCallDefaults,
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

const apiRoot = "https://slack.com/api";
const callLimitMs = 10_000;
/** Names looked up for one read, at most. The rest show as "someone". */
const namesPerRead = 50;
/** Replies one followed thread keeps, its newest, at most. */
const repliesPerThread = 50;
/** Pages of 15 one followed thread reads, at most: its first 75 messages (DLX3). */
const followedPagesMost = 5;
/** Pages of 15 a read of one thread follows, at most: 210 messages (DLX3). */
const threadPagesMost = 14;
/**
 * Pages one search follows, at most (DLX2): every match is checked on our side for its place and
 * time, so a narrow search across a busy workspace would otherwise page on without end.
 */
const searchPagesMost = 5;
/** Members `conversations.members` gives a page: Slack suggests no more than 200. */
const membersPerPage = 200;
/** Matches `search.messages` gives a page, at most (its own maximum). */
const matchesPerPage = 100;
/**
 * Messages one history or replies call asks for, at most: Slack gives an app outside its
 * Marketplace 15 a call and one such call a minute (its rate-limit changes of 2025-05-29), so
 * asking for more only costs the answer (B2TEAMS8).
 */
const messagesPerRead = 15;
/**
 * A wait Slack names past this ends the call at once, as `connector.rate_limited` carrying the
 * wait, rather than holding the person's turn for the minute a history call is limited to.
 */
const longestNamedWaitMs = 10_000;

const slackTypes: Readonly<Record<TeamChatKind, string>> = {
  channel: "public_channel",
  private: "private_channel",
  dm: "im",
  group: "mpim",
};

const conversationSchema = z.looseObject({
  id: z.string(),
  name: z.string().nullish(),
  is_im: z.boolean().nullish(),
  is_mpim: z.boolean().nullish(),
  is_private: z.boolean().nullish(),
  user: z.string().nullish(),
  topic: z.looseObject({ value: z.string().nullish() }).nullish(),
  purpose: z.looseObject({ value: z.string().nullish() }).nullish(),
  unread_count_display: z.number().nullish(),
});

const fileSchema = z.looseObject({
  name: z.string().nullish(),
  title: z.string().nullish(),
  permalink: z.string().nullish(),
});

const messageSchema = z.looseObject({
  ts: z.string(),
  thread_ts: z.string().nullish(),
  user: z.string().nullish(),
  username: z.string().nullish(),
  bot_id: z.string().nullish(),
  text: z.string().default(""),
  reply_count: z.number().nullish(),
  latest_reply: z.string().nullish(),
  subtype: z.string().nullish(),
  files: z.array(fileSchema).nullish(),
});

const nextCursorSchema = z
  .looseObject({ next_cursor: z.string().nullish() })
  .nullish();

const failedSchema = z.looseObject({
  ok: z.literal(false),
  error: z.string().default("unknown"),
});

const okSchema = z.looseObject({ ok: z.literal(true) });

const authSchema = okSchema.extend({ user_id: z.string() });
const listSchema = okSchema.extend({
  channels: z.array(conversationSchema).default([]),
});
const infoSchema = okSchema.extend({ channel: conversationSchema });
const historySchema = okSchema.extend({
  messages: z.array(messageSchema).default([]),
  has_more: z.boolean().nullish(),
  response_metadata: nextCursorSchema,
});
const membersSchema = okSchema.extend({
  members: z.array(z.string()).default([]),
  response_metadata: nextCursorSchema,
});
const matchSchema = z.looseObject({
  ts: z.string(),
  text: z.string().default(""),
  user: z.string().nullish(),
  username: z.string().nullish(),
  permalink: z.string().nullish(),
  files: z.array(fileSchema).nullish(),
  channel: z
    .looseObject({
      id: z.string().nullish(),
      name: z.string().nullish(),
      is_mpim: z.boolean().nullish(),
      is_private: z.boolean().nullish(),
    })
    .nullish(),
});
const searchSchema = okSchema.extend({
  messages: z
    .looseObject({
      matches: z.array(matchSchema).default([]),
      paging: z.looseObject({ pages: z.number().nullish() }).nullish(),
    })
    .nullish(),
});
const userSchema = okSchema.extend({
  user: z.looseObject({
    name: z.string().nullish(),
    real_name: z.string().nullish(),
    profile: z
      .looseObject({
        display_name: z.string().nullish(),
        real_name: z.string().nullish(),
      })
      .nullish(),
  }),
});
const postedSchema = okSchema.extend({ channel: z.string(), ts: z.string() });

const unauthorizedErrors: ReadonlySet<string> = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

/**
 * Slack's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Slack's answer was more than one read takes.",
} as const;

/** An answer that broke off as it was read (RLY62): nothing of it is read. */
const brokeOff = {
  code: "connector.unreadable",
  message: "Slack's answer broke off.",
} as const;

/** A post's answer that broke off: it may have landed, and it is never sent again. */
const postBrokeOff = {
  code: "connector.outcome_unknown",
  message: "Slack's answer to a post broke off: it may have landed.",
} as const;

function errorOf(error: string, status: number, retryable: boolean) {
  if (unauthorizedErrors.has(error)) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (error === "missing_scope" || error === "not_allowed_token_type") {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (
    error === "channel_not_found" ||
    error === "thread_not_found" ||
    error === "user_not_found"
  ) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  if (error === "not_in_channel" || error === "is_archived") {
    return new PortError(
      "connector.forbidden",
      "They are not in that conversation, or it is archived."
    );
  }
  return new PortError("connector.status", `Slack answered ${error}.`, {
    retryable:
      retryable &&
      (status === 429 ||
        status >= 500 ||
        error === "ratelimited" ||
        error === "service_unavailable" ||
        error === "internal_error"),
  });
}

/**
 * Slack's limit and its own fault as a closed code (GRL3): a 429 or `ratelimited`, with its
 * `Retry-After`, and a 5xx, `service_unavailable` or `internal_error`. A post keeps its rule from
 * before: it is never sent again by this adapter, whatever Slack said. Undefined for anything else.
 */
function limitOf(
  error: string,
  response: Response,
  now: number,
  posting: boolean
) {
  const retryAfterMs = retryAfterMsOf(response.headers.get("retry-after"), now);
  if (response.status === 429 || error === "ratelimited") {
    return new VendorStatusError(
      "connector.rate_limited",
      "Slack limited this call.",
      {
        status: 429,
        reason: "rate",
        retryAfterMs,
        retryable:
          !posting &&
          (retryAfterMs === undefined || retryAfterMs <= longestNamedWaitMs),
      }
    );
  }
  if (
    response.status >= 500 ||
    error === "service_unavailable" ||
    error === "internal_error"
  ) {
    return new VendorStatusError(
      "connector.status",
      "Slack failed this call.",
      {
        status: response.status >= 500 ? response.status : 503,
        reason: "backend",
        retryAfterMs,
        retryable: !posting,
      }
    );
  }
  return undefined;
}

/**
 * One Web API call, tried again (GRL2): a read on a limit, Slack's own fault or no answer. A post
 * is never sent again, as before: its errors are not retryable.
 */
async function call<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  method: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  options: {
    readonly query?: Readonly<Record<string, string>>;
    readonly post?: Readonly<Record<string, string | boolean>>;
  } = {}
): Promise<T> {
  return withVendorRetries(
    () => callOnce(deps, access, method, ctl, schema, options),
    {
      ctl,
      now: deps.now,
      safety: options.post === undefined ? "safe" : "refused_only",
      policy: deps.vendorCalls,
    }
  );
}

async function callOnce<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  method: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  options: {
    readonly query?: Readonly<Record<string, string>>;
    readonly post?: Readonly<Record<string, string | boolean>>;
  }
): Promise<T> {
  const url = new URL(`${apiRoot}/${method}`);
  for (const [name, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(name, value);
  }
  const posting = options.post !== undefined;
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${access.accessToken}`,
  });
  if (posting) headers.set("content-type", "application/json; charset=utf-8");
  const response = await deps
    .fetch(url.toString(), {
      method: posting ? "POST" : "GET",
      headers,
      body: posting ? JSON.stringify(options.post) : undefined,
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      // A post whose answer was lost may have landed, so it is not sent again.
      throw new PortError(
        posting ? "connector.outcome_unknown" : "connector.unreachable",
        "Slack did not answer.",
        { cause, retryable: !posting }
      );
    });
  // Read whole or not at all, never past the cap (RLY9, RLY53). A body that breaks off is no read
  // (RLY62), and a post's may have landed, so it is not sent again.
  const body = await readAllJson(
    response,
    answerCapOf(deps.vendorCalls),
    tooLargeAnswer,
    ctl.noteAnswerBytes,
    posting ? postBrokeOff : brokeOff
  ).catch((cause: unknown) => {
    // A failure's body that broke off: its status still says what failed.
    if (response.ok || cause instanceof AnswerTooLargeError) throw cause;
    return undefined;
  });
  const failed = failedSchema.safeParse(body);
  if (failed.success || !response.ok) {
    const error = failed.data?.error ?? String(response.status);
    const limit = limitOf(error, response, deps.now(), posting);
    if (limit) throw limit;
    throw errorOf(
      failed.data?.error ?? String(response.status),
      response.status,
      !posting
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Slack's answer did not parse."
    );
  }
  return parsed.data;
}

function kindOf(
  conversation: z.infer<typeof conversationSchema>
): TeamChatKind {
  if (conversation.is_im) return "dm";
  if (conversation.is_mpim) return "group";
  return conversation.is_private ? "private" : "channel";
}

/** Slack's markup as plain words: names for mentions, links as label and address, no entities. */
function plainText(text: string, names: ReadonlyMap<string, string>) {
  return text
    .replace(
      /<@([A-Z0-9]+)(?:\|[^>]*)?>/gu,
      (_all, id: string) => `@${names.get(id) ?? "someone"}`
    )
    .replace(/<#[A-Z0-9]+\|([^>]*)>/gu, "#$1")
    .replace(/<!(here|channel|everyone)[^>]*>/gu, "@$1")
    .replace(/<([^|>]+)\|([^>]+)>/gu, "$2 ($1)")
    .replace(/<([^>]+)>/gu, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** What was approved, and nothing Slack would read as a ping or a link of its own. */
function escapedForSlack(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** The first of these that says anything: Slack sends an unset name as an empty string. */
function firstSaid(...values: readonly (string | null | undefined)[]) {
  return (
    values.find(
      (value) => value !== undefined && value !== null && value !== ""
    ) ?? undefined
  );
}

function rfc3339(ts: string) {
  const seconds = Number(ts);
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : "";
}

/** Slack's seconds for an RFC 3339 time, or undefined for none. */
function slackSeconds(at: string | undefined) {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms / 1000 : undefined;
}

/** A file by its name and link: its contents are never fetched. */
function filesOf(
  files: readonly z.infer<typeof fileSchema>[] | null | undefined
) {
  return (files ?? []).flatMap((file) => {
    const name = firstSaid(file.title, file.name);
    return name === undefined
      ? []
      : [{ name, link: firstSaid(file.permalink) ?? undefined }];
  });
}

/** A join, a topic change or a deleted message says nothing anyone wrote. */
function spokenOnly<T extends { readonly subtype?: string | null }>(
  messages: readonly T[]
) {
  return messages.filter(
    (message) =>
      message.subtype === undefined ||
      message.subtype === null ||
      message.subtype === "thread_broadcast" ||
      message.subtype === "bot_message" ||
      message.subtype === "file_share"
  );
}

/** People a message names, by Slack's user ids. */
function mentionedIn(text: string) {
  return [...text.matchAll(/<@([A-Z0-9]+)/gu)].flatMap(
    (match) => match[1] ?? []
  );
}

/** Slack's limit that stops a page part way: an answer cut short, not a failed read. */
function isLongLimit(cause: unknown) {
  return (
    cause instanceof VendorStatusError &&
    cause.code === "connector.rate_limited" &&
    !cause.retryable
  );
}

/** The thread a search match is in, from the `thread_ts` its permalink carries. */
function threadOfPermalink(permalink: string | null | undefined) {
  if (!permalink) return undefined;
  try {
    return new URL(permalink).searchParams.get("thread_ts") ?? undefined;
  } catch {
    return undefined;
  }
}

/** A page's query, with Slack's cursor once a page has named one. */
function withCursor(
  query: Readonly<Record<string, string>>,
  cursor: string | undefined
): Readonly<Record<string, string>> {
  return cursor === undefined ? query : { ...query, cursor };
}

/** The day before, as `after:` takes it: Slack's `after:` leaves out the day it names. */
function dayBefore(at: string) {
  const ms = Date.parse(at);
  return Number.isFinite(ms)
    ? new Date(ms - 86_400_000).toISOString().slice(0, 10)
    : undefined;
}

export function createSlackTeamChatPort(deps: AdapterDeps): TeamChatPort {
  /** Display names for a handful of people, looked up per read and never kept. */
  const namesFor = async (
    access: ConnectorAccess,
    ids: readonly string[],
    ctl: Ctl,
    most = namesPerRead
  ) => {
    const unique = [...new Set(ids)].slice(0, most);
    // A few at a time for one workspace (GRL1), each a read Slack paces per minute.
    const found = await boundedAll(
      unique,
      (deps.vendorCalls ?? vendorCallDefaults).inFlight,
      async (id) => {
        const answer = await call(deps, access, "users.info", ctl, userSchema, {
          query: { user: id },
        }).catch(() => undefined);
        const user = answer?.user;
        const name = firstSaid(
          user?.profile?.display_name,
          user?.profile?.real_name,
          user?.real_name,
          user?.name
        );
        return name ? ([id, name] as const) : undefined;
      }
    );
    return new Map(found.flatMap((entry) => (entry ? [entry] : [])));
  };

  const conversationOf = (
    conversation: z.infer<typeof conversationSchema>,
    names: ReadonlyMap<string, string>
  ): TeamChatConversation => ({
    id: conversation.id,
    kind: kindOf(conversation),
    name:
      conversation.is_im && conversation.user
        ? (names.get(conversation.user) ?? undefined)
        : (conversation.name ?? undefined),
    topic: firstSaid(conversation.topic?.value, conversation.purpose?.value),
    unread: conversation.unread_count_display ?? undefined,
  });

  const info = (access: ConnectorAccess, conversationId: string, ctl: Ctl) =>
    call(deps, access, "conversations.info", ctl, infoSchema, {
      query: { channel: conversationId },
    });

  /**
   * History, a page of 15 at a time, newest first, up to `most`. The first page's failure is the
   * read's; a long limit on a later page cuts the answer short instead.
   */
  const historyOf = async (
    access: ConnectorAccess,
    query: Readonly<Record<string, string>>,
    most: number,
    ctl: Ctl
  ) => {
    const found: z.infer<typeof messageSchema>[] = [];
    let cursor: string | undefined;
    let cut: TeamChatCut;
    for (let page = 0; found.length < most; page += 1) {
      let answer: z.infer<typeof historySchema>;
      const asked = withCursor(
        {
          ...query,
          limit: String(Math.min(most - found.length, messagesPerRead)),
        },
        cursor
      );
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each page names the next.
        answer = await call(
          deps,
          access,
          "conversations.history",
          ctl,
          historySchema,
          { query: asked }
        );
      } catch (cause) {
        if (page > 0 && isLongLimit(cause)) {
          cut = "rate_limited";
          break;
        }
        throw cause;
      }
      found.push(...answer.messages);
      cursor = firstSaid(answer.response_metadata?.next_cursor);
      if (answer.has_more !== true || cursor === undefined) break;
      if (found.length >= most) cut = "cap";
    }
    return { messages: found.slice(0, most), cut };
  };

  /**
   * One thread, whose replies Slack gives oldest first: its pages are followed to the end, up to
   * `pages` of them, and the newest `most` kept (DLX3). A thread read to its end with more than
   * that is cut at the cap; one stopped by the page cap or a long limit is only part of it.
   */
  const threadOf = async (
    access: ConnectorAccess,
    query: Readonly<Record<string, string>>,
    most: number,
    pages: number,
    ctl: Ctl
  ) => {
    const kept: z.infer<typeof messageSchema>[] = [];
    let dropped = false;
    let cursor: string | undefined;
    let cut: TeamChatCut = "partial";
    for (let page = 0; page < pages; page += 1) {
      let answer: z.infer<typeof historySchema>;
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each page names the next.
        answer = await call(
          deps,
          access,
          "conversations.replies",
          ctl,
          historySchema,
          {
            query: withCursor(
              { ...query, limit: String(messagesPerRead) },
              cursor
            ),
          }
        );
      } catch (cause) {
        if (page > 0 && isLongLimit(cause)) {
          cut = "rate_limited";
          break;
        }
        throw cause;
      }
      kept.push(...answer.messages);
      if (kept.length > most) {
        dropped = true;
        kept.splice(0, kept.length - most);
      }
      cursor = firstSaid(answer.response_metadata?.next_cursor);
      if (answer.has_more !== true || cursor === undefined) {
        cut = dropped ? "cap" : undefined;
        break;
      }
    }
    return { messages: kept, cut };
  };

  const messageOf = (
    message: z.infer<typeof messageSchema>,
    names: ReadonlyMap<string, string>,
    self: string
  ): TeamChatMessage => ({
    id: message.ts,
    threadId:
      message.thread_ts ??
      ((message.reply_count ?? 0) > 0 ? message.ts : undefined),
    author: message.user
      ? (names.get(message.user) ?? undefined)
      : (message.username ?? undefined),
    fromThem: message.user === self,
    text: plainText(message.text, names),
    at: rfc3339(message.ts),
    replies: message.reply_count ?? 0,
    mentionsThem: mentionedIn(message.text).includes(self),
    files: filesOf(message.files),
    lastReplyAt: message.latest_reply
      ? rfc3339(message.latest_reply)
      : undefined,
  });

  return {
    async listConversations({ access, kinds, maxResults }, ctl) {
      const listed = await call(
        deps,
        access,
        "users.conversations",
        ctl,
        listSchema,
        {
          query: {
            types: kinds.map((kind) => slackTypes[kind]).join(","),
            exclude_archived: "true",
            limit: String(maxResults),
          },
        }
      );
      const channels = listed.channels.slice(0, maxResults);
      const names = await namesFor(
        access,
        channels.flatMap((channel) =>
          channel.is_im && channel.user ? [channel.user] : []
        ),
        ctl,
        maxResults
      );
      return channels.map((channel) => conversationOf(channel, names));
    },
    async readConversation(
      { access, conversationId, threadId, since, maxResults, followThreads },
      ctl
    ) {
      // Only what the conversation is, for a question that names it: no history call is spent.
      if (maxResults <= 0) {
        const about = await info(access, conversationId, ctl);
        const names = await namesFor(
          access,
          about.channel.is_im && about.channel.user ? [about.channel.user] : [],
          ctl
        );
        return {
          conversation: conversationOf(about.channel, names),
          messages: [],
        };
      }
      const after = slackSeconds(since);
      const oldest: Readonly<Record<string, string>> =
        after === undefined ? {} : { oldest: String(Math.floor(after)) };
      const [self, about, history] = await Promise.all([
        call(deps, access, "auth.test", ctl, authSchema),
        info(access, conversationId, ctl),
        threadId === undefined
          ? historyOf(
              access,
              { channel: conversationId, ...oldest },
              maxResults,
              ctl
            )
          : threadOf(
              access,
              { channel: conversationId, ts: threadId, ...oldest },
              maxResults,
              threadPagesMost,
              ctl
            ),
      ]);
      const spoken = spokenOnly(history.messages);
      // The threads that moved in the time asked about, the newest first.
      const moved =
        threadId === undefined && (followThreads ?? 0) > 0
          ? spoken
              .filter(
                (message) =>
                  (message.reply_count ?? 0) > 0 &&
                  (after === undefined ||
                    Number(message.latest_reply ?? message.ts) >= after)
              )
              .toSorted(
                (a, b) =>
                  Number(b.latest_reply ?? b.ts) -
                  Number(a.latest_reply ?? a.ts)
              )
          : [];
      const moving = moved.slice(0, followThreads);
      let cut = history.cut;
      const followed: {
        threadId: string;
        replies: z.infer<typeof messageSchema>[];
        cut: TeamChatCut;
      }[] = [];
      // One thread after another: Slack paces replies per minute, and a long wait ends the rest.
      for (const parent of moving) {
        if (cut === "rate_limited") break;
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Slack paces these one by one.
          const thread = await threadOf(
            access,
            { channel: conversationId, ts: parent.ts },
            // The parent comes first in a thread read to its start: one more keeps the replies whole.
            repliesPerThread + 1,
            followedPagesMost,
            ctl
          );
          if (thread.cut === "rate_limited") cut = thread.cut;
          followed.push({
            threadId: parent.ts,
            replies: spokenOnly(thread.messages)
              .filter((reply) => reply.ts !== parent.ts)
              .slice(-repliesPerThread),
            cut: thread.cut,
          });
        } catch (cause) {
          if (!isLongLimit(cause)) throw cause;
          cut = "rate_limited";
        }
      }
      const everyone = [
        ...spoken,
        ...followed.flatMap(({ replies }) => replies),
      ];
      const names = await namesFor(
        access,
        [
          ...everyone.flatMap((message) => message.user ?? []),
          ...everyone.flatMap((message) => mentionedIn(message.text)),
          ...(about.channel.is_im && about.channel.user
            ? [about.channel.user]
            : []),
        ],
        ctl
      );
      const newestLast = (messages: readonly z.infer<typeof messageSchema>[]) =>
        messages
          .map((message) => messageOf(message, names, self.user_id))
          // History comes newest first and replies oldest first: both end with the newest.
          .toSorted((a, b) => Number(a.id) - Number(b.id));
      return {
        conversation: conversationOf(about.channel, names),
        messages: newestLast(spoken).slice(-maxResults),
        threads: followed.map((thread) => ({
          threadId: thread.threadId,
          replies: newestLast(thread.replies),
          cut: thread.cut,
        })),
        threadsLeft:
          moved.length > followed.length
            ? moved.length - followed.length
            : undefined,
        cut,
      };
    },
    async searchMessages(
      { access, query, mentionsThem, conversationId, since, maxResults },
      ctl
    ) {
      const self = await call(deps, access, "auth.test", ctl, authSchema);
      const place =
        conversationId === undefined
          ? undefined
          : (await info(access, conversationId, ctl)).channel;
      const day = since === undefined ? undefined : dayBefore(since);
      // Slack's own search words: theirs, a mention of them, a channel by name, a day.
      const words = [
        query.trim(),
        mentionsThem ? `<@${self.user_id}>` : "",
        place?.name && !place.is_im && !place.is_mpim
          ? `in:#${place.name}`
          : "",
        day === undefined ? "" : `after:${day}`,
      ]
        .filter((part) => part !== "")
        .join(" ");
      if (words === "") {
        throw new PortError("connector.not_found", "Nothing to search for.");
      }
      const after = slackSeconds(since);
      // Checked on our side for its place or time: ask full pages, so few pages see the most.
      const filtered = conversationId !== undefined || after !== undefined;
      const found: z.infer<typeof matchSchema>[] = [];
      let cut: TeamChatCut;
      for (let page = 1; found.length < maxResults; page += 1) {
        let answer: z.infer<typeof searchSchema>;
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
          answer = await call(
            deps,
            access,
            "search.messages",
            ctl,
            searchSchema,
            {
              query: {
                query: words,
                sort: "timestamp",
                sort_dir: "desc",
                count: String(
                  filtered
                    ? matchesPerPage
                    : Math.min(maxResults, matchesPerPage)
                ),
                page: String(page),
              },
            }
          );
        } catch (cause) {
          if (page > 1 && isLongLimit(cause)) {
            cut = "rate_limited";
            break;
          }
          throw cause;
        }
        const matches = answer.messages?.matches ?? [];
        found.push(
          ...matches.filter(
            (match) =>
              (after === undefined || Number(match.ts) >= after) &&
              (conversationId === undefined ||
                match.channel?.id === conversationId)
          )
        );
        if (found.length > maxResults) {
          cut = "cap";
          break;
        }
        const pages = answer.messages?.paging?.pages ?? page;
        if (matches.length === 0 || page >= pages) break;
        if (found.length >= maxResults) cut = "cap";
        else if (page >= searchPagesMost) {
          cut = "partial";
          break;
        }
      }
      const kept = found.slice(0, maxResults);
      // A direct message's match names the other person by id in place of a channel name.
      const names = await namesFor(
        access,
        [
          ...kept.flatMap((match) => match.user ?? []),
          ...kept.flatMap((match) => mentionedIn(match.text)),
          ...kept.flatMap((match) =>
            match.channel?.name && /^[UW][A-Z0-9]+$/u.test(match.channel.name)
              ? [match.channel.name]
              : []
          ),
        ],
        ctl
      );
      const messages = kept.map((match): TeamChatFound => {
        const channelName = match.channel?.name ?? undefined;
        return {
          id: match.ts,
          threadId: threadOfPermalink(match.permalink),
          author: match.user
            ? (names.get(match.user) ?? undefined)
            : (match.username ?? undefined),
          fromThem: match.user === self.user_id,
          text: plainText(match.text, names),
          at: rfc3339(match.ts),
          replies: 0,
          mentionsThem: mentionedIn(match.text).includes(self.user_id),
          files: filesOf(match.files),
          conversationId: match.channel?.id ?? undefined,
          conversationName:
            channelName === undefined
              ? undefined
              : (names.get(channelName) ?? channelName),
          link: match.permalink ?? undefined,
        };
      });
      return { messages, cut };
    },
    async listMembers({ access, conversationId, maxResults }, ctl) {
      const about = await info(access, conversationId, ctl);
      const ids: string[] = [];
      let cursor: string | undefined;
      let cut: TeamChatCut;
      while (ids.length < maxResults) {
        const asked = withCursor(
          {
            channel: conversationId,
            limit: String(Math.min(maxResults, membersPerPage)),
          },
          cursor
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each page names the next.
        const page = await call(
          deps,
          access,
          "conversations.members",
          ctl,
          membersSchema,
          { query: asked }
        );
        ids.push(...page.members);
        cursor = firstSaid(page.response_metadata?.next_cursor);
        if (cursor === undefined) break;
        if (ids.length >= maxResults) cut = "cap";
      }
      const kept = ids.slice(0, maxResults);
      const names = await namesFor(
        access,
        [
          ...kept,
          ...(about.channel.is_im && about.channel.user
            ? [about.channel.user]
            : []),
        ],
        ctl,
        maxResults
      );
      return {
        conversation: conversationOf(about.channel, names),
        members: kept.flatMap((id) => names.get(id) ?? []),
        cut,
      };
    },
    async postMessage({ access, conversationId, threadId, text }, ctl) {
      const message = {
        channel: conversationId,
        text: escapedForSlack(text),
        // No previews of a link they did not see unfurled when they said yes.
        unfurl_links: false,
        unfurl_media: false,
      };
      const posted = await call(
        deps,
        access,
        "chat.postMessage",
        ctl,
        postedSchema,
        {
          post:
            threadId === undefined
              ? message
              : { ...message, thread_ts: threadId },
        }
      );
      return { id: posted.ts, conversationId: posted.channel };
    },
  };
}
