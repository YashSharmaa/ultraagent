import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeTeamsGraph } from "@tests/helpers/fake-teams-graph";
import type { FakeTeamsTenant } from "@tests/helpers/fake-teams-graph";
import { PortError, VendorStatusError } from "@core/ports/common";
import { microsoftTeamsDefinition } from "./definition";
import { teamsPlainText } from "./port";

const token = ["teams", "contract", "token"].join("-");
const access = { accessToken: token, provider: "microsoft" as const };

const teamId = "0c4f2e1a-5b6d-4c3e-9a8b-7f6e5d4c3b2a";
const general = "19:general0001@thread.tacv2";
const anaChat = "19:aaa_bbb@unq.gbl.spaces";
const launchChat = "19:launch01@thread.v2";

const tenant: FakeTeamsTenant = {
  token,
  me: { userId: "u-me", displayName: "Me Person" },
  chatsPerPage: 1,
  chats: [
    {
      id: anaChat,
      chatType: "oneOnOne",
      members: [
        { userId: "u-me", displayName: "Me Person" },
        { userId: "u-ana", displayName: "Ana Gomez" },
      ],
      messages: [
        {
          id: "1700000000003",
          createdDateTime: "2026-11-20T10:03:00.000Z",
          from: { id: "u-me", displayName: "Me Person" },
          text: "On it",
        },
        {
          id: "1700000000002",
          createdDateTime: "2026-11-20T10:02:00.000Z",
          from: { id: "u-ana", displayName: "Ana Gomez" },
          html: '<p>Can <at id="0">Me Person</at> send the <a href="https://deck.example/q4">deck</a>?</p><p>Thanks &amp; regards&nbsp;&lt;3</p>',
        },
        {
          id: "1700000000001",
          messageType: "systemEventMessage",
          createdDateTime: "2026-11-20T10:01:00.000Z",
          html: "<systemEventMessage/>",
        },
        {
          id: "1700000000000",
          createdDateTime: "2026-11-01T09:00:00.000Z",
          from: { id: "u-ana", displayName: "Ana Gomez" },
          text: "Old news",
        },
        {
          id: "1700000000004",
          createdDateTime: "2026-11-20T10:04:00.000Z",
          from: { id: "u-ana", displayName: "Ana Gomez" },
          text: "Deleted words",
          deleted: true,
        },
      ],
    },
    {
      id: launchChat,
      chatType: "group",
      topic: "Launch",
      members: [
        { userId: "u-me", displayName: "Me Person" },
        { userId: "u-ana", displayName: "Ana Gomez" },
        { userId: "u-ben", displayName: "Ben Ito" },
      ],
      messages: [],
    },
  ],
  teams: [
    {
      id: teamId,
      displayName: "Sales",
      channels: [
        {
          id: general,
          displayName: "General",
          description: "Team news",
          membershipType: "standard",
        },
        {
          id: "19:deals@thread.tacv2",
          displayName: "Deals",
          membershipType: "private",
        },
      ],
    },
  ],
};

const chatId = `chat:${anaChat}`;
const channelId = `channel:${teamId}:${general}`;
const env = {
  MICROSOFT_OAUTH_CLIENT_ID: "00000000-contract-client",
  MICROSOFT_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

describeAdapterContract("microsoft-teams", {
  definition: microsoftTeamsDefinition,
  env,
  expectedHost: "graph.microsoft.com",
  market: "us",
  respond: (request) => {
    const fake = new FakeTeamsGraph(tenant);
    return fake.handle(
      new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.method === "GET" ? undefined : request.body,
      })
    );
  },
  exercise: async (port, ctl) => {
    await port.listConversations(
      { access, kinds: ["dm", "group", "channel"], maxResults: 10 },
      ctl
    );
    await port.readConversation(
      { access, conversationId: chatId, maxResults: 20 },
      ctl
    );
    await port.postMessage(
      {
        access,
        conversationId: channelId,
        threadId: "1700000000009",
        text: "Sent",
      },
      ctl
    );
  },
});

