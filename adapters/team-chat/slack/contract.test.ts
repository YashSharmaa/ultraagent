import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError, VendorStatusError } from "@core/ports/common";
import { slackTeamChatDefinition } from "./definition";

/** Slack's Web API, as one small workspace. */
function slack(request: { url: string; method: string; body: string }) {
  const url = new URL(request.url);
  const method = url.pathname.replace("/api/", "");
  switch (method) {
    case "auth.test":
      return Response.json({ ok: true, user_id: "UME", team_id: "T1" });
    case "users.conversations":
      return Response.json({
        ok: true,
        channels: [
          {
            id: "C1",
            name: "general",
            is_private: false,
            topic: { value: "News" },
          },
          { id: "D1", is_im: true, user: "UANA" },
        ],
      });
    case "conversations.info":
      return Response.json({
        ok: true,
        channel: { id: url.searchParams.get("channel"), name: "general" },
      });
    case "conversations.history":
      return Response.json({
        ok: true,
        messages: [
          { ts: "1762600200.000200", user: "UME", text: "On it" },
          {
            ts: "1762600100.000100",
            user: "UANA",
            text: "Can <@UME> send the deck? <https://deck.example|deck>",
            reply_count: 2,
          },
          {
            ts: "1762600000.000000",
            subtype: "channel_join",
            user: "UBEN",
            text: "joined",
          },
        ],
      });
    case "conversations.replies":
      return Response.json({
        ok: true,
        messages: [
          { ts: "1762600100.000100", user: "UANA", text: "Deck?" },
          {
            ts: "1762600150.000150",
            thread_ts: "1762600100.000100",
            user: "UME",
            text: "Sent",
          },
        ],
      });
    case "users.info":
      return Response.json({
        ok: true,
        user: {
          name: url.searchParams.get("user")?.toLowerCase(),
          profile: {
            display_name:
              url.searchParams.get("user") === "UANA" ? "Ana" : "Me",
          },
        },
      });
    case "chat.postMessage":
      return Response.json({
        ok: true,
        channel: "C1",
        ts: "1762600300.000300",
      });
    default:
      return Response.json({ ok: false, error: "unknown_method" });
  }
}

const access = { accessToken: "xoxp-contract", provider: "slack" as const };

describeAdapterContract("slack", {
  definition: slackTeamChatDefinition,
  env: {
    SLACK_OAUTH_CLIENT_ID: "1111.2222",
    SLACK_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "slack.com",
  market: "us",
  respond: slack,
  exercise: async (port, ctl) => {
    await port.listConversations(
      { access, kinds: ["channel", "dm"], maxResults: 10 },
      ctl
    );
    await port.readConversation(
      { access, conversationId: "C1", maxResults: 20 },
      ctl
    );
    await port.postMessage(
      {
        access,
        conversationId: "C1",
        threadId: "1762600100.000100",
        text: "Sent",
      },
      ctl
    );
  },
});

const portWith = (respond = slack) => {
  const sent: { url: string; method: string; body: string }[] = [];
  const port = slackTeamChatDefinition.create({
    env: {},
    now: () => 0,
    routeFor: () => ({ model: "none" }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const entry = {
        url: request.url,
        method: request.method,
        body: await request.text(),
      };
      sent.push(entry);
      return respond(entry);
    },
  });
  return { port, sent };
};

describe("slack team chat", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("lists only what they are in, naming a direct message by the other person", async () => {
    const { port, sent } = portWith();
    const listed = await port.listConversations(
      { access, kinds: ["channel", "private", "dm", "group"], maxResults: 10 },
      ctl
    );
    expect(listed).toEqual([
      {
        id: "C1",
        kind: "channel",
        name: "general",
        topic: "News",
        unread: undefined,
      },
      {
        id: "D1",
        kind: "dm",
        name: "Ana",
        topic: undefined,
        unread: undefined,
      },
    ]);
    expect(new URL(sent[0]?.url ?? "").searchParams.get("types")).toBe(
      "public_channel,private_channel,im,mpim"
    );
  });

  it("reads words people wrote, oldest first, as plain text, and leaves out joins", async () => {
    const { port } = portWith();
    const read = await port.readConversation(
      { access, conversationId: "C1", maxResults: 20 },
      ctl
    );
    expect(read.messages.map((message) => message.text)).toEqual([
      "Can @Me send the deck? deck (https://deck.example)",
      "On it",
    ]);
    expect(read.messages[0]).toEqual(
      expect.objectContaining({
        author: "Ana",
        fromThem: false,
        threadId: "1762600100.000100",
        replies: 2,
      })
    );
    expect(read.messages[1]?.fromThem).toBe(true);
  });

  it("posts the approved words so they can never ping a channel or hide a link", async () => {
    const { port, sent } = portWith();
    await port.postMessage(
      {
        access,
        conversationId: "C1",
        text: "<!channel> see <https://x.example|here> & go",
      },
      ctl
    );
    const body = z
      .object({
        channel: z.string(),
        text: z.string(),
        unfurl_links: z.boolean(),
      })
      .parse(JSON.parse(sent.at(-1)?.body ?? "{}"));
    expect(body.text).toBe(
      "&lt;!channel&gt; see &lt;https://x.example|here&gt; &amp; go"
    );
    expect(body.unfurl_links).toBe(false);
  });

  it("never retries a post, and reads Slack's errors into closed codes", async () => {
    const failing = portWith(() =>
      Response.json({ ok: false, error: "ratelimited" }, { status: 429 })
    );
    await expect(
      failing.port.postMessage({ access, conversationId: "C1", text: "x" }, ctl)
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && !error.retryable
    );
    await expect(
      onFakeClock(() =>
        failing.port.listConversations(
          { access, kinds: ["dm"], maxResults: 5 },
          ctl
        )
      )
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && error.retryable
    );
    const revoked = portWith(() =>
      Response.json({ ok: false, error: "token_revoked" })
    );
    await expect(
      revoked.port.listConversations(
        { access, kinds: ["dm"], maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
  });
});

describe("slack's limits for an app outside its Marketplace (B2TEAMS8)", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("asks history and replies for 15 messages at most, whatever was asked", async () => {
    const { port, sent } = portWith();
    await port.readConversation(
      { access, conversationId: "C1", maxResults: 100 },
      ctl
    );
    await port.readConversation(
      {
        access,
        conversationId: "C1",
        threadId: "1762600100.000100",
        maxResults: 40,
      },
      ctl
    );
    const limits = sent
      .filter(({ url }) =>
        ["conversations.history", "conversations.replies"].includes(
          methodOf(url)
        )
      )
      .map(({ url }) => new URL(url).searchParams.get("limit"));
    expect(limits).toEqual(["15", "15"]);
    const few = portWith();
    await few.port.readConversation(
      { access, conversationId: "C1", maxResults: 5 },
      ctl
    );
    expect(
      few.sent
        .filter(({ url }) => methodOf(url) === "conversations.history")
        .map(({ url }) => new URL(url).searchParams.get("limit"))
    ).toEqual(["5"]);
  });

  it("fails at once on a named wait past 10 seconds, carrying the wait", async () => {
    const limited = portWith(() =>
      Response.json(
        { ok: false, error: "ratelimited" },
        { status: 429, headers: { "retry-after": "60" } }
      )
    );
    await expect(
      limited.port.readConversation(
        { access, conversationId: "C1", maxResults: 10 },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof VendorStatusError &&
        error.code === "connector.rate_limited" &&
        error.retryAfterMs === 60_000 &&
        !error.retryable
    );
    // One try of each of the three calls, and none again.
    expect(limited.sent).toHaveLength(3);
  });

  it("reads only what the conversation is when asked for no messages", async () => {
    const { port, sent } = portWith();
    const read = await port.readConversation(
      { access, conversationId: "C1", maxResults: 0 },
      ctl
    );
    expect(read.conversation).toEqual(
      expect.objectContaining({ id: "C1", name: "general" })
    );
    expect(read.messages).toEqual([]);
    expect(sent.map(({ url }) => methodOf(url))).toEqual([
      "conversations.info",
    ]);
  });
});

/**
 * A busier workspace, from Slack's reference for each method: a channel whose history pages by
 * cursor, threads that moved, a mention of them with a file, Slack's search and a channel's
 * members by page. `limited` names methods that answer a long `ratelimited` after their first call.
 */
function busySlack(limited: readonly string[] = []) {
  const seen = new Map<string, number>();
  interface Message {
    readonly ts: string;
    readonly user: string;
    readonly text: string;
    readonly files?: readonly unknown[];
    readonly reply_count?: number;
    readonly latest_reply?: string;
  }
  const history: Message[] = Array.from({ length: 40 }, (_, index) => ({
    ts: `17626${String(10_000 + index * 10)}.000100`,
    user: index % 2 === 0 ? "UANA" : "UBEN",
    text: `Update ${String(index)}`,
  }));
  // The newest names them and carries a file; one older one has a thread that moved.
  history[39] = {
    ts: "1762610390.000100",
    user: "UANA",
    text: "<@UME> can you sign the renewal?",
    files: [
      {
        name: "renewal.pdf",
        title: "Renewal",
        permalink: "https://acme.slack.example/files/F1",
      },
    ],
  };
  const threadParent: Message = {
    ts: "1762610300.000100",
    user: "UANA",
    text: "Update 30",
    reply_count: 2,
    latest_reply: "1762619999.000100",
  };
  history[30] = threadParent;
  const members = Array.from({ length: 5 }, (_, index) => `UM${String(index)}`);
  return (request: { url: string; method: string; body: string }) => {
    const url = new URL(request.url);
    const method = methodOf(request.url);
    const count = (seen.get(method) ?? 0) + 1;
    seen.set(method, count);
    if (limited.includes(method) && count > 1) {
      return Response.json(
        { ok: false, error: "ratelimited" },
        { status: 429, headers: { "retry-after": "60" } }
      );
    }
    const query = url.searchParams;
    switch (method) {
      case "conversations.history": {
        const oldest = Number(query.get("oldest") ?? "0");
        const newestFirst = history
          .filter((message) => Number(message.ts) > oldest)
          .toReversed();
        const from = Number(query.get("cursor") ?? "0");
        const limit = Math.min(Number(query.get("limit") ?? "15"), 15);
        const page = newestFirst.slice(from, from + limit);
        const more = from + limit < newestFirst.length;
        return Response.json({
          ok: true,
          messages: page,
          has_more: more,
          response_metadata: { next_cursor: more ? String(from + limit) : "" },
        });
      }
      case "conversations.replies":
        return Response.json({
          ok: true,
          messages: [
            threadParent,
            {
              ts: "1762619990.000100",
              thread_ts: threadParent.ts,
              user: "UME",
              text: "Looking",
            },
            {
              ts: "1762619999.000100",
              thread_ts: threadParent.ts,
              user: "UANA",
              text: "Thanks",
            },
          ],
          has_more: false,
        });
      case "conversations.members": {
        const from = Number(query.get("cursor") ?? "0");
        const limit = Math.min(Number(query.get("limit") ?? "100"), 2);
        const more = from + limit < members.length;
        return Response.json({
          ok: true,
          members: members.slice(from, from + limit),
          response_metadata: { next_cursor: more ? String(from + limit) : "" },
        });
      }
      case "search.messages": {
        const page = Number(query.get("page") ?? "1");
        const matches = [
          {
            ts: "1762620500.000100",
            text: "<@UME> numbers for Q4?",
            user: "UANA",
            permalink:
              "https://acme.slack.example/archives/C1/p1762620500000100?thread_ts=1762620400.000100&cid=C1",
            channel: { id: "C1", name: "general" },
          },
          {
            ts: "1762620300.000100",
            text: "<@UME> lunch?",
            user: "UBEN",
            permalink:
              "https://acme.slack.example/archives/D9/p1762620300000100",
            channel: { id: "D9", name: "UBEN" },
          },
          {
            ts: "1700000000.000100",
            text: "<@UME> long ago",
            user: "UBEN",
            channel: { id: "C1", name: "general" },
          },
        ];
        return Response.json({
          ok: true,
          query: query.get("query"),
          messages: {
            matches: page === 1 ? matches.slice(0, 2) : matches.slice(2),
            paging: { pages: 2 },
          },
        });
      }
      default:
        return slack(request);
    }
  };
}

describe("slack, in depth (DCHAT1 to DCHAT4)", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("catches up on a channel since a time across pages of 15, and names the cap", async () => {
    const { port, sent } = portWith(busySlack());
    const read = await port.readConversation(
      {
        access,
        conversationId: "C1",
        since: "2025-11-08T12:00:00.000Z",
        maxResults: 200,
      },
      ctl
    );
    expect(read.messages).toHaveLength(40);
    expect(read.cut).toBeUndefined();
    expect(
      sent
        .filter(({ url }) => methodOf(url) === "conversations.history")
        .map(({ url }) => new URL(url).searchParams.get("limit"))
    ).toEqual(["15", "15", "15"]);
    expect(read.messages.at(-1)).toEqual(
      expect.objectContaining({
        text: "@Me can you sign the renewal?",
        mentionsThem: true,
        files: [
          { name: "Renewal", link: "https://acme.slack.example/files/F1" },
        ],
      })
    );
    const capped = portWith(busySlack());
    const few = await capped.port.readConversation(
      { access, conversationId: "C1", maxResults: 20 },
      ctl
    );
    expect(few.messages).toHaveLength(20);
    expect(few.messages.at(-1)?.text).toBe("@Me can you sign the renewal?");
    expect(few.cut).toBe("cap");
  });

  it("stops paging at Slack's long limit and says the answer was cut by it", async () => {
    const { port } = portWith(busySlack(["conversations.history"]));
    const read = await port.readConversation(
      { access, conversationId: "C1", maxResults: 200 },
      ctl
    );
    expect(read.messages).toHaveLength(15);
    expect(read.cut).toBe("rate_limited");
  });

  it("follows the threads that moved, each in full without its first message", async () => {
    const { port } = portWith(busySlack());
    const read = await port.readConversation(
      { access, conversationId: "C1", maxResults: 200, followThreads: 10 },
      ctl
    );
    expect(read.threads).toEqual([
      {
        threadId: "1762610300.000100",
        replies: [
          expect.objectContaining({ text: "Looking", fromThem: true }),
          expect.objectContaining({ text: "Thanks", author: "Ana" }),
        ],
      },
    ]);
    expect(read.messages.find(({ id }) => id === "1762610300.000100")).toEqual(
      expect.objectContaining({
        replies: 2,
        lastReplyAt: "2025-11-08T16:39:59.000Z",
      })
    );
  });

  it("searches for what mentions them since a time, naming each place and thread, across pages", async () => {
    const { port, sent } = portWith(busySlack());
    const found = await port.searchMessages(
      {
        access,
        query: "",
        mentionsThem: true,
        since: "2025-11-08T00:00:00.000Z",
        maxResults: 50,
      },
      ctl
    );
    const asked = sent
      .filter(({ url }) => methodOf(url) === "search.messages")
      .map(({ url }) => new URL(url).searchParams);
    expect(asked.map((query) => query.get("query"))).toEqual([
      "<@UME> after:2025-11-07",
      "<@UME> after:2025-11-07",
    ]);
    expect(asked[0]?.get("sort")).toBe("timestamp");
    // The one from long ago is left out on our side too.
    expect(found.messages).toEqual([
      expect.objectContaining({
        conversationId: "C1",
        conversationName: "general",
        threadId: "1762620400.000100",
        author: "Ana",
        mentionsThem: true,
      }),
      expect.objectContaining({
        conversationId: "D9",
        mentionsThem: true,
      }),
    ]);
    expect(found.cut).toBeUndefined();
  });

  it("searches one channel by its name and keeps only what is in it", async () => {
    const { port, sent } = portWith(busySlack());
    const found = await port.searchMessages(
      { access, query: "numbers", conversationId: "C1", maxResults: 1 },
      ctl
    );
    expect(
      new URL(
        sent.find(({ url }) => methodOf(url) === "search.messages")?.url ?? ""
      ).searchParams.get("query")
    ).toBe("numbers in:#general");
    expect(found.messages.map(({ conversationId }) => conversationId)).toEqual([
      "C1",
    ]);
    expect(found.cut).toBe("cap");
  });

  it("refuses a search with nothing to search for, before any search call", async () => {
    const { port, sent } = portWith(busySlack());
    await expect(
      port.searchMessages({ access, query: "  ", maxResults: 5 }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.not_found"
    );
    expect(sent.some(({ url }) => methodOf(url) === "search.messages")).toBe(
      false
    );
  });

  it("lists a channel's members by name across pages, up to the cap", async () => {
    const { port } = portWith(busySlack());
    const all = await port.listMembers(
      { access, conversationId: "C1", maxResults: 50 },
      ctl
    );
    // The fake's users.info names everyone but Ana "Me".
    expect(all.members).toEqual(["Me", "Me", "Me", "Me", "Me"]);
    expect(all.cut).toBeUndefined();
    const few = await portWith(busySlack()).port.listMembers(
      { access, conversationId: "C1", maxResults: 3 },
      ctl
    );
    expect(few.members).toHaveLength(3);
    expect(few.cut).toBe("cap");
  });
});

/** A long thread's parent and reply timestamps, by number. */
const parentTs = (index: number) => `17627${String(10_000 + index)}.000100`;
const replyTs = (index: number, reply: number) =>
  `17628${String(10_000 + index * 1000 + reply)}.000100`;

/**
 * A workspace with long threads (DLX2, DLX3): `conversations.replies` answers oldest first, 15 a
 * page, as Slack does; a direct message D1; and a search whose every match is in another place.
 */
function longSlack(threads: number, repliesEach: number) {
  const history = Array.from({ length: threads }, (_, index) => ({
    ts: parentTs(index),
    user: "UANA",
    text: `Thread ${String(index)}`,
    reply_count: repliesEach,
    latest_reply: replyTs(index, repliesEach - 1),
  })).toReversed();
  return (request: { url: string; method: string; body: string }) => {
    const url = new URL(request.url);
    const query = url.searchParams;
    switch (methodOf(request.url)) {
      case "conversations.info":
        return query.get("channel") === "D1"
          ? Response.json({
              ok: true,
              channel: { id: "D1", is_im: true, user: "UANA" },
            })
          : slack(request);
      case "conversations.history":
        return Response.json({ ok: true, messages: history, has_more: false });
      case "conversations.replies": {
        const index = history.findIndex(({ ts }) => ts === query.get("ts"));
        const at = threads - 1 - index;
        const whole = [
          { ts: parentTs(at), user: "UANA", text: `Thread ${String(at)}` },
          ...Array.from({ length: repliesEach }, (_, reply) => ({
            ts: replyTs(at, reply),
            thread_ts: parentTs(at),
            user: reply % 2 === 0 ? "UME" : "UANA",
            text: `Reply ${String(reply)}`,
          })),
        ];
        const from = Number(query.get("cursor") ?? "0");
        const limit = Math.min(Number(query.get("limit") ?? "15"), 15);
        const more = from + limit < whole.length;
        return Response.json({
          ok: true,
          messages: whole.slice(from, from + limit),
          has_more: more,
          response_metadata: { next_cursor: more ? String(from + limit) : "" },
        });
      }
      case "search.messages":
        return Response.json({
          ok: true,
          messages: {
            matches: Array.from({ length: 100 }, (_, index) => ({
              ts: `1762630${String(100 + index)}.000100`,
              text: "budget",
              user: "UBEN",
              channel: { id: "C1", name: "general" },
            })),
            paging: { pages: 100 },
          },
        });
      default:
        return slack(request);
    }
  };
}

describe("slack, the cold check's findings (DLX2, DLX3)", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("searches one direct message in a few pages at most, and says only part was looked through", async () => {
    const { port, sent } = portWith(longSlack(1, 1));
    const found = await port.searchMessages(
      { access, query: "budget", conversationId: "D1", maxResults: 30 },
      ctl
    );
    expect(
      sent.filter(({ url }) => methodOf(url) === "search.messages").length
    ).toBeLessThanOrEqual(5);
    expect(found.messages).toEqual([]);
    expect(found.cut).toBe("partial");
  });

  it("reads one long thread's newest replies, not its oldest", async () => {
    const { port } = portWith(longSlack(1, 80));
    const read = await port.readConversation(
      {
        access,
        conversationId: "C1",
        threadId: "1762710000.000100",
        maxResults: 20,
      },
      ctl
    );
    expect(read.messages.map(({ text }) => text)).toEqual(
      Array.from({ length: 20 }, (_, index) => `Reply ${String(60 + index)}`)
    );
    expect(read.cut).toBe("cap");
  });

  it("keeps each followed thread's newest replies, names its own cut, and counts the threads not followed", async () => {
    const { port } = portWith(longSlack(12, 60));
    const read = await port.readConversation(
      { access, conversationId: "C1", maxResults: 50, followThreads: 10 },
      ctl
    );
    const threads = read.threads ?? [];
    expect(threads).toHaveLength(10);
    const first = threads[0];
    expect(first?.replies).toHaveLength(50);
    expect(first?.replies.at(-1)?.text).toBe("Reply 59");
    expect(first?.replies[0]?.text).toBe("Reply 10");
    expect(first?.cut).toBe("cap");
    expect(read.cut).toBeUndefined();
    expect(read.threadsLeft).toBe(2);
  });
});

/** The Web API method a request called. */
const methodOf = (url: string) => new URL(url).pathname.replace("/api/", "");

/**
 * A read that is tried again on a limit (the Google rate-limit fix, GRL2) waits a second or more
 * between tries: on a fake clock here, so what the test asserts about the error stays the same.
 */
async function onFakeClock<T>(work: () => Promise<T>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const settled = work().then(
      (value) => ({ ok: true as const, value }),
      (cause: unknown) => ({ ok: false as const, cause })
    );
    await vi.runAllTimersAsync();
    const result = await settled;
    if (result.ok) return result.value;
    throw result.cause;
  } finally {
    vi.useRealTimers();
  }
}

/** An answer that sends its first bytes and then breaks off, as a dropped connection does (RLY62). */
function brokenAnswer() {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new TypeError("terminated"));
          return;
        }
        sent = true;
        controller.enqueue(new TextEncoder().encode('{"ok":true,"da'));
      },
    }),
    { headers: { "content-type": "application/json" } }
  );
}

describe("slack, an answer that breaks off (RLY62)", () => {
  const ctlNow = { market: "us", signal: new AbortController().signal };
  it("is no read, and a post's may have landed, so it is not sent again", async () => {
    const reads = portWith(() => brokenAnswer());
    await expect(
      reads.port.readConversation(
        { access, conversationId: "C1", maxResults: 20 },
        ctlNow
      )
    ).rejects.toMatchObject({ code: "connector.unreadable" });
    const posts = portWith((request) =>
      request.method === "POST" ? brokenAnswer() : slack(request)
    );
    await expect(
      posts.port.postMessage(
        { access, conversationId: "C1", text: "Sent" },
        ctlNow
      )
    ).rejects.toMatchObject({
      code: "connector.outcome_unknown",
      retryable: false,
    });
    expect(posts.sent.filter(({ method }) => method === "POST")).toHaveLength(
      1
    );
  });
});