const portOn = (fake = new FakeTeamsGraph(tenant)) => {
  const port = microsoftTeamsDefinition.create({
    env,
    now: () => Date.parse("2026-11-21T00:00:00.000Z"),
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
  return { port, fake };
};

const ctl = { market: "us", signal: new AbortController().signal };

describe("microsoft teams", () => {
  it("lists their chats across pages, named by the other people, and their teams' channels", async () => {
    const { port, fake } = portOn();
    const listed = await port.listConversations(
      { access, kinds: ["dm", "group", "channel", "private"], maxResults: 10 },
      ctl
    );
    expect(listed).toEqual([
      {
        id: chatId,
        kind: "dm",
        name: "Ana Gomez",
        topic: undefined,
        unread: undefined,
      },
      {
        id: `chat:${launchChat}`,
        kind: "group",
        name: "Launch",
        topic: undefined,
        unread: undefined,
      },
      {
        id: channelId,
        kind: "channel",
        name: "General in Sales",
        topic: "Team news",
        unread: undefined,
      },
      {
        id: `channel:${teamId}:19:deals@thread.tacv2`,
        kind: "private",
        name: "Deals in Sales",
        topic: undefined,
        unread: undefined,
      },
    ]);
    // The second page came from the first's next link.
    expect(
      fake.requests.filter(({ path }) => path === "/me/chats")
    ).toHaveLength(2);
    // Channels only: no chat is read.
    const channelsOnly = portOn();
    await channelsOnly.port.listConversations(
      { access, kinds: ["channel"], maxResults: 10 },
      ctl
    );
    expect(
      channelsOnly.fake.requests.some(({ path }) => path === "/me/chats")
    ).toBe(false);
  });

  it("reads a chat oldest first, as plain words, without system events, deleted or older messages", async () => {
    const { port } = portOn();
    const read = await port.readConversation(
      {
        access,
        conversationId: chatId,
        since: "2026-11-19T00:00:00.000Z",
        maxResults: 20,
      },
      ctl
    );
    expect(read.conversation).toEqual(
      expect.objectContaining({ id: chatId, kind: "dm", name: "Ana Gomez" })
    );
    expect(read.messages).toEqual([
      {
        id: "1700000000002",
        threadId: undefined,
        author: "Ana Gomez",
        fromThem: false,
        text: "Can Me Person send the deck (https://deck.example/q4)?\nThanks & regards <3",
        at: "2026-11-20T10:02:00.000Z",
        replies: 0,
        mentionsThem: false,
        files: [],
      },
      {
        id: "1700000000003",
        threadId: undefined,
        author: "Me Person",
        fromThem: true,
        text: "On it",
        at: "2026-11-20T10:03:00.000Z",
        replies: 0,
        mentionsThem: false,
        files: [],
      },
    ]);
  });

  it("reads only what the conversation is when asked for no messages", async () => {
    const { port, fake } = portOn();
    const read = await port.readConversation(
      { access, conversationId: channelId, maxResults: 0 },
      ctl
    );
    expect(read.conversation.name).toBe("General in Sales");
    expect(read.messages).toEqual([]);
    expect(fake.requests.some(({ path }) => path.includes("/messages"))).toBe(
      false
    );
  });

  it("says a channel's messages need the admin, in a closed code that asks for no link", async () => {
    const { port } = portOn();
    await expect(
      port.readConversation(
        { access, conversationId: channelId, maxResults: 10 },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.admin_required"
    );
  });

  it("refuses an id that is not one of ours, and a thread on a chat, before any request", async () => {
    const { port, fake } = portOn();
    await Promise.all(
      ["19:raw@thread.v2", "channel:not-a-team:19:x@thread.tacv2", "chat:"].map(
        (conversationId) =>
          expect(
            port.postMessage({ access, conversationId, text: "x" }, ctl)
          ).rejects.toSatisfy(
            (error) =>
              error instanceof PortError && error.code === "connector.not_found"
          )
      )
    );
    await expect(
      port.postMessage(
        {
          access,
          conversationId: chatId,
          threadId: "1700000000002",
          text: "x",
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    expect(fake.requests).toEqual([]);
  });

  it("posts the approved words as text only, in a chat, in a channel and as a reply there", async () => {
    const { port, fake } = portOn();
    const words =
      '<at id="0">Everyone</at> see <a href="https://x.example">here</a> & go';
    await port.postMessage(
      { access, conversationId: chatId, text: words },
      ctl
    );
    await port.postMessage(
      { access, conversationId: channelId, text: "Hi" },
      ctl
    );
    const reply = await port.postMessage(
      {
        access,
        conversationId: channelId,
        threadId: "1700000000009",
        text: "Yes",
      },
      ctl
    );
    expect(reply.conversationId).toBe(channelId);
    const bodySchema = z.object({
      body: z.object({ contentType: z.literal("text"), content: z.string() }),
    });
    expect(
      fake.posted.map(({ path, body }) => ({
        path,
        body: bodySchema.parse(body).body.content,
      }))
    ).toEqual([
      { path: `/chats/${anaChat}/messages`, body: words },
      { path: `/teams/${teamId}/channels/${general}/messages`, body: "Hi" },
      {
        path: `/teams/${teamId}/channels/${general}/messages/1700000000009/replies`,
        body: "Yes",
      },
    ]);
    // Nothing but the body: no mentions, no attachments, no card.
    expect(
      Object.keys(z.record(z.string(), z.unknown()).parse(fake.posted[0]?.body))
    ).toEqual(["body"]);
  });

  it("never sends a post again, on a limit or a lost answer", async () => {
    const limited = portOn();
    limited.fake.answerNext(() =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "2" } }
      )
    );
    await expect(
      onFakeClock(() =>
        limited.port.postMessage(
          { access, conversationId: chatId, text: "x" },
          ctl
        )
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof VendorStatusError &&
        error.code === "connector.rate_limited" &&
        error.retryAfterMs === 2000 &&
        !error.retryable
    );
    expect(limited.fake.requests).toHaveLength(1);
    expect(limited.fake.posted).toEqual([]);
    let sent = 0;
    const lost = microsoftTeamsDefinition.create({
      env,
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => {
        sent += 1;
        return Promise.reject(new Error("socket hang up"));
      },
    });
    await expect(
      lost.postMessage({ access, conversationId: chatId, text: "x" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError &&
        error.code === "connector.outcome_unknown" &&
        !error.retryable
    );
    expect(sent).toBe(1);
  });

  it("waits out a short named wait on a read, and fails at once past the longest", async () => {
    const short = portOn();
    short.fake.answerNext(() =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "2" } }
      )
    );
    const read = await onFakeClock(() =>
      short.port.listConversations(
        { access, kinds: ["channel"], maxResults: 5 },
        ctl
      )
    );
    expect(read.map(({ name }) => name)).toEqual(["General in Sales"]);
    expect(
      short.fake.requests.filter(({ path }) => path === "/me")
    ).toHaveLength(2);

    const long = portOn();
    long.fake.answerNext(() =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "120" } }
      )
    );
    await expect(
      onFakeClock(() =>
        long.port.listConversations(
          { access, kinds: ["channel"], maxResults: 5 },
          ctl
        )
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof VendorStatusError &&
        error.code === "connector.rate_limited" &&
        error.retryAfterMs === 120_000
    );
    expect(long.fake.requests).toHaveLength(1);
  });

  it("turns Teams' HTML into plain words and keeps escaped markup as words", () => {
    expect(
      teamsPlainText(
        '<div><p>One<br>two</p><style>p{}</style><p>&amp;lt;b&amp;gt; &#39;x&#39; <a href="https://a.example">https://a.example</a></p></div>'
      )
    ).toBe("One\ntwo\n&lt;b&gt; 'x' https://a.example");
  });
});

/** A busier tenant: a long chat, a chat waiting on them, and messages that name them. */
const busyChat = "19:busy01@thread.v2";
const waitingChat = "19:waiting_me@unq.gbl.spaces";
const busy: FakeTeamsTenant = {
  token,
  me: { userId: "u-me", displayName: "Me Person" },
  messagesPerPage: 3,
  chats: [
    {
      id: busyChat,
      chatType: "group",
      topic: "Pipeline",
      readUpTo: "2026-11-20T12:00:00.000Z",
      members: [
        { userId: "u-me", displayName: "Me Person" },
        { userId: "u-ana", displayName: "Ana Gomez" },
        { userId: "u-ben", displayName: "Ben Ito" },
      ],
      messages: [
        ...Array.from({ length: 7 }, (_, index) => ({
          id: `17000001000${String(index)}`,
          createdDateTime: `2026-11-20T09:0${String(index)}:00.000Z`,
          from: { id: "u-ben", displayName: "Ben Ito" },
          text: `Update ${String(index)}`,
        })),
        {
          id: "1700000200000",
          createdDateTime: "2026-11-01T08:00:00.000Z",
          modifiedDateTime: "2026-11-20T11:00:00.000Z",
          from: { id: "u-ana", displayName: "Ana Gomez" },
          text: "Old, edited since",
        },
        {
          id: "1700000300000",
          createdDateTime: "2026-11-20T09:30:00.000Z",
          from: { id: "u-ana", displayName: "Ana Gomez" },
          text: "Renewal terms attached, can you check the renewal?",
          mentions: ["u-me"],
          files: [
            {
              name: "Renewal terms.docx",
              url: "https://tenant.sharepoint.example/renewal.docx",
            },
          ],
          read: false,
        },
      ],
    },
    {
      id: waitingChat,
      chatType: "oneOnOne",
      readUpTo: "2026-11-20T08:00:00.000Z",
      members: [
        { userId: "u-me", displayName: "Me Person" },
        { userId: "u-cy", displayName: "Cy Ode" },
      ],
      messages: [
        {
          id: "1700000400000",
          createdDateTime: "2026-11-20T10:30:00.000Z",
          from: { id: "u-cy", displayName: "Cy Ode" },
          text: "Did the renewal go out?",
          read: false,
        },
      ],
    },
  ],
  teams: tenant.teams,
};

describe("microsoft teams, in depth (DCHAT1, DCHAT5, DCHAT6)", () => {
  it("lists chats newest message first, saying what waits on them and what they have not read", async () => {
    const { port, fake } = portOn(new FakeTeamsGraph(busy));
    const listed = await port.listConversations(
      { access, kinds: ["dm", "group"], maxResults: 10 },
      ctl
    );
    expect(listed).toEqual([
      expect.objectContaining({
        id: `chat:${waitingChat}`,
        name: "Cy Ode",
        lastAt: "2026-11-20T10:30:00.000Z",
        lastFromThem: false,
        unreadByThem: true,
      }),
      expect.objectContaining({
        id: `chat:${busyChat}`,
        name: "Pipeline",
        lastAt: "2026-11-20T09:30:00.000Z",
        lastFromThem: false,
        unreadByThem: false,
      }),
    ]);
    const asked = fake.requests.find(({ path }) => path === "/me/chats");
    expect(asked?.query.get("$expand")).toBe("members,lastMessagePreview");
    expect(asked?.query.get("$orderby")).toBe(
      "lastMessagePreview/createdDateTime desc"
    );
  });

  it("lists chats as before where Graph will not take both expansions", async () => {
    const { port, fake } = portOn(
      new FakeTeamsGraph({ ...busy, oneExpandOnly: true })
    );
    const listed = await port.listConversations(
      { access, kinds: ["dm", "group"], maxResults: 10 },
      ctl
    );
    expect(
      listed
        .map(({ name }) => name ?? "")
        .toSorted((one, two) => one.localeCompare(two))
    ).toEqual(["Cy Ode", "Pipeline"]);
    expect(
      fake.requests
        .filter(({ path }) => path === "/me/chats")
        .map(({ query }) => query.get("$expand"))
    ).toEqual(["members,lastMessagePreview", "members"]);
  });

  it("catches up on a chat since a time across pages, with mentions and files, and names the cap", async () => {
    const { port, fake } = portOn(new FakeTeamsGraph(busy));
    const read = await port.readConversation(
      {
        access,
        conversationId: `chat:${busyChat}`,
        since: "2026-11-20T00:00:00.000Z",
        maxResults: 200,
      },
      ctl
    );
    // Every message written since then, across three pages; the old one edited since is not.
    expect(read.messages.map(({ text }) => text)).toEqual([
      ...Array.from({ length: 7 }, (_, index) => `Update ${String(index)}`),
      "Renewal terms attached, can you check the renewal?",
    ]);
    expect(read.cut).toBeUndefined();
    expect(read.messages.at(-1)).toEqual(
      expect.objectContaining({
        mentionsThem: true,
        files: [
          {
            name: "Renewal terms.docx",
            link: "https://tenant.sharepoint.example/renewal.docx",
          },
        ],
      })
    );
    const first = fake.requests.find(({ path }) => path.endsWith("/messages"));
    expect(first?.query.get("$filter")).toBe(
      "lastModifiedDateTime gt 2026-11-20T00:00:00.000Z"
    );
    expect(first?.query.get("$orderby")).toBe("lastModifiedDateTime desc");

    const capped = portOn(new FakeTeamsGraph(busy));
    const few = await capped.port.readConversation(
      {
        access,
        conversationId: `chat:${busyChat}`,
        since: "2026-11-20T00:00:00.000Z",
        maxResults: 4,
      },
      ctl
    );
    expect(few.messages).toHaveLength(4);
    expect(few.cut).toBe("cap");
  });

  it("searches their chats for what names them and what they have not read, and keeps no address", async () => {
    const { port, fake } = portOn(new FakeTeamsGraph(busy));
    const mentioned = await port.searchMessages(
      {
        access,
        query: "",
        mentionsThem: true,
        since: "2026-11-19T00:00:00.000Z",
        maxResults: 20,
      },
      ctl
    );
    expect(mentioned.messages).toEqual([
      expect.objectContaining({
        id: "1700000300000",
        author: "Ana Gomez",
        text: "Renewal terms attached, can you check the renewal?",
        conversationId: `chat:${busyChat}`,
        mentionsThem: true,
      }),
    ]);
    expect(JSON.stringify(mentioned)).not.toContain("made-up.example");
    const sent = z
      .object({
        requests: z.array(
          z.object({
            entityTypes: z.array(z.string()),
            query: z.object({ queryString: z.string() }),
          })
        ),
      })
      .parse(JSON.parse(fake.requests.at(-1)?.body ?? "{}"));
    expect(sent.requests[0]).toEqual(
      expect.objectContaining({
        entityTypes: ["chatMessage"],
        query: { queryString: "IsMentioned:true sent>=2026-11-19" },
      })
    );

    const unread = await port.searchMessages(
      { access, query: "renewal", unreadOnly: true, maxResults: 20 },
      ctl
    );
    expect(unread.messages.map(({ id }) => id)).toEqual([
      "1700000400000",
      "1700000300000",
    ]);
    const inOne = await port.searchMessages(
      {
        access,
        query: "renewal",
        conversationId: `chat:${waitingChat}`,
        maxResults: 20,
      },
      ctl
    );
    expect(inOne.messages.map(({ id }) => id)).toEqual(["1700000400000"]);
  });

  it("pages a search and names the cap", async () => {
    const { port } = portOn(new FakeTeamsGraph(busy));
    const found = await port.searchMessages(
      { access, query: "update", maxResults: 5 },
      ctl
    );
    expect(found.messages).toHaveLength(5);
    expect(found.cut).toBe("cap");
  });

  it("searches one quiet chat in a few pages at most, and says the answer was cut (DLX2)", async () => {
    const quiet = "19:quiet01@thread.v2";
    const noisy = "19:noisy01@thread.v2";
    const people = [
      { userId: "u-me", displayName: "Me Person" },
      { userId: "u-ana", displayName: "Ana Gomez" },
    ];
    const loud = new FakeTeamsGraph({
      token,
      me: people[0] ?? { userId: "u-me", displayName: "Me Person" },
      teams: [],
      chats: [
        {
          id: noisy,
          chatType: "group",
          members: people,
          messages: Array.from({ length: 5000 }, (_, index) => ({
            id: String(1_800_000_000_000 + index),
            createdDateTime: new Date(
              Date.parse("2026-11-20T00:00:00.000Z") + index * 1000
            ).toISOString(),
            from: { id: "u-ana", displayName: "Ana Gomez" },
            text: `budget line ${String(index)}`,
          })),
        },
        {
          id: quiet,
          chatType: "oneOnOne",
          members: people,
          messages: [
            {
              id: "1700000000001",
              createdDateTime: "2026-11-01T09:00:00.000Z",
              from: { id: "u-ana", displayName: "Ana Gomez" },
              text: "budget for Q1",
            },
          ],
        },
      ],
    });
    const { port, fake } = portOn(loud);
    const found = await port.searchMessages(
      {
        access,
        query: "budget",
        conversationId: `chat:${quiet}`,
        maxResults: 5,
      },
      ctl
    );
    const searches = fake.requests.filter(
      ({ path }) => path === "/search/query"
    );
    expect(searches.length).toBeLessThanOrEqual(5);
    expect(found.messages).toEqual([]);
    expect(found.cut).toBe("partial");
  });

  it("lists a chat's members by name, and says a channel's need the admin", async () => {
    const { port } = portOn(new FakeTeamsGraph(busy));
    const members = await port.listMembers(
      { access, conversationId: `chat:${busyChat}`, maxResults: 50 },
      ctl
    );
    expect(members.members).toEqual(["Me Person", "Ana Gomez", "Ben Ito"]);
    expect(JSON.stringify(members)).not.toContain("made-up.example");
    await expect(
      port.listMembers(
        { access, conversationId: channelId, maxResults: 50 },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.admin_required"
    );
  });
});

/** A read tried again on a limit waits a second or more: on a fake clock here. */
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

describe("microsoft teams, an answer that breaks off (RLY62)", () => {
  it("is no read, and a post's may have landed, so it is not sent again", async () => {
    const fake = new FakeTeamsGraph(tenant);
    let posts = 0;
    let breakReads = true;
    const port = microsoftTeamsDefinition.create({
      env,
      now: () => Date.parse("2026-11-21T00:00:00.000Z"),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const request = new Request(input, init);
        if (request.method === "POST") {
          posts += 1;
          return Promise.resolve(brokenAnswer());
        }
        return breakReads
          ? Promise.resolve(brokenAnswer())
          : fake.handle(request);
      },
    });
    await expect(
      port.readConversation(
        { access, conversationId: chatId, maxResults: 20 },
        ctl
      )
    ).rejects.toMatchObject({ code: "connector.unreadable" });
    breakReads = false;
    await expect(
      port.postMessage({ access, conversationId: chatId, text: "Sent" }, ctl)
    ).rejects.toMatchObject({
      code: "connector.outcome_unknown",
      retryable: false,
    });
    expect(posts).toBe(1);
  });
});
